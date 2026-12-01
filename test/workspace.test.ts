import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ToolError, runTool } from "../src/tool-result.js";
import {
  isInside,
  normaliseInside,
  openNoFollow,
  openWorkspaceFile,
  resolveInsideRoots,
  verifyOpened,
  type WorkspaceRoot,
} from "../src/workspace.js";

const isWindows = process.platform === "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

/** Roots as getWorkspaceRoots would build them, without touching the fsp spies. */
function rootsOf(...dirs: string[]): WorkspaceRoot[] {
  return dirs.map((d) => ({ given: path.resolve(d), real: fs.realpathSync(d) }));
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ToolError) return err.code;
    throw err;
  }
  throw new Error("expected a ToolError, got success");
}

/** The MCP tool result a refusal renders to (what the agent would see). */
async function rendered(p: () => Promise<unknown>): Promise<string> {
  return JSON.stringify(
    await runTool(async () => {
      await p();
      throw new Error("expected a refusal");
    }),
  );
}

function write(p: string, text = "secret"): string {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

function fakeServer(dirs: string[]): Server {
  return {
    getClientCapabilities: () => ({ roots: {} }),
    listRoots: async () => ({ roots: dirs.map((d) => ({ uri: pathToFileURL(d).href })) }),
  } as unknown as Server;
}

let base: string; // real path of a fresh temp dir
let root: string; // base/work
let outside: string; // base/outside
const toRestore: string[] = [];

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opm-ws-")));
  root = path.join(base, "work");
  outside = path.join(base, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const p of toRestore.splice(0)) fs.chmodSync(p, 0o700);
  fs.rmSync(base, { recursive: true, force: true });
});

describe("isInside", () => {
  it("uses path.relative, not a prefix", () => {
    expect(isInside("/a/work", "/a/work")).toBe(true);
    expect(isInside("/a/work", "/a/work/x/y")).toBe(true);
    expect(isInside("/a/work", "/a/work-other/x")).toBe(false);
    expect(isInside("/a/work", "/a")).toBe(false);
    expect(isInside("/a/work", "/a/work/..x")).toBe(true);
  });
});

