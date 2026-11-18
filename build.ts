import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_MODULES, OFFICIAL_ACBR_URL, PATCHES_PATH, ROOT, patchesDigest, readLock } from "./lock.ts";
import { finalizeOutput } from "./manifest.ts";
import { IMAGE } from "./svn.ts";

function run(command: string, args: string[], env?: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: "inherit", windowsHide: true });
  if (result.error || result.status !== 0)
    throw new Error(`${command} failed (${result.error?.message ?? result.status}).`);
}

function capture(command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(result.error?.message ?? (result.stderr.trim() || command));
  return result.stdout.trim();
}

export function git(args: string[]): string {
  return capture("git", args);
}

export function build(): void {
  const revision = process.env.ACBR_REV || String(readLock().revision);
  if (!/^[1-9][0-9]*$/.test(revision) || !Number.isSafeInteger(Number(revision)))
    throw new Error("ACBR_REV must be a positive SVN revision.");
  const modules = process.env.ACBR_MODULES?.trim().split(/\s+/) ?? DEFAULT_MODULES;
  if (!modules.length || modules.some((module) => !/^[A-Za-z][A-Za-z0-9]*$/.test(module)) ||
      new Set(modules.map((module) => module.toLowerCase())).size !== modules.length)
    throw new Error("Provide a space-separated list of distinct ConsoleMT modules.");

  const native = process.platform === "darwin" && process.env.ACBR_DOCKER !== "1";
  const target = process.arch === "arm64" ? "macos-aarch64" : "macos-x86_64";
  const targets = process.env.ACBR_TARGETS?.trim().split(/\s+/) ??
    (native ? [target] : ["linux-x86_64", "windows-x86_64"]);
  const allowed = native ? [target] : ["linux-x86_64", "windows-x86_64"];
  if (new Set(targets).size !== targets.length || targets.some((item) => !allowed.includes(item)))
    throw new Error(`Unsupported targets on this build host. Available: ${allowed.join(", ")}.`);

  const output = resolve(process.env.ACBR_OUT ?? join(ROOT, "out"));
  if (existsSync(output) && readdirSync(output).length && !existsSync(join(output, "manifest.json")))
    throw new Error(`Choose an empty output directory: ${output}`);
  mkdirSync(dirname(output), { recursive: true });
  const temporary = mkdtempSync(join(dirname(output), ".forge-"));
  let preserveBackup = false;
  try {
    const stage = join(temporary, "output");
    mkdirSync(stage);
    const sha = git(["rev-parse", "HEAD"]);
    const dirty = Boolean(git(["status", "--porcelain", "--untracked-files=normal"]));
    const identity = `r${revision}-${sha.slice(0, 12)}-${patchesDigest().slice(0, 12)}`;
    if (native) {
      const cache = resolve(process.env.ACBR_CACHE ?? join(homedir(), ".cache/acbrlib-forge"));
      mkdirSync(cache, { recursive: true });
      const guard = join(cache, `${target}-lock`);
      mkdirSync(guard);
      try {
        run(process.execPath, [join(ROOT, "macos.ts")], {
          ...process.env, ACBR_REV: revision, ACBR_URL: OFFICIAL_ACBR_URL, ACBR_OUT: stage,
          ACBR_MODULES: modules.join(" "), ACBR_CACHE: cache, ACBR_SOURCE_ID: identity,
        });
      } finally {
        rmSync(guard, { recursive: true });
      }
    } else {
      run("docker", ["build", "--platform", "linux/amd64", "-t", IMAGE, join(ROOT, "docker")]);
      const container = capture("docker", [
        "create", "--platform", "linux/amd64",
        "-e", `ACBR_REV=${revision}`, "-e", `ACBR_URL=${OFFICIAL_ACBR_URL}`,
        "-e", `ACBR_MODULES=${modules.join(" ")}`, "-e", `ACBR_TARGETS=${targets.join(" ")}`,
        "-v", `${IMAGE}-${identity}:/src`,
        IMAGE,
      ]);
      try {
        run("docker", ["cp", PATCHES_PATH, `${container}:/opt/acbrlib/patches.json`]);
        run("docker", ["start", "-a", container]);
        run("docker", ["cp", `${container}:/out/.`, stage]);
      } finally {
        run("docker", ["rm", "-fv", container]);
      }
    }
    const manifest = finalizeOutput(stage, sha, dirty);
    for (const wanted of targets) {
      for (const module of modules) {
        if (!manifest.files.some((entry) => entry.target === wanted && entry.module === module))
          throw new Error(`Build did not produce ${module} for ${wanted}.`);
      }
    }
    const previous = join(temporary, "previous");
    if (existsSync(output)) renameSync(output, previous);
    try {
      renameSync(stage, output);
    } catch (error) {
      if (existsSync(previous)) {
        preserveBackup = true;
        renameSync(previous, output);
        preserveBackup = false;
      }
      throw error;
    }
    console.log(`ACBrLib r${revision}: ${output}`);
  } finally {
    if (preserveBackup) console.error(`Previous output kept at ${join(temporary, "previous")}`);
    else rmSync(temporary, { recursive: true, force: true });
  }
}
