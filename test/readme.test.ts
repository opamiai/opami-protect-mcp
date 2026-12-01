import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readReadmeConfigs } from "./helpers/readme-configs.js";

const root = resolve(import.meta.dirname, "..");
const readme = readFileSync(resolve(root, "README.md"), "utf8");
const license = readFileSync(resolve(root, "LICENSE"), "utf8");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { license: string };

const ENGINE_SHA = "e3ade69c134ba52645ccbf4355e80bfc9190738b06f90f0997aeea6b9845fd23";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
function hasEngineName(text: string): boolean {
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return tokens.some((t) => sha(t) === ENGINE_SHA || sha(t.slice(0, 4)) === ENGINE_SHA);
}

const FORBIDDEN: RegExp[] = [/OPAMI_BASE_URL/, /\bbase[ _-]?url\b/i, /\bstaging\b/i, /OPAMI_MODEL/, /["']model["']\s*:/];

const EXPECTED = { command: "npx", args: ["-y", "opami-protect-mcp"], env: { OPAMI_API_KEY: "YOUR_OPAMI_API_KEY" } };

describe("README configs", () => {
  const configs = readReadmeConfigs(readme);
  for (const client of ["claude", "cursor", "codex"] as const) {
    it(`${client} config says the same thing`, () => {
      expect(configs[client], client).toEqual(EXPECTED);
    });
  }

  it("uses the server name opami-protect in each config", () => {
    expect(readme).toContain("claude mcp add opami-protect ");
    expect(readme).toContain('"opami-protect": {');
    expect(readme).toContain("[mcp_servers.opami-protect]");
  });

  it("contains the required words", () => {
    for (const w of ["protect_text", "protect_file", "detect_pii", "restore_text", "https://console.opami.ai", "OPAMI_API_KEY", "pseudonymisation", "return_map"]) {
      expect(readme, w).toContain(w);
    }
  });

  it("has no beta label", () => {
    expect(readme).not.toMatch(/\bbeta\b/i);
  });

  it("names no internal engine", () => {
    expect(hasEngineName(readme)).toBe(false);
  });

  for (const re of FORBIDDEN) {
    it(`has no ${re}`, () => {
      expect(readme).not.toMatch(re);
    });
  }

  it("LICENSE is MIT and package.json says MIT", () => {
    expect(license.startsWith("MIT License")).toBe(true);
    expect(license).toContain("Permission is hereby granted, free of charge");
    expect(pkg.license).toBe("MIT");
  });

  describe("helper errors name the client", () => {
    it("missing blocks", () => {
      expect(() => readReadmeConfigs("# nothing")).toThrow(/claude/);
    });
    it("duplicate json block", () => {
      const dup = readme + "\n```json\n{}\n```\n";
      expect(() => readReadmeConfigs(dup)).toThrow(/cursor/);
    });
    it("malformed toml block", () => {
      const bad = readme.replace('command = "npx"', 'command = "node"');
      expect(() => readReadmeConfigs(bad)).toThrow(/codex/);
    });
  });
});
