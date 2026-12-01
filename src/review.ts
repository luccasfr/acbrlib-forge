import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git as gitAt, verifyApproval } from "./approval.ts";
import { git } from "./build.ts";
import { buildVersion, HISTORY_INDEX, readHistory, renderIndex, renderReport, REPOSITORY, upstreamRange, verifyOrdinalHistory } from "./history.ts";
import { DEFAULT_MODULES, OFFICIAL_ACBR_URL, ROOT, formatLock, patchesDigest, readLock } from "./lock.ts";
import { digest, verifyOutput } from "./manifest.ts";
import { exec, svnRange } from "./svn.ts";

/** Alvos compilados e testados nativamente em toda aprovação. */
export const TARGETS = ["linux-x86_64", "linux-i386", "windows-x86_64", "windows-i386", "macos-aarch64", "macos-x86_64",
  "android-arm64-v8a", "android-armeabi-v7a"] as const;
/**
 * Alvos publicados em Releases. Um alvo só entra aqui quando todas as
 * dependências do pacote têm fontes e receita comprovados (veja RELEASING.md).
 */
export const RELEASE_TARGETS = ["linux-x86_64", "linux-i386", "windows-x86_64", "windows-i386", "macos-aarch64",
  "macos-x86_64", "android-arm64-v8a", "android-armeabi-v7a"] as const satisfies
  readonly (typeof TARGETS)[number][];
const WORKFLOW = ".github/workflows/validate.yml";
const RECIPE = [".gitattributes", ".dockerignore", ".github/workflows", "src", "scripts",
  "cli.ts", "docker", "patches", "modules.json", "package.json", "bun.lock"];
const buildsPath = join(ROOT, "approved-builds.json");

export type Evidence = {
  target: (typeof TARGETS)[number];
  commit: string;
  revision: number;
  patches: string;
  recipe: string;
  archive: string;
};

function recipeAt(commit: string): string {
  return createHash("sha256").update(git(["ls-tree", commit, "--", ...RECIPE])).digest("hex");
}

export function assertMatrix(records: Evidence[], expected: Omit<Evidence, "target" | "archive">): void {
  if (records.length !== TARGETS.length || TARGETS.some((target) =>
    records.filter((record) => record.target === target && record.commit === expected.commit &&
      record.revision === expected.revision && record.patches === expected.patches &&
      record.recipe === expected.recipe && /^[0-9a-f]{64}$/.test(record.archive)).length !== 1))
    throw new Error(`A matriz precisa de todos os alvos nativos (${TARGETS.join(", ")}) para a mesma revisão, patches e receita.`);
}

export function record(target: string, root: string, archive: string): Evidence {
  if (!TARGETS.some((item) => item === target)) throw new Error(`Alvo desconhecido: ${target}`);
  const commit = git(["rev-parse", "HEAD"]);
  const patches = patchesDigest();
  const manifest = verifyOutput(root, { forgeCommit: commit, forgeDirty: false, acbrUrl: OFFICIAL_ACBR_URL, patches });
  const revision = Number(process.env.ACBR_REV || readLock().revision);
  if (manifest.acbrRevision !== revision || !DEFAULT_MODULES.every((module) =>
    manifest.files.some((entry) => entry.target === target && entry.module === module)))
    throw new Error("O build não corresponde à revisão ou aos módulos padrão.");
  return { target: target as Evidence["target"], commit, revision, patches, recipe: recipeAt(commit), archive: digest(archive) };
}

export function approvedBuilds(): Evidence[] {
  const lock = readLock();
  if (!lock.builds || !existsSync(buildsPath) || digest(buildsPath) !== lock.builds)
    throw new Error("O inventário dos binários diverge da aprovação assinada.");
  const records = JSON.parse(readFileSync(buildsPath, "utf8")) as Evidence[];
  assertMatrix(records, { commit: records[0]?.commit, revision: lock.revision, patches: lock.patches, recipe: lock.recipe });
  return records;
}

export function verify(): ReturnType<typeof verifyApproval> {
  const approval = verifyApproval(ROOT);
  const lock = readLock();
  if (patchesDigest() !== lock.patches || recipeAt("HEAD") !== lock.recipe || !/^[1-9][0-9]*$/.test(lock.evidence))
    throw new Error("A receita, os patches e as evidências do CI precisam constar da aprovação assinada.");
  if (git(["status", "--porcelain", "--", ...RECIPE])) throw new Error("A receita tem alterações locais.");
  approvedBuilds();
  return approval;
}

async function gh(args: string[]): Promise<string> {
  const result = await exec("gh", args, ROOT);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Não foi possível consultar a execução no GitHub.");
  return result.stdout;
}

/** Relatório da aprovação: primeira aprovação, reaprovação ou troca de revisão. */
export function reportName(previous: number | undefined, revision: number, run: string): { report: string; title: string } {
  if (previous === undefined) return { report: `changes/r${revision}-ci${run}.md`, title: `# ACBr r${revision}` };
  if (previous === revision)
    return { report: `changes/r${revision}-reaprovacao-ci${run}.md`, title: `# ACBr r${revision} · reaprovação` };
  return { report: `changes/r${previous}-r${revision}-ci${run}.md`, title: `# ACBr r${previous} → r${revision}` };
}

