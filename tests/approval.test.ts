import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPROVERS_FILE, LOCK_FILE, verifyApproval } from "../src/approval.ts";
import { HISTORY_INDEX, readHistory, renderIndex, renderReport, upstreamRange, type HistoryEntry } from "../src/history.ts";
import { formatLock } from "../src/lock.ts";
import { commitApproval, reportName } from "../src/review.ts";

let repo: string;

// Integration cases launch real Git/SSH processes for several commits.
// Windows process startup can exceed Vitest's default 5-second limit.
const signedGitTimeout = 15_000;

function sh(command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd: repo, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function key(name: string, email: string): { private: string; line: string } {
  const path = join(repo, "..", `${name}-key`);
  sh("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", email, "-f", path]);
  const pub = readFileSync(`${path}.pub`, "utf8").trim();
  return { private: path.replace(/\\/g, "/"), line: `${email} namespaces="git" ${pub}` };
}

function write(path: string, content: string) {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function commit(message: string, signer?: string) {
  sh("git", ["add", "-A"]);
  sh("git", [
    ...(signer ? ["-c", "gpg.format=ssh", "-c", `user.signingkey=${signer}`] : []),
    "commit", "-q", ...(signer ? ["-S"] : ["--no-gpg-sign"]), "-m", message,
  ]);
}

const approvedLock = formatLock({
  revision: 48484, approvedBy: "Pai <pai@example.org>", approvedAt: "2026-10-14", notes: "", patches: "", recipe: "", evidence: "",
});

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "forge-approval-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  sh("git", ["init", "-q"]);
  sh("git", ["config", "user.name", "Teste"]);
  sh("git", ["config", "user.email", "teste@example.org"]);
  write(LOCK_FILE, "ACBR_REV=48484\n");
  write(APPROVERS_FILE, "# lista vazia\n");
  commit("base");
});

afterEach(() => rmSync(join(repo, ".."), { recursive: true, force: true }));

