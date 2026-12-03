import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPECTED, FORBIDDEN, hasEngineName } from "./helpers/listing-rules.js";

const root = resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(resolve(root, f), "utf8");

const REPO = "https://github.com/opamiai/opami-protect-mcp";
const TOOLS = ["protect_text", "protect_file", "detect_pii", "restore_text"];
const server = JSON.parse(read("server.json")) as { description: string };
const readme = read("README.md");
const listing = read("docs/listing.md");
const glamaText = read("glama.json");
const smitheryPath = resolve(root, "smithery.yaml");
const smithery = existsSync(smitheryPath) ? readFileSync(smitheryPath, "utf8") : null;

function fenced(text: string, lang: string): string[] {
  const re = /^```([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
  return [...text.matchAll(re)].filter((m) => m[1] === lang).map((m) => m[2] ?? "");
}

describe("glama.json", () => {
  const glama = JSON.parse(glamaText) as Record<string, unknown>;
  it("has exactly $schema and maintainers", () => {
    expect(Object.keys(glama).sort()).toEqual(["$schema", "maintainers"]);
    expect(glama["$schema"]).toBe("https://glama.ai/mcp/schemas/server.json");
    const m = glama["maintainers"] as unknown[];
    expect(Array.isArray(m) && m.length > 0 && m.every((x) => typeof x === "string" && x !== "")).toBe(true);
  });
});

describe("smithery.yaml", () => {
  it("when present, describes the stdio server", () => {
    if (smithery === null) return;
    for (const w of ["type: stdio", "opamiApiKey", "npx", "-y", "opami-protect-mcp", "OPAMI_API_KEY"]) {
      expect(smithery, w).toContain(w);
    }
    expect(smithery).toMatch(/required:[\s\S]*opamiApiKey/);
  });
});

describe("docs/listing.md", () => {
  it("repeats the server.json description verbatim", () => {
    expect(listing).toContain(server.description);
  });
  it("names the package, the tools and the links", () => {
    for (const w of ["Opami Protect", "opami-protect-mcp", ...TOOLS, REPO, "https://console.opami.ai", "https://console.opami.ai/docs"]) {
      expect(listing, w).toContain(w);
    }
  });
  it("has the Cursor JSON block, same as the README", () => {
    const blocks = fenced(listing, "json");
    expect(blocks).toHaveLength(1);
    expect(JSON.parse(blocks[0]!).mcpServers["opami-protect"]).toEqual(EXPECTED);
    expect(blocks[0]).toBe(fenced(readme, "json")[0]);
  });
  it("names every directory", () => {
    for (const d of ["Glama", "Smithery", "mcp.so", "PulseMCP", "Context7"]) expect(listing, d).toContain(d);
  });
  it("has tags", () => {
    expect(listing).toMatch(/`privacy`.*`pii`.*`pseudonymisation`.*`security`/);
  });
  it("longer description is 3 to 5 sentences", () => {
    const m = /## Longer description\s+([\s\S]*?)\n## /.exec(listing);
    const n = (m?.[1] ?? "").split(/(?<=[.!?])\s+/).filter(Boolean).length;
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(5);
  });
  it("says what it is about when smithery.yaml is absent", () => {
    if (smithery === null) expect(listing).toMatch(/no `smithery\.yaml`/);
  });
});

describe("README", () => {
  it("links the repo near the top", () => {
    expect(readme.split("\n").slice(0, 8).join("\n")).toContain(REPO);
  });
  it("adds no extra sh, json or toml block", () => {
    for (const l of ["sh", "json", "toml"]) expect(fenced(readme, l)).toHaveLength(1);
  });
});

describe("new files pass the word checks", () => {
  const files: [string, string][] = [["glama.json", glamaText], ["docs/listing.md", listing]];
  if (smithery !== null) files.push(["smithery.yaml", smithery]);
  for (const [name, text] of files) {
    it(`${name} names no engine`, () => {
      expect(hasEngineName(text)).toBe(false);
    });
    for (const re of FORBIDDEN) {
      it(`${name} has no ${re}`, () => {
        expect(text).not.toMatch(re);
      });
    }
    it(`${name} has no beta label`, () => {
      expect(text).not.toMatch(/\bbeta\b/i);
    });
  }
});
