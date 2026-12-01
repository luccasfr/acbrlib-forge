import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileAt, git, signedLocks } from "./approval.ts";
import { ROOT, WINDOWS_NFE_ORDINALS } from "./lock.ts";
import type { SvnEntry } from "./svn.ts";

export const HISTORY_INDEX = "changes/README.md";
export const REPOSITORY = "luccasfr/acbrlib-forge";
const repositoryUrl = `https://github.com/${REPOSITORY}`;
const svnUrl = "https://sourceforge.net/p/acbr/code";

export type HistoryEntry = {
  revision: number;
  date: string;
  run: string;
  notes: string;
  report: string;
  commit: string;
  version: string;
  targets: string[];
};

export function buildVersion(repo: string, commit: string): string {
  const { version } = JSON.parse(fileAt(repo, commit, "package.json")) as { version: string };
  return version;
}

export function readHistory(repo = ROOT): HistoryEntry[] {
  const reports = (git(repo, ["ls-files", "-z", "--", "changes"]) ?? "").split("\0");
  return signedLocks(repo).map(({ commit: signedCommit, lock }) => {
    const inventory = fileAt(repo, signedCommit, "approved-builds.json");
    if (!inventory || createHash("sha256").update(inventory).digest("hex") !== lock.builds)
      throw new Error(`Inventário histórico inválido no CI ${lock.evidence}.`);
    const records = JSON.parse(inventory) as { commit: string; target: string; revision: number; recipe: string }[];
    const commit = records[0]?.commit;
    if (!/^[a-f0-9]{40}$/.test(commit ?? "") || records.some((record) =>
      record.commit !== commit || record.revision !== lock.revision || record.recipe !== lock.recipe))
      throw new Error(`Inventário histórico incoerente no CI ${lock.evidence}.`);
    const matching = reports.filter((path) => path.endsWith(`-ci${lock.evidence}.md`));
    if (matching.length !== 1)
      throw new Error(`Esperado um relatório histórico para o CI ${lock.evidence}.`);
    if (fileAt(repo, signedCommit, HISTORY_INDEX)) {
      const signedReport = fileAt(repo, signedCommit, matching[0]);
      if (!signedReport || signedReport !== fileAt(repo, "HEAD", matching[0]))
        throw new Error(`O relatório do CI ${lock.evidence} diverge do commit assinado.`);
    }
    return {
      revision: lock.revision, date: lock.approvedAt, run: lock.evidence, notes: lock.notes,
      report: matching[0], commit, version: buildVersion(repo, commit),
      targets: records.map(({ target }) => target),
    };
  });
}

