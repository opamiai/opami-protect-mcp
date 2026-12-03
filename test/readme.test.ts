import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readReadmeConfigs } from "./helpers/readme-configs.js";
import { EXPECTED, FORBIDDEN, hasEngineName } from "./helpers/listing-rules.js";

const root = resolve(import.meta.dirname, "..");
const readme = readFileSync(resolve(root, "README.md"), "utf8");
const license = readFileSync(resolve(root, "LICENSE"), "utf8");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { license: string };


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