describe("resolveInsideRoots", () => {
  // 1
  it("resolves a file directly in a root and in a nested folder", async () => {
    const a = write(path.join(root, "a.txt"));
    const b = write(path.join(root, "sub", "deep", "b.txt"));
    const roots = rootsOf(root);
    expect(await resolveInsideRoots(a, roots)).toBe(a);
    expect(await resolveInsideRoots(b, roots)).toBe(b);
  });

  // 2
  it("refuses a sibling folder outside the root before any realpath or lstat call", async () => {
    const secret = write(path.join(outside, "secret.txt"));
    const roots = rootsOf(root);
    const realpath = vi.spyOn(fsp, "realpath");
    const lstat = vi.spyOn(fsp, "lstat");
    expect(await codeOf(resolveInsideRoots(secret, roots))).toBe("path_outside_roots");
    expect(await codeOf(resolveInsideRoots(path.join(outside, "missing.txt"), roots))).toBe(
      "path_outside_roots",
    );
    expect(realpath).not.toHaveBeenCalled();
    expect(lstat).not.toHaveBeenCalled();
  });

  // 3
  it("refuses .. escapes", async () => {
    write(path.join(outside, "secret.txt"));
    fs.mkdirSync(path.join(root, "sub"));
    const roots = rootsOf(root);
    for (const p of [
      `${root}/../outside/secret.txt`,
      `${root}/sub/../../outside/secret.txt`,
    ]) {
      expect(await codeOf(resolveInsideRoots(p, roots))).toBe("path_outside_roots");
    }
  });

  it.skipIf(isWindows)("4: refuses a file symlink pointing outside, without naming the target", async () => {
    const secret = write(path.join(outside, "secret.txt"));
    fs.symlinkSync(secret, path.join(root, "link.txt"));
    const roots = rootsOf(root);
    const p = path.join(root, "link.txt");
    expect(await codeOf(resolveInsideRoots(p, roots))).toBe("path_outside_roots");
    const text = await rendered(() => resolveInsideRoots(p, roots));
    expect(text).toContain("path_outside_roots");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(outside);
  });

  it.skipIf(isWindows)("5: refuses a file behind a directory symlink pointing outside", async () => {
    write(path.join(outside, "secret.txt"));
    fs.symlinkSync(outside, path.join(root, "link"));
    expect(await codeOf(resolveInsideRoots(path.join(root, "link", "secret.txt"), rootsOf(root)))).toBe(
      "path_outside_roots",
    );
  });

  describe.skipIf(isWindows)("5a: no existence oracle behind links", () => {
    it("link to an outside directory: missing and present files give identical results", async () => {
      write(path.join(outside, "secret.txt"));
      fs.symlinkSync(outside, path.join(root, "link"));
      const roots = rootsOf(root);
      const present = path.join(root, "link", "secret.txt");
      const missing = path.join(root, "link", "missing.txt");
      const deeper = path.join(root, "link", "missing-dir", "x.txt");
      for (const p of [present, missing, deeper]) {
        expect(await codeOf(resolveInsideRoots(p, roots))).toBe("path_outside_roots");
      }
      const a = await rendered(() => resolveInsideRoots(present, roots));
      expect(await rendered(() => resolveInsideRoots(missing, roots))).toBe(a);
      expect(await rendered(() => resolveInsideRoots(deeper, roots))).toBe(a);
    });

    it("ENOTDIR behind a link to an outside file", async () => {
      const secret = write(path.join(outside, "secret.txt"));
      fs.symlinkSync(secret, path.join(root, "filelink"));
      const roots = rootsOf(root);
      const p = path.join(root, "filelink", "x");
      expect(await codeOf(resolveInsideRoots(p, roots))).toBe("path_outside_roots");
      expect(await rendered(() => resolveInsideRoots(p, roots))).toBe(
        await rendered(() => resolveInsideRoots(path.join(root, "filelink"), roots)),
      );
    });

    it("dangling link: same result before and after the outside target exists", async () => {
      const target = path.join(outside, "later.txt");
      const link = path.join(root, "dangling");
      fs.symlinkSync(target, link);
      const roots = rootsOf(root);
      expect(await codeOf(resolveInsideRoots(link, roots))).toBe("path_outside_roots");
      const before = await rendered(() => resolveInsideRoots(link, roots));
      write(target);
      expect(await codeOf(resolveInsideRoots(link, roots))).toBe("path_outside_roots");
      expect(await rendered(() => resolveInsideRoots(link, roots))).toBe(before);
    });

    it.skipIf(isRoot)("unreadable (mode 000) outside directory behind a link", async () => {
      const locked = path.join(outside, "locked");
      write(path.join(locked, "x.txt"));
      fs.chmodSync(locked, 0o000);
      toRestore.push(locked);
      fs.symlinkSync(outside, path.join(root, "link"));
      const roots = rootsOf(root);
      const present = path.join(root, "link", "locked", "x.txt");
      const missing = path.join(root, "link", "locked", "nope.txt");
      expect(await codeOf(resolveInsideRoots(present, roots))).toBe("path_outside_roots");
      expect(await codeOf(resolveInsideRoots(missing, roots))).toBe("path_outside_roots");
      expect(await rendered(() => resolveInsideRoots(missing, roots))).toBe(
        await rendered(() => resolveInsideRoots(present, roots)),
      );
    });

    it("controls inside the root give file_not_found", async () => {
      write(path.join(root, "file.txt"));
      fs.mkdirSync(path.join(root, "sub"));
      const roots = rootsOf(root);
      for (const p of [
        path.join(root, "sub", "missing.txt"),
        path.join(root, "missing-dir", "x.txt"),
        path.join(root, "file.txt", "x"),
      ]) {
        expect(await codeOf(resolveInsideRoots(p, roots))).toBe("file_not_found");
      }
    });
  });

  it.skipIf(isWindows)("6: allows a symlink to another file inside the root, resolving to the target", async () => {
    const target = write(path.join(root, "sub", "real.txt"));
    fs.symlinkSync(target, path.join(root, "alias.txt"));
    expect(await resolveInsideRoots(path.join(root, "alias.txt"), rootsOf(root))).toBe(target);
  });

  // 7
  it("refuses the prefix trick (work vs work-other)", async () => {
    const other = write(path.join(base, "work-other", "a.txt"));
    expect(await codeOf(resolveInsideRoots(other, rootsOf(root)))).toBe("path_outside_roots");
  });

  it.skipIf(isWindows)("8: a root given through a symlinked folder allows either spelling", async () => {
    const file = write(path.join(root, "a.txt"));
    const alias = path.join(base, "alias");
    fs.symlinkSync(root, alias);
    const roots = rootsOf(alias);
    expect(roots[0]).toEqual({ given: alias, real: root });
    expect(await resolveInsideRoots(path.join(alias, "a.txt"), roots)).toBe(file);
    expect(await resolveInsideRoots(file, roots)).toBe(file);
  });

  // 9
  it("two roots: absolute path in the second is allowed, a relative path is ambiguous", async () => {
    const second = path.join(base, "second");
    const file = write(path.join(second, "b.txt"));
    const roots = rootsOf(root, second);
    expect(await resolveInsideRoots(file, roots)).toBe(file);
    expect(await codeOf(resolveInsideRoots("b.txt", roots))).toBe("ambiguous_relative_path");
  });

  it("one root: a relative path resolves inside it, ../x is refused", async () => {
    const file = write(path.join(root, "sub", "a.txt"));
    write(path.join(outside, "x"));
    const roots = rootsOf(root);
    expect(await resolveInsideRoots("sub/a.txt", roots)).toBe(file);
    expect(await resolveInsideRoots("./sub/../sub/a.txt", roots)).toBe(file);
    expect(await codeOf(resolveInsideRoots("../outside/x", roots))).toBe("path_outside_roots");
    expect(await codeOf(resolveInsideRoots("../x", roots))).toBe("path_outside_roots");
  });

  // 10
  it("missing file inside a root gives file_not_found; NUL or empty input is refused", async () => {
    const roots = rootsOf(root);
    expect(await codeOf(resolveInsideRoots(path.join(root, "missing.txt"), roots))).toBe("file_not_found");
    const realpath = vi.spyOn(fsp, "realpath");
    expect(await codeOf(resolveInsideRoots(`${root}/a\0.txt`, roots))).toBe("file_not_found");
    expect(await codeOf(resolveInsideRoots("", roots))).toBe("file_not_found");
    expect(realpath).not.toHaveBeenCalled();
  });
});

