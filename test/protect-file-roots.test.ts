import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

const body = {
  request_id: "req_r1",
  model: "protect-v1",
  detections: [],
  usage: { characters: 5, cost_eur: "0.00000500" },
  placeholder_text: "ok",
  placeholders: [],
};

let api: ReturnType<typeof mockApi>;
let base: string;
let root: string;
let outside: string;
let outsideFile: string;
let closers: (() => Promise<void>)[];

beforeEach(async () => {
  base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "pfr-")));
  root = path.join(base, "root");
  outside = path.join(base, "outside");
  await fsp.mkdir(root);
  await fsp.mkdir(outside);
  outsideFile = path.join(outside, "secret.txt");
  await fsp.writeFile(outsideFile, "TOP-SECRET-OUTSIDE-CONTENT Ana Silva");
  await fsp.writeFile(path.join(root, "in.txt"), "hello Ana");
  api = mockApi([{ body }]);
  closers = [];
});
afterEach(async () => {
  for (const c of closers) await c();
  api.restore();
  vi.restoreAllMocks();
  await fsp.rm(base, { recursive: true, force: true });
});

async function call(roots: string[] | undefined, p: string) {
  const c = await connect({}, roots === undefined ? {} : { roots });
  closers.push(c.close);
  return c.client.callTool({ name: "protect_file", arguments: { path: p } });
}

function expectRefused(res: Awaited<ReturnType<typeof call>>, code: string) {
  expect(res.isError).toBe(true);
  expect(JSON.parse((res.content as { text: string }[])[0]!.text).code).toBe(code);
  expect(api.requests).toHaveLength(0);
  const s = JSON.stringify(res);
  expect(s).not.toContain("TOP-SECRET-OUTSIDE-CONTENT");
  expect(s).not.toContain(outsideFile);
  expect(s).not.toContain(outside);
}

describe("protect_file workspace roots", () => {
  it("18. path outside every root", async () => {
    expectRefused(await call([root], outsideFile), "path_outside_roots");
  });

  it("19. symlink file inside the root resolving outside", async () => {
    await fsp.symlink(outsideFile, path.join(root, "link.txt"));
    expectRefused(await call([root], path.join(root, "link.txt")), "path_outside_roots");
  });

  it("19b. symlinked directory resolving outside, and a missing file behind it", async () => {
    await fsp.symlink(outside, path.join(root, "dirlink"));
    expectRefused(await call([root], path.join(root, "dirlink", "secret.txt")), "path_outside_roots");
    expectRefused(await call([root], path.join(root, "dirlink", "missing.txt")), "path_outside_roots");
  });

  it("20. .. path that escapes", async () => {
    expectRefused(await call([root], path.join(root, "..", "outside", "secret.txt")), "path_outside_roots");
  });

  it("21. client with no roots capability", async () => {
    expectRefused(await call(undefined, path.join(root, "in.txt")), "no_roots");
  });

  it("22. client with an empty roots list", async () => {
    expectRefused(await call([], path.join(root, "in.txt")), "no_roots");
    expectRefused(await call([], outsideFile), "no_roots");
  });

  it("23. control: a file inside the root makes exactly one fetch", async () => {
    const res = await call([root], path.join(root, "in.txt"));
    expect(res.isError).toBeFalsy();
    expect(api.requests).toHaveLength(1);
  });
});
