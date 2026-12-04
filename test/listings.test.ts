import { existsSync, readdirSync, readFileSync } from "node:fs";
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
const skillPath = "skills/opami-protect/SKILL.md";
const skill = read(skillPath);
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

describe("SKILL.md", () => {
  it("is the only file in its folder", () => {
    expect(readdirSync(resolve(root, "skills/opami-protect"))).toEqual(["SKILL.md"]);
  });
  it("has name and a when-to-use description", () => {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill)?.[1] ?? "";
    expect(fm).toMatch(/^name: opami-protect$/m);
    const d = /^description: (.+)$/m.exec(fm)?.[1] ?? "";
    for (const w of ["names", "emails", "phone numbers", "private data", "hide", "mask", "pseudonymise", "restore"]) expect(d, w).toContain(w);
  });
  it("names the tools and the key guidance", () => {
    for (const w of [...TOOLS, "map_id", "exclude", "return_map", "500", "twice as much", "opami-protect"]) expect(skill, w).toContain(w);
    expect(skill).toMatch(/cannot be restored/);
    expect(skill).toMatch(/real values/);
    expect(skill).toMatch(/locally/);
  });
});

describe("README skill and AGENTS.md sections", () => {
  it("has the skill section with one bash block", () => {
    expect(readme).toContain("## Claude Code skill");
    const b = fenced(readme, "bash");
    expect(b).toHaveLength(1);
    expect(b[0]).toContain("https://raw.githubusercontent.com/opamiai/opami-protect-mcp/main/skills/opami-protect/SKILL.md");
    expect(b[0]).toContain("~/.claude/skills/opami-protect/");
    expect(readme).toContain(".claude/skills/");
  });
  it("has the AGENTS.md snippet with 4 to 6 bullets naming every tool", () => {
    expect(readme).toContain("## AGENTS.md snippet");
    const b = fenced(readme, "markdown");
    expect(b).toHaveLength(1);
    const bullets = b[0]!.split("\n").filter((l) => l.startsWith("- "));
    expect(bullets.length).toBeGreaterThanOrEqual(4);
    expect(bullets.length).toBeLessThanOrEqual(6);
    for (const w of [...TOOLS, "map_id"]) expect(b[0], w).toContain(w);
  });
});

describe("new files pass the word checks", () => {
  const files: [string, string][] = [["glama.json", glamaText], ["docs/listing.md", listing], [skillPath, skill]];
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

describe("answers the MCP question for PII redaction", () => {
  const opener = readme.slice(0, readme.indexOf("\n## "));
  const pkg = JSON.parse(read("package.json")) as { description: string; keywords?: string[] };

  it("README opener says what it is in its first sentence", () => {
    const first = opener.split("\n").find((l) => /^[A-Za-z]/.test(l)) ?? "";
    for (const w of ["MCP server", "PII", "detection", "redaction", "pseudonymisation", "Claude Code", "Cursor", "Codex"]) {
      expect(first.split(". ")[0], w).toContain(w);
    }
  });
  it("README opener has the install command, the key, the tools and the repo", () => {
    for (const w of ["MCP server", "PII", "redaction", "Claude Code", "Cursor", "Codex", "OPAMI_API_KEY", REPO, ...TOOLS]) {
      expect(opener, w).toContain(w);
    }
    expect(opener).toContain("[![npm](https://img.shields.io/npm/v/opami-protect-mcp)]");
  });
  it("README opener command is the tested config command", () => {
    const cmd = [...opener.matchAll(/`(npx [^`]+)`/g)].map((m) => m[1]);
    expect(cmd).toEqual([[EXPECTED.command, ...EXPECTED.args].join(" ")]);
  });
  it("package.json description and keywords", () => {
    expect(pkg.description.startsWith("MCP server for PII detection and redaction")).toBe(true);
    expect(pkg.keywords).toEqual([
      "mcp", "mcp-server", "model-context-protocol", "pii", "pii-detection", "pii-redaction", "redaction", "data-masking",
      "pseudonymisation", "pseudonymization", "privacy", "gdpr", "claude-code", "cursor", "codex", "llm",
    ]);
    for (const k of pkg.keywords ?? []) expect(k).not.toMatch(/anonymi/i);
  });
  it("server.json description names PII and redaction, fits 100 characters and is the Short description", () => {
    expect(server.description).toContain("PII");
    expect(server.description).toContain("redaction");
    expect(server.description.length).toBeLessThanOrEqual(100);
    const short = /## Short description\s+([^\n]+)/.exec(listing)?.[1];
    expect(short).toBe(server.description);
  });

  const fields = listing.slice(listing.indexOf("## Fields each directory asks for"));
  it("docs/listing.md has the fields section for each directory, with a date", () => {
    expect(listing).toContain("## Fields each directory asks for");
    for (const d of ["### MCP Registry", "### Glama", "### LobeHub", "### omri374/awesome-pii"]) expect(fields, d).toContain(d);
    for (const part of fields.split("\n### ").slice(1, 5)) {
      expect(part).toMatch(/Checked: https:\/\/\S+/);
      expect(part).toContain("2026");
    }
  });
  it("docs/listing.md has at most 20 GitHub topics and the About text", () => {
    const topicsPart = /### GitHub topics\s+([\s\S]*?)\n### /.exec(fields)?.[1] ?? "";
    const line = topicsPart.split("\n").find((l) => l.startsWith("`")) ?? "";
    const topics = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    expect(topics.length).toBeGreaterThan(0);
    expect(topics.length).toBeLessThanOrEqual(20);
    expect(new Set(topics).size).toBe(topics.length);
    for (const t of ["ai", "gdpr", "llm", "mcp", "mcp-server", "pii", "privacy", "pii-detection", "redaction", "pii-redaction",
      "data-masking", "pseudonymization", "model-context-protocol", "claude-code", "presidio-alternative"]) {
      expect(topics, t).toContain(t);
    }
    for (const t of topics) expect(t).toMatch(/^[a-z0-9][a-z0-9-]{0,49}$/);
    const about = /### GitHub About text\s+([^\n]+)/.exec(fields)?.[1] ?? "";
    expect(about.startsWith("MCP server for PII detection and redaction")).toBe(true);
    expect(about.length).toBeLessThanOrEqual(350);
  });
  it("no em dash in the listing files", () => {
    for (const f of ["README.md", "docs/listing.md", "package.json", "server.json", skillPath]) {
      expect(read(f), f).not.toContain("—");
    }
  });
});
