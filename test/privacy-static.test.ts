import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../src");
const PKG = path.resolve(import.meta.dirname, "../package.json");

function listTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? listTs(p) : e.name.endsWith(".ts") ? [p] : [];
  });
}
const files = listTs(SRC).map((f) => ({
  rel: path.relative(path.resolve(SRC, ".."), f).split(path.sep).join("/"),
  text: readFileSync(f, "utf8"),
}));

interface Hit {
  file: string;
  line: number;
  match: string;
  lineText: string;
}
function scan(re: RegExp): Hit[] {
  const hits: Hit[] = [];
  for (const f of files) {
    for (const m of f.text.matchAll(new RegExp(re.source, "g" + re.flags.replace("g", "")))) {
      const line = f.text.slice(0, m.index).split("\n").length;
      hits.push({ file: f.rel, line, match: m[0], lineText: f.text.split("\n")[line - 1]! });
    }
  }
  return hits;
}
const show = (hits: Hit[]) => hits.map((h) => `${h.file}:${h.line} ${h.match}`).join("\n");
const noMatches = (re: RegExp, exempt: (h: Hit) => boolean = () => false) =>
  show(scan(re).filter((h) => !exempt(h)));

const NET_MODULES =
  /(?:from|import\s*\(|require\s*\()\s*["'](?:node:)?(?:http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster)["']/;
const FILE_WRITES =
  /\b(?:writeFile|appendFile|createWriteStream|mkdir|mkdtemp|rename|rm|rmdir|unlink|copyFile|cp|symlink|link|truncate|ftruncate|chmod|lchmod|chown|lchown|utimes|lutimes|futimes|writeSync|writev)(?:Sync)?\s*\(/;
const FILE_READS =
  /\b(?:readFile|createReadStream|openSync|opendir|readdir|readlink|readv|openAsBlob|watch|watchFile)(?:Sync)?\s*\(/;

describe("privacy static scan of src", () => {
  it("reads the source files", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  const forbidden: [string, RegExp][] = [
    ["console call", /\bconsole\s*\.\s*\w+\s*\(/],
    ["console index", /\bconsole\s*\[/],
    ["console alias", /=\s*console\b/],
    ["globalThis.console", /globalThis\.console\b/],
    ["process.stdout", /\bprocess\s*\.\s*stdout\b/],
    ["network module", NET_MODULES],
    ["direct fetch", /\bfetch\s*\(/],
    ["XHR/WebSocket/EventSource", /\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource)\b/],
    ["file write", FILE_WRITES],
  ];
  for (const [name, re] of forbidden) {
    it(`has no ${name}`, () => {
      expect(noMatches(re)).toBe("");
    });
  }

  it("has no file read other than the guarded ones", () => {
    // readFileSync in src/server.ts is allowed (checked below).
    expect(noMatches(FILE_READS, (h) => h.file === "src/server.ts" && /^readFileSync\s*\($/.test(h.match))).toBe("");
  });

  it("writes to stderr once, in src/index.ts, with a plain string literal", () => {
    const hits = scan(/\bprocess\s*\.\s*stderr\b/);
    expect(show(hits)).toBe(hits.length === 1 ? `src/index.ts:${hits[0]!.line} ${hits[0]!.match}` : "exactly one in src/index.ts");
    expect(hits[0]!.lineText).toMatch(/process\.stderr\.write\(\s*"[^"$`]*"\s*\)/);
    const writes = scan(/\.\s*write\s*\(/);
    expect(writes.map((h) => h.file)).toEqual(["src/index.ts"]);
    expect(writes).toHaveLength(1);
  });

  it("reads its own package.json once, in src/server.ts", () => {
    const hits = scan(/\breadFileSync\s*\(/);
    expect(hits.map((h) => h.file)).toEqual(["src/server.ts"]);
    expect(hits[0]!.lineText + "\n" + files.find((f) => f.rel === "src/server.ts")!.text).toMatch(
      /readFileSync\(\s*new URL\(\s*"\.\.\/package\.json"\s*,\s*import\.meta\.url\s*\)/,
    );
  });

  it("opens files only through fsp.open in src/workspace.ts, read-only", () => {
    const hits = scan(/\bopen\s*\(/);
    expect(hits.map((h) => `${h.file}`)).toEqual(["src/workspace.ts"]);
    expect(hits).toHaveLength(1);
    const ws = files.find((f) => f.rel === "src/workspace.ts")!.text;
    const call = ws.match(/\bfsp\s*\.\s*open\s*\(([^)]*)\)/);
    expect(call, "fsp.open( call in src/workspace.ts").not.toBeNull();
    const args = call![1]!;
    expect(args).toContain("O_RDONLY");
    for (const bad of ["O_WRONLY", "O_RDWR", "O_CREAT", "O_APPEND", "O_TRUNC"]) expect(args).not.toContain(bad);
    expect(args).not.toMatch(/["']/);
  });

  it("imports fs only as fsp (workspace) and readFileSync (server)", () => {
    const bad: string[] = [];
    for (const f of files) {
      for (const m of f.text.matchAll(/^import\s.*from\s+["'](?:node:)?fs(?:\/promises)?["'].*$/gm)) {
        const line = m[0];
        if (/^import\s+type\b/.test(line)) continue;
        const ok =
          (f.rel === "src/workspace.ts" && /^import\s+fsp\s+from\s+["']node:fs\/promises["']/.test(line)) ||
          (f.rel === "src/server.ts" && /^import\s*\{\s*readFileSync\s*\}\s*from\s+["']node:fs["']/.test(line));
        if (!ok) bad.push(`${f.rel}: ${line}`);
      }
    }
    expect(bad.join("\n")).toBe("");
  });

  it("uses only realpath, lstat, stat, open and constants on fsp", () => {
    const ws = files.find((f) => f.rel === "src/workspace.ts")!;
    const members = [...ws.text.matchAll(/\bfsp\s*\.\s*(\w+)/g)].map((m) => m[1]!);
    expect(members.length).toBeGreaterThan(0);
    const allowed = new Set(["realpath", "lstat", "stat", "open", "constants"]);
    expect(members.filter((m) => !allowed.has(m))).toEqual([]);
    expect(files.filter((f) => f.rel !== "src/workspace.ts" && /\bfsp\b/.test(f.text)).map((f) => f.rel)).toEqual([]);
  });
});

describe("privacy package scan", () => {
  const pkg = JSON.parse(readFileSync(PKG, "utf8")) as Record<string, any>;

  it("has exactly the three allowed dependencies", () => {
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@modelcontextprotocol/sdk", "opami-protect", "zod"]);
  });
  it("has no optional or peer dependencies", () => {
    expect(pkg.optionalDependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
  });
  it("has no install scripts", () => {
    for (const s of ["preinstall", "install", "postinstall"]) expect(pkg.scripts?.[s]).toBeUndefined();
  });
});
