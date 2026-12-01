import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "./helpers/connect.js";

const ENGINE_SHA = "e3ade69c134ba52645ccbf4355e80bfc9190738b06f90f0997aeea6b9845fd23";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function hasEngineName(json: string): boolean {
  const tokens = json.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return tokens.some((t) => sha(t) === ENGINE_SHA || sha(t.slice(0, 4)) === ENGINE_SHA);
}

const fetchStub = vi.fn();
let tools: Awaited<ReturnType<Awaited<ReturnType<typeof connect>>["client"]["listTools"]>>["tools"] = [];

beforeEach(async () => {
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
  const { client } = await connect();
  tools = (await client.listTools()).tools;
});
afterEach(() => vi.unstubAllGlobals());

function d(name: string): string {
  return tools.find((t) => t.name === name)?.description ?? "";
}

describe("tool descriptions", () => {
  it("protect_text", () => {
    const x = d("protect_text");
    expect(x, "protect_text").toMatch(/pseudonymi[sz]ation/);
    for (const p of [
      "can be reversed",
      "keeps the placeholder map",
      "restore_text",
      "sent to the Opami Protect API, which keeps nothing",
      "real values stay in the server",
      "unless return_map is true",
      'output: "replace"',
      "works in 7 languages",
      "costs twice as much",
      "cannot be restored",
    ]) {
      expect(x, `protect_text: ${p}`).toContain(p);
    }
  });

  it("has no beta label anywhere in tools/list", () => {
    expect(JSON.stringify(tools)).not.toMatch(/\bbeta\b/i);
  });

  it("protect_file", () => {
    const x = d("protect_file");
    expect(x, "protect_file").toMatch(/pseudonymi[sz]ation/);
    for (const p of ["to the Opami Protect API, which keeps nothing", "real values stay in the server", "no return_map"]) {
      expect(x, `protect_file: ${p}`).toContain(p);
    }
  });

  it("detect_pii", () => {
    expect(d("detect_pii"), "detect_pii").toContain("sent to the Opami Protect API, which keeps nothing");
  });

  it("restore_text runs locally", () => {
    const x = d("restore_text");
    expect(x, "restore_text").toContain("runs locally");
    expect(x, "restore_text").toContain("no network call");
    expect(x, "restore_text").toContain("not_found_count");
    expect(x, "restore_text").toContain("stay as written");
    expect(x, "restore_text").not.toContain("Opami Protect API");
    expect(x, "restore_text").not.toContain("sent to");
  });

  it("makes no anonymity claim", () => {
    expect(JSON.stringify(tools)).not.toMatch(/anonymi[sz]/i);
  });

  it("names no internal engine", () => {
    expect(hasEngineName(JSON.stringify(tools))).toBe(false);
  });

  it("does not call fetch", () => {
    expect(fetchStub).not.toHaveBeenCalled();
  });
});
