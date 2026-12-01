import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readReadmeConfigs, type ClientConfig } from "../helpers/readme-configs.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

const repoRoot = resolve(import.meta.dirname, "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const TARBALL = "opami-protect-mcp-0.1.0.tgz";

let tmp = "";
let mcpTgz = "";
let sdkTgz: string | undefined;
let sdkVersion: string | undefined;
let consumer = "";

function run(cmd: string, args: string[], cwd: string, what: string): string {
  try {
    return execFileSync(cmd, args, { cwd, env: getDefaultEnvironment(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    throw new Error(`${what} failed: ${err.message}\nstdout:\n${err.stdout ?? ""}\nstderr:\n${err.stderr ?? ""}`, { cause: e });
  }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "opami-mcp-pack-"));
  const packDir = join(tmp, "pack");
  mkdirSync(packDir);
  // No --json: the tsup build log comes first on stdout. Only the exit code is checked.
  run(npm, ["pack", "--pack-destination", packDir, "--no-update-notifier"], repoRoot, "npm pack");
  const entries = readdirSync(packDir);
  if (entries.length !== 1 || entries[0] !== TARBALL) {
    throw new Error(`expected exactly [${TARBALL}] in ${packDir}, found: ${JSON.stringify(entries)}`);
  }
  mcpTgz = join(packDir, TARBALL);
  const listing = run("tar", ["-tzf", mcpTgz], tmp, "tar -tzf").split("\n");
  for (const f of ["package/dist/index.js", "package/package.json"]) {
    if (!listing.includes(f)) throw new Error(`tarball lacks ${f}; listing:\n${listing.join("\n")}`);
  }
  const vendorDir = join(repoRoot, "vendor");
  let vendored: string[] = [];
  try {
    vendored = readdirSync(vendorDir).filter((f) => /^opami-protect-.*\.tgz$/.test(f));
  } catch {
    /* no vendor dir */
  }
  if (vendored.length > 1) throw new Error(`more than one vendored SDK: ${vendored.join(", ")}`);
  if (vendored[0]) {
    sdkTgz = join(vendorDir, vendored[0]);
    sdkVersion = /^opami-protect-(\d+\.\d+\.\d+)\.tgz$/.exec(vendored[0])?.[1];
    if (!sdkVersion) throw new Error(`cannot read SDK version from ${vendored[0]}`);
  }
  // One consumer install, shared by (b) and (d).
  consumer = join(tmp, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true }));
  run(
    npm,
    ["install", "--prefer-offline", "--no-audit", "--no-fund", "--no-update-notifier", ...(sdkTgz ? [sdkTgz] : []), mcpTgz],
    consumer,
    "npm install",
  );
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

async function checkServer(
  command: string,
  args: string[],
  cwd: string,
  checkStderr: boolean,
  env: Record<string, string> = getDefaultEnvironment(),
  label = "",
): Promise<void> {
  const transport = new StdioClientTransport({ command, args, cwd, env, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
  const errors: unknown[] = [];
  transport.onerror = (e) => errors.push(e);
  const client = new Client({ name: "pack-test", version: "0.0.0" });
  try {
    await client.connect(transport);
    expect(client.getServerVersion()).toMatchObject({ name: "opami-protect-mcp", version: "0.1.0" });
    expect(client.getServerCapabilities()?.tools).toBeDefined();
    const names = (await client.listTools()).tools.map((t) => t.name);
    if (label) expect([...names].sort()).toEqual(["detect_pii", "protect_file", "protect_text", "restore_text"]);
    else expect(names).toEqual(expect.arrayContaining(["protect_text", "protect_file", "detect_pii", "restore_text"]));
    expect(errors, `transport errors; stderr:\n${stderr}`).toEqual([]);
    if (checkStderr) expect(stderr).toBe("");
  } catch (e) {
    throw new Error(`${label ? `[${label}] ` : ""}${(e as Error).message}\nchild stderr:\n${stderr}`, { cause: e });
  } finally {
    await client.close();
  }
}

describe("packed tarball", () => {
  it("(a) has the expected metadata and a shebang bin", () => {
    const pkg = JSON.parse(run("tar", ["-xzOf", mcpTgz, "package/package.json"], tmp, "tar extract package.json")) as {
      name: string;
      version: string;
      mcpName?: string;
      license: string;
      engines: { node: string };
      bin: Record<string, string>;
      dependencies: Record<string, string>;
    };
    expect(pkg.name).toBe("opami-protect-mcp");
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.license).toBe("MIT");
    const serverJson = JSON.parse(readFileSync(join(repoRoot, "server.json"), "utf8")) as { name: string };
    expect(pkg.mcpName).toBe(serverJson.name);
    expect(pkg.engines.node).toBe(">=22");
    expect(pkg.bin["opami-protect-mcp"]).toBe("dist/index.js");
    expect(pkg.dependencies["opami-protect"]).toMatch(/^\^\d+\.\d+\.\d+$/);
    if (sdkVersion) expect(pkg.dependencies["opami-protect"]).toBe(`^${sdkVersion}`);
    for (const [name, value] of Object.entries(pkg.dependencies)) {
      expect(value, `dependency ${name}`).not.toMatch(/^(file:|link:|git|\.)/);
    }
    const index = run("tar", ["-xzOf", mcpTgz, "package/dist/index.js"], tmp, "tar extract dist/index.js");
    expect(index.startsWith("#!/usr/bin/env node")).toBe(true);
  });

  it("tarball holds only what users need", () => {
    const listing = run("tar", ["-tzf", mcpTgz], tmp, "tar -tzf")
      .split("\n")
      .filter((l) => l !== "");
    const allowed = /^package\/(package\.json|README\.md|LICENSE|dist\/[^/]+\.(js|d\.ts))$/;
    const offenders = listing.filter((f) => !allowed.test(f));
    expect(offenders, `files outside the allowlist:\n${offenders.join("\n")}`).toEqual([]);
    for (const f of ["package/LICENSE", "package/README.md", "package/package.json", "package/dist/index.js"]) {
      expect(listing, `missing ${f}`).toContain(f);
    }
    expect(
      listing.some((f) => /^package\/dist\/[^/]+\.d\.ts$/.test(f)),
      "no package/dist/*.d.ts in tarball",
    ).toBe(true);

    const contents = join(tmp, "contents");
    mkdirSync(contents);
    execFileSync("tar", ["-xzf", mcpTgz, "-C", contents]);
    const home = homedir();
    const checks: Array<[string, (t: string) => string | undefined]> = [
      ["sourceMappingURL", (t) => (t.includes("sourceMappingURL") ? "sourceMappingURL" : undefined)],
      ["repo root", (t) => (t.includes(repoRoot) ? repoRoot : undefined)],
      ["home dir", (t) => (home.length > 1 && t.includes(home) ? home : undefined)],
      ["unix home path", (t) => /\/(Users|home)\/[^/\s"']+\//.exec(t)?.[0]],
      ["windows home path", (t) => /[A-Za-z]:\\\\Users\\\\/.exec(t)?.[0]],
    ];
    const problems: string[] = [];
    for (const f of listing.filter((l) => l.startsWith("package/dist/"))) {
      const text = readFileSync(join(contents, f), "utf8");
      for (const [, check] of checks) {
        const m = check(text);
        if (m) problems.push(`${f}: ${m}`);
      }
    }
    expect(problems, `dist files with local paths or source maps:\n${problems.join("\n")}`).toEqual([]);
  });

  it("(b) installs into a consumer and the bin answers initialize and tools/list", async () => {
    const bin = join(consumer, "node_modules", ".bin", "opami-protect-mcp");
    await checkServer(bin, [], consumer, true);
  });

  it.skipIf(process.platform === "win32")("(c) npm exec answers initialize and tools/list", async () => {
    const cwd = join(tmp, "exec-cwd");
    mkdirSync(cwd);
    const args = [
      "exec",
      "--yes",
      "--prefer-offline",
      "--no-update-notifier",
      ...(sdkTgz ? ["--package", sdkTgz] : []),
      "--package",
      mcpTgz,
      "--",
      "opami-protect-mcp",
    ];
    await checkServer(npm, args, cwd, false);
  });

  it.skipIf(process.platform === "win32")("(d) each README config runs verbatim against the packed tarball", async () => {
    const configs = readReadmeConfigs(readFileSync(join(repoRoot, "README.md"), "utf8"));
    const prefix = mkdtempSync(join(tmpdir(), "opami-mcp-prefix-"));
    const cache = mkdtempSync(join(tmpdir(), "opami-mcp-cache-"));
    try {
      for (const [client, cfg] of Object.entries(configs) as [string, ClientConfig][]) {
        const env: Record<string, string> = { ...getDefaultEnvironment() };
        for (const [k, v] of Object.entries(cfg.env)) env[k] = v === "YOUR_OPAMI_API_KEY" ? "opk_test_readme" : v;
        env.npm_config_offline = "true";
        env.npm_config_update_notifier = "false";
        env.npm_config_prefix = prefix;
        env.npm_config_cache = cache;
        await checkServer(cfg.command, cfg.args, consumer, false, env, client);
      }
    } finally {
      rmSync(prefix, { recursive: true, force: true });
      rmSync(cache, { recursive: true, force: true });
    }
  });
});