function markdown(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/[\\`*_{}\[\]<>|]/g, "\\$&");
}

function outcome(revision: number, previous?: number): string {
  if (previous === undefined) return "Primeira aprovação";
  if (revision === previous) return "Reaprovação";
  return revision > previous ? "Atualização" : "Retorno";
}

function runLink(run: string): string {
  return `[CI ${run}](${repositoryUrl}/actions/runs/${run})`;
}

function commitLink(commit: string): string {
  return `[${commit.slice(0, 7)}](${repositoryUrl}/commit/${commit})`;
}

export function renderIndex(entries: HistoryEntry[]): string {
  return [
    "# Histórico de aprovações do ACBr no Forge", "",
    "Cada entrada corresponde a uma aprovação assinada. A versão da receita indica o valor em `package.json` no commit compilado.",
    "O link do build identifica a receita exata. Consulte o [changelog do Forge](../CHANGELOG.md) para as versões publicadas.", "",
    "| Data da aprovação | Revisão SVN | Decisão | Receita | Validação | Relatório |",
    "| --- | --- | --- | --- | --- | --- |",
    ...entries.map((entry, index) => {
      const notes = entry.notes.trim() ? ` · ${markdown(entry.notes)}` : "";
      const previous = entries[index - 1];
      const diff = previous && entry.commit !== previous.commit
        ? ` · [Mudanças](${repositoryUrl}/compare/${previous.commit}...${entry.commit})` : "";
      return [
        entry.date, `r${entry.revision}`, `${outcome(entry.revision, entries[index - 1]?.revision)}${notes}`,
        `${entry.version} · ${commitLink(entry.commit)} · [Patches](${repositoryUrl}/tree/${entry.commit}/patches)${diff}`,
        `${runLink(entry.run)} · ${entry.targets.length} alvos`,
        `[Relatório](${basename(entry.report)})`,
      ].join(" | ");
    }).reverse().map((row) => `| ${row} |`),
    "",
  ].join("\n");
}

type Patch = { id: string; file: string; reason: string; catalog: string; platforms: string; contents: string };
type SharedPatch = Pick<Patch, "id" | "file" | "reason">;

const darwinReasons: Record<string, string> = {
  "OpenSSLExt.pas": "Carrega o OpenSSL do pacote e os providers default e legacy usados por certificados PFX.",
  "ssl_openssl11_lib.pas": "Carrega as bibliotecas OpenSSL junto à ACBrLib no macOS.",
  "ssl_openssl3_lib.pas": "Carrega as bibliotecas OpenSSL junto à ACBrLib no macOS.",
  "ACBrLibXml2Ext.pas": "Usa a libxml2 do sistema no macOS.",
  "ACBrLibComum.pas": "Converte o identificador de thread do macOS para o tipo usado no log.",
  "ACBrLibNFeConsoleMT.lpi": "Retira a opção de depuração -g do modo Linux x64 reaproveitado no macOS.",
};

function patchCatalog(repo: string, { commit, revision }: HistoryEntry): Map<string, Patch> {
  const shared = "patches/shared.json";
  const darwin = "patches/darwin.ts";
  const sharedSource = fileAt(repo, commit, shared);
  const patches: Patch[] = (JSON.parse(sharedSource || "[]") as SharedPatch[]).map((patch) => ({
    ...patch, catalog: shared, platforms: "Todos os alvos", contents: JSON.stringify(patch),
  }));
  const darwinSource = fileAt(repo, commit, darwin);
  const assignments = [...darwinSource.matchAll(/^    file: "([^"]+)",\s*$/gm)];
  const groups = new Map<string, string>();
  for (const [index, match] of assignments.entries()) {
    const file = match[1];
    const replacement = darwinSource.slice(match.index, assignments[index + 1]?.index);
    groups.set(file, (groups.get(file) ?? "") + replacement);
  }
  for (const [file, contents] of groups) {
    patches.push({
      id: `darwin:${file}`, file, catalog: darwin, platforms: "macOS Apple Silicon e Intel",
      reason: darwinReasons[basename(file)] ?? "Ajuste dos fontes para o build macOS.", contents,
    });
  }
  const ordinals = fileAt(repo, commit, WINDOWS_NFE_ORDINALS);
  if (ordinals) {
    const patch = JSON.parse(ordinals) as SharedPatch & { targets: string[]; baseline: { revision: number } };
    if (revision >= patch.baseline.revision) patches.push({
      ...patch, platforms: patch.targets.join(", "), catalog: WINDOWS_NFE_ORDINALS,
      contents: ordinals + fileAt(repo, commit, "scripts/nfe_ordinals.py"),
    });
  }
  return new Map(patches.map((patch) => [patch.id, patch]));
}

function patchLine(patch: Patch, commit: string, change: string): string {
  const link = `${repositoryUrl}/blob/${commit}/${patch.catalog}`;
  return `- **${change}** · \`${patch.file}\` (${markdown(patch.platforms)}). ${markdown(patch.reason)} [Patch no Forge](${link})`;
}

export function upstreamRange(previous: number | undefined, revision: number): [number, number] | undefined {
  if (previous === undefined || previous === revision) return undefined;
  return [Math.min(previous, revision) + 1, Math.max(previous, revision)];
}

function upstreamLines(previous: HistoryEntry | undefined, revision: number, entries: SvnEntry[]): string[] {
  if (!previous) return ["Primeira aprovação da revisão como referência do Forge."];
  if (revision === previous.revision) return [`A revisão SVN continua sendo r${revision}.`];
  const relevant = entries.filter((entry) => entry.relevant).sort((a, b) => b.revision - a.revision);
  return [
    revision < previous.revision ? "Mudanças relevantes retiradas com o retorno de revisão." : "Mudanças relevantes incorporadas.",
    "",
    ...(relevant.length ? relevant.map((entry) =>
      `- [r${entry.revision}](${svnUrl}/${entry.revision}/) ${markdown(entry.message)}`.trimEnd(),
    ) : ["Nenhuma mudança relevante para os módulos do Forge nesse intervalo."]),
  ];
}

export function renderReport(
  title: string, entry: HistoryEntry, previous: HistoryEntry | undefined,
  changes: SvnEntry[], recipePaths: readonly string[], repo = ROOT,
): string {
  const before = previous ? patchCatalog(repo, previous) : new Map<string, Patch>();
  const after = patchCatalog(repo, entry);
  const applied = [...after.values()].map((patch) => {
    const old = before.get(patch.id);
    return patchLine(patch, entry.commit, !old ? "Adicionado" : old.contents === patch.contents ? "Mantido" : "Alterado");
  });
  const removed = previous ? [...before.values()].filter((patch) => !after.has(patch.id)).map((patch) =>
    patchLine(patch, previous.commit, "Removido")) : [];
  const recipeDiff = previous ? (git(repo, [
    "diff", "--name-status", previous.commit, entry.commit, "--", ...recipePaths,
  ]) ?? "").trim() : "";
  return [
    title, "", `**${outcome(entry.revision, previous?.revision)} em ${entry.date}** · Receita ${entry.version} · Build ${commitLink(entry.commit)}.`,
    "", `Validação nativa em ${entry.targets.join(", ")}. ${runLink(entry.run)}`,
    ...(entry.notes.trim() ? ["", markdown(entry.notes)] : []), "",
    "## Mudanças no SVN do ACBr", "", ...upstreamLines(previous, entry.revision, changes), "",
    "## Receita do Forge", "",
    ...(recipeDiff && previous ? [
      `[Comparar os commits de build](${repositoryUrl}/compare/${previous.commit}...${entry.commit}).`, "",
      ...recipeDiff.split("\n").map((line) => `- ${markdown(line)}`),
    ] : [previous ? "A receita de build é a mesma da aprovação anterior." : "Primeira receita de build aprovada."]),
    "", "## Patches do Forge nos fontes do ACBrLib", "",
    ...(applied.length || removed.length ? [...applied, ...removed] : ["Nenhum patch registrado para esta aprovação."]),
    "", "[Histórico de aprovações](README.md)", "",
  ].join("\n");
}

export function verifyOrdinalHistory(entries: HistoryEntry[]): void {
  const commits = new Set(entries.map(({ commit }) => commit));
  type Ordinal = { name: string; ordinal: number; since: number };
  const { exports: current } = JSON.parse(readFileSync(join(ROOT, WINDOWS_NFE_ORDINALS), "utf8")) as { exports: Ordinal[] };
  for (const commit of commits) {
    const prior = fileAt(ROOT, commit, WINDOWS_NFE_ORDINALS);
    if (!prior) continue;
    const { exports: frozen } = JSON.parse(prior) as { exports: Ordinal[] };
    if (frozen.some(({ name, ordinal, since }, index) =>
      current[index]?.name !== name || current[index]?.ordinal !== ordinal || current[index]?.since !== since))
      throw new Error(`A tabela de ordinais da NFe diverge do build aprovado em ${commit.slice(0, 7)}.`);
  }
}

if (import.meta.main) {
  const history = readHistory();
  const text = renderIndex(history);
  if (process.argv[2] === "--check") {
    verifyOrdinalHistory(history);
    if (readFileSync(join(ROOT, HISTORY_INDEX), "utf8").replace(/\r\n/g, "\n") !== text)
      throw new Error("O índice de aprovações diverge dos registros assinados.");
  } else {
    process.stdout.write(text);
  }
}