describe.skipIf(isWindows)("11: swap race between check and open", () => {
  it("file replaced by an outside symlink after the open → refused, handle closed", async () => {
    const file = write(path.join(root, "a.txt"), "inside");
    const secret = write(path.join(outside, "secret.txt"));
    const roots = rootsOf(root);
    const normalised = normaliseInside(file, roots);
    const realPath = await resolveInsideRoots(file, roots);
    const handle = await openNoFollow(realPath);
    fs.rmSync(file);
    fs.symlinkSync(secret, file);
    expect(await codeOf(verifyOpened(handle, normalised, realPath))).toBe("path_outside_roots");
    await expect(handle.stat()).rejects.toThrow();
  });

  it("file replaced by another regular file after the open (dev/ino differ) → refused, handle closed", async () => {
    const file = write(path.join(root, "a.txt"), "inside");
    const other = write(path.join(root, "b.txt"), "other");
    const roots = rootsOf(root);
    const realPath = await resolveInsideRoots(file, roots);
    const handle = await openNoFollow(realPath);
    const close = vi.spyOn(handle, "close");
    fs.renameSync(other, file);
    expect(await codeOf(verifyOpened(handle, file, realPath))).toBe("path_outside_roots");
    expect(close).toHaveBeenCalled();
  });

  it("file replaced by an outside symlink before the open → O_NOFOLLOW refuses", async () => {
    const file = write(path.join(root, "a.txt"), "inside");
    const secret = write(path.join(outside, "secret.txt"));
    const realPath = await resolveInsideRoots(file, rootsOf(root));
    fs.rmSync(file);
    fs.symlinkSync(secret, file);
    const open = vi.spyOn(fsp, "open");
    expect(await codeOf(openNoFollow(realPath))).toBe("path_outside_roots");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("unchanged file passes the identity check", async () => {
    const file = write(path.join(root, "a.txt"), "inside");
    const realPath = await resolveInsideRoots(file, rootsOf(root));
    const handle = await openNoFollow(realPath);
    try {
      const st = await verifyOpened(handle, file, realPath);
      expect(st.isFile()).toBe(true);
    } finally {
      await handle.close();
    }
  });
});

describe("openWorkspaceFile", () => {
  it("opens a file inside the roots and returns handle, realPath and stat", async () => {
    const file = write(path.join(root, "a.txt"), "hello");
    const { handle, realPath, stat } = await openWorkspaceFile(fakeServer([root]), file);
    try {
      expect(realPath).toBe(file);
      expect(stat.size).toBe(5);
      expect((await handle.readFile("utf8")).toString()).toBe("hello");
    } finally {
      await handle.close();
    }
  });

  it("refuses an outside path", async () => {
    const secret = write(path.join(outside, "secret.txt"));
    expect(await codeOf(openWorkspaceFile(fakeServer([root]), secret))).toBe("path_outside_roots");
  });

  it.skipIf(isWindows)("12: a FIFO inside the root returns without hanging", async (ctx) => {
    const fifo = path.join(root, "pipe");
    try {
      execFileSync("mkfifo", [fifo], { stdio: "ignore" });
    } catch {
      ctx.skip();
      return;
    }
    const { handle, stat } = await openWorkspaceFile(fakeServer([root]), fifo);
    try {
      expect(stat.isFIFO()).toBe(true);
    } finally {
      await handle.close();
    }
  }, 5000);
});