export function commitApproval(repo: string, head: string, revision: number, files: Record<string, string>): void {
  const gitDirectory = gitAt(repo, ["rev-parse", "--absolute-git-dir"])!.trim();
  const claim = join(gitDirectory, "forge-approval.lock");
  let lock: number;
  try {
    lock = openSync(claim, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("Já existe uma aprovação ativa ou interrompida. Revise forge-approval.lock no diretório do Git.");
    throw error;
  }
  try {
    if (gitAt(repo, ["rev-parse", "HEAD"])?.trim() !== head || gitAt(repo, ["status", "--porcelain"])?.trim())
      throw new Error("O checkout mudou durante a validação. Revise as alterações e tente novamente.");
    const paths = Object.keys(files);
    const tracked = paths.filter((path) => existsSync(join(repo, path)));
    const added: string[] = [];
    const staging = mkdtempSync(join(repo, ".forge-approval-"));
    let signedCommit: string | undefined;
    try {
      for (const [index, path] of paths.entries())
        writeFileSync(join(staging, String(index)), files[path]);
      for (const [index, path] of paths.entries()) {
        const forward = join(repo, path);
        mkdirSync(dirname(forward), { recursive: true });
        renameSync(join(staging, String(index)), forward);
        if (!tracked.includes(path)) added.push(path);
      }
      gitAt(repo, ["add", "--", ...paths]);
      gitAt(repo, ["commit", "-S", "-m", `chore(acbr): approve r${revision}`, "--", ...paths]);
      signedCommit = gitAt(repo, ["rev-parse", "HEAD"])?.trim();
      verifyApproval(repo);
    } catch (error) {
      const current = gitAt(repo, ["rev-parse", "HEAD"])?.trim();
      if (signedCommit && current === signedCommit && gitAt(repo, ["rev-parse", "HEAD^"])?.trim() === head)
        gitAt(repo, ["reset", "--soft", head]);
      if (gitAt(repo, ["rev-parse", "HEAD"])?.trim() === head) {
        if (tracked.length)
          gitAt(repo, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...tracked]);
        if (added.length) {
          gitAt(repo, ["reset", "HEAD", "--", ...added]);
          for (const path of added) rmSync(join(repo, path), { force: true });
        }
      }
      throw error;
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    closeSync(lock);
    rmSync(claim, { force: true });
  }
}

export async function approve(revision: number, run: string, notes = ""): Promise<void> {
  if (!Number.isSafeInteger(revision) || revision <= 0 || !/^[1-9][0-9]*$/.test(run))
    throw new Error("Informe uma revisão positiva e o ID numérico da execução de CI.");
  if (git(["status", "--porcelain"])) throw new Error("Confirme ou guarde as alterações locais antes da aprovação.");
  const head = git(["rev-parse", "HEAD"]);
  const history = readHistory();
  if (history.some((entry) => entry.run === run))
    throw new Error("Esta execução já consta do histórico; rode a matriz novamente.");
  verifyOrdinalHistory(history);
  const email = git(["config", "user.email"]);
  const name = git(["config", "user.name"]);
  if (git(["config", "gpg.format"]) !== "ssh" || !name || !email)
    throw new Error("Configure a identidade e a assinatura Git por SSH.");
  const signers = readFileSync(join(ROOT, "approvers"), "utf8");
  if (!signers.split(/\r?\n/).some((line) => line.split(/\s+/, 1)[0] === email))
    throw new Error("Cadastre o e-mail do Git e a chave pública em approvers por commit assinado.");

  const workflow = JSON.parse(await gh(["api", `repos/${REPOSITORY}/actions/runs/${run}`])) as {
    path: string; event: string; conclusion: string; head_sha: string; head_branch: string;
    head_repository?: { full_name: string };
  };
  if (workflow.path.split("@")[0] !== WORKFLOW || workflow.event !== "workflow_dispatch" ||
      workflow.conclusion !== "success" || workflow.head_branch !== "main" || workflow.head_repository?.full_name !== REPOSITORY ||
      !/^[a-f0-9]{40}$/.test(workflow.head_sha))
    throw new Error("Informe uma execução manual bem-sucedida do workflow de validação deste repositório.");
  const recipe = recipeAt(head);
  const patches = patchesDigest();
  const temp = mkdtempSync(join(tmpdir(), "acbrlib-forge-evidence-"));
  let records: Evidence[];
  try {
    await gh(["run", "download", run, "--repo", REPOSITORY, "--pattern", "evidence-*", "--dir", temp]);
    records = TARGETS.map((target) => {
      const path = join(temp, `evidence-${target}`, "evidence.json");
      if (!existsSync(path)) throw new Error(`A execução ${run} não contém a evidência de ${target}. Rode a matriz completa antes de aprovar.`);
      return JSON.parse(readFileSync(path, "utf8")) as Evidence;
    });
    assertMatrix(records, { commit: workflow.head_sha, revision, recipe, patches });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  const previous = history.at(-1);
  const range = upstreamRange(previous?.revision, revision);
  const changes = range ? await svnRange(...range) : [];
  const { report, title } = reportName(previous?.revision, revision, run);
  if (existsSync(join(ROOT, report))) throw new Error("Esta execução já consta do histórico; rode a matriz novamente.");
  const entry = {
    revision, date: new Date().toISOString().slice(0, 10), run, notes, report,
    commit: workflow.head_sha, version: buildVersion(ROOT, workflow.head_sha),
    targets: records.map(({ target }) => target),
  };
  const inventory = `${JSON.stringify(records, null, 2)}\n`;
  commitApproval(ROOT, head, revision, {
    "acbr.lock": formatLock({
      revision, approvedBy: `${name} <${email}>`, approvedAt: entry.date,
      notes, patches, recipe, evidence: run, builds: createHash("sha256").update(inventory).digest("hex"),
    }),
    "approved-builds.json": inventory,
    [report]: renderReport(title, entry, previous, changes, RECIPE),
    [HISTORY_INDEX]: renderIndex([...history, entry]),
  });
  console.log(JSON.stringify(verify()));
}