describe("aprovação da revisão do ACBr", () => {
  it("aceita só o lock confirmado por commit assinado de um aprovador", () => {
    const pai = key("pai", "pai@example.org");
    write(APPROVERS_FILE, `${pai.line}\n`);
    commit("aprovador", pai.private);
    expect(() => verifyApproval(repo)).toThrow(/não tem aprovação registrada/);

    write(LOCK_FILE, approvedLock);
    commit("aprova sem assinatura");
    expect(() => verifyApproval(repo)).toThrow(/assinada pelo aprovador/);

    write(LOCK_FILE, approvedLock.replace("2026-10-14", "2026-10-15"));
    commit("aprova", pai.private);
    expect(verifyApproval(repo)).toMatchObject({ revision: 48484, approvedBy: "Pai <pai@example.org>" });

    write(LOCK_FILE, approvedLock.replace("48484", "48500"));
    expect(() => verifyApproval(repo)).toThrow(/sem commit/);
  }, signedGitTimeout);

  it("recusa outra chave que se coloque na lista ou assine o lock", () => {
    const pai = key("pai", "pai@example.org");
    const outro = key("outro", "outro@exemplo.com");
    write(APPROVERS_FILE, `${pai.line}\n`);
    commit("aprovador", pai.private);
    write(LOCK_FILE, approvedLock);
    commit("aprova por outro", outro.private);
    expect(() => verifyApproval(repo)).toThrow(/assinada pelo aprovador/);

    write(APPROVERS_FILE, `${outro.line}\n`);
    commit("troca a lista", outro.private);
    expect(() => verifyApproval(repo)).toThrow(/sem assinatura de um aprovador anterior/);
  }, signedGitTimeout);

  it("aceita um novo aprovador incluído por quem já aprova", () => {
    const pai = key("pai", "pai@example.org");
    const filho = key("filho", "filho@example.org");
    write(APPROVERS_FILE, `${pai.line}\n`);
    commit("aprovador", pai.private);
    write(APPROVERS_FILE, `${pai.line}\n${filho.line}\n`);
    commit("inclui", pai.private);
    write(LOCK_FILE, approvedLock.replace("Pai <pai@example.org>", "Filho <filho@example.org>"));
    commit("aprova", filho.private);
    expect(verifyApproval(repo).revision).toBe(48484);
  }, signedGitTimeout);

  it("exige ao menos um aprovador cadastrado", () => {
    write(LOCK_FILE, approvedLock);
    commit("aprova");
    expect(() => verifyApproval(repo)).toThrow(/Nenhum aprovador/);
  }, signedGitTimeout);

  it("grava e regenera o índice para primeira aprovação, reaprovação, atualização e retorno", () => {
    const signer = key("forge", "teste@example.org");
    write(APPROVERS_FILE, `${signer.line}\n`);
    write(".gitignore", "/.forge-*/\n");
    write("package.json", '{"version":"0.4.0"}\n');
    const oldPatch = { id: "patch-a", file: "Fontes/A.pas", reason: "Ajuste inicial", from: "a", to: "b" };
    write("patches/shared.json", JSON.stringify([oldPatch]));
    commit("build inicial", signer.private);
    const buildCommit = sh("git", ["rev-parse", "HEAD"]).trim();
    write("patches/shared.json", JSON.stringify([
      { ...oldPatch, to: "c" },
      { id: "patch-b", file: "Fontes/B.pas", reason: "Novo ajuste", from: "x", to: "y" },
    ]));
    commit("build com novos patches", signer.private);
    const candidateCommit = sh("git", ["rev-parse", "HEAD"]).trim();
    sh("git", ["config", "gpg.format", "ssh"]);
    sh("git", ["config", "user.signingkey", signer.private]);

    let history: HistoryEntry[] = [];
    for (const [index, revision] of [48681, 48681, 49443, 48681].entries()) {
      const previous = history.at(-1);
      const run = String(100 + index);
      const { report, title } = reportName(previous?.revision, revision, run);
      const built = revision === 49443 ? candidateCommit : buildCommit;
      const entry = {
        revision, date: "2026-12-01", run, notes: "", report, version: "0.4.0", commit: built,
        targets: index < 2 ? ["windows-x86_64"] : ["windows-x86_64", "windows-i386"],
      };
      const recipe = "test-recipe";
      const records = entry.targets.map((target) => ({ target, revision, recipe, commit: built }));
      const inventory = JSON.stringify(records) + "\n";
      const head = sh("git", ["rev-parse", "HEAD"]).trim();
      const range = upstreamRange(previous?.revision, revision);
      const changes = range ? [{
        revision: range[1], author: "", date: "", message: "Mudança [relevante]", paths: [], relevant: true,
      }] : [];
      commitApproval(repo, head, revision, {
        "acbr.lock": formatLock({
          revision, approvedBy: "Teste <teste@example.org>", approvedAt: entry.date, notes: "",
          evidence: run, patches: "", recipe, builds: createHash("sha256").update(inventory).digest("hex"),
        }),
        "approved-builds.json": inventory,
        [report]: renderReport(title, entry, previous, changes, ["patches"], repo),
        [HISTORY_INDEX]: renderIndex([...history, entry]),
      });
      history = readHistory(repo);
      expect(renderIndex(history)).toBe(readFileSync(join(repo, HISTORY_INDEX), "utf8"));
    }
    const entries = history;
    expect(entries.map(({ revision, targets }) => [revision, targets.length])).toEqual([
      [48681, 1], [48681, 1], [49443, 2], [48681, 2],
    ]);
    const update = readFileSync(join(repo, entries[2].report), "utf8");
    expect(update).toContain("Mudanças relevantes incorporadas");
    expect(update).toContain("**Alterado** · \`Fontes/A.pas\`");
    expect(update).toContain("**Adicionado** · \`Fontes/B.pas\`");
    const rollback = readFileSync(join(repo, entries[3].report), "utf8");
    expect(rollback).toContain("Mudanças relevantes retiradas");
    expect(rollback).toContain("**Removido** · \`Fontes/B.pas\`");
    write(LOCK_FILE, readFileSync(join(repo, LOCK_FILE), "utf8").replace("ACBR_EVIDENCE=103", "ACBR_EVIDENCE=102"));
    commit("tentativa de reutilizar o CI", signer.private);
    expect(() => readHistory(repo)).toThrow(/Aprovação histórica inválida/);
  }, 90_000);

  it("restaura o checkout e o stage quando a assinatura de uma aprovação falha", () => {
    const signer = key("autorizado", "teste@example.org");
    const other = key("outra-chave", "teste@example.org");
    write(APPROVERS_FILE, `${signer.line}\n`);
    write(".gitignore", "/.forge-*/\n");
    write(HISTORY_INDEX, "histórico original\n");
    commit("índice inicial", signer.private);
    sh("git", ["config", "gpg.format", "ssh"]);
    sh("git", ["config", "user.signingkey", join(repo, "chave-inexistente")]);
    const head = sh("git", ["rev-parse", "HEAD"]).trim();
    const files = {
      [LOCK_FILE]: formatLock({
        revision: 49443, approvedBy: "Teste <teste@example.org>", approvedAt: "2026-12-01",
        notes: "", patches: "", recipe: "", evidence: "99",
      }),
      [HISTORY_INDEX]: "histórico provisório\n",
      "changes/r49443-ci99.md": "novo relatório\n",
    };
    expect(() => commitApproval(repo, head, 49443, files)).toThrow(/commit/);
    expect(sh("git", ["status", "--porcelain"])).toBe("");
    sh("git", ["config", "user.signingkey", other.private]);
    expect(() => commitApproval(repo, head, 49443, files)).toThrow(/assinada pelo aprovador/);
    expect(sh("git", ["status", "--porcelain"])).toBe("");
    expect(sh("git", ["rev-parse", "HEAD"]).trim()).toBe(head);
    expect(readFileSync(join(repo, HISTORY_INDEX), "utf8")).toBe("histórico original\n");
  }, 30_000);
});
