import fsp from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ToolError } from "./tool-result.js";

// Workspace guard. Every fs call goes through the default `fsp` import so tests can
// spy on it. Nothing here logs, and no message contains a real path, a root list or content.

/** A client root: the path from its `file://` URI and that path's real path. */
export interface WorkspaceRoot {
  given: string;
  real: string;
}

export type WorkspaceErrorCode =
  | "no_roots"
  | "roots_unavailable"
  | "path_outside_roots"
  | "ambiguous_relative_path"
  | "file_not_found"
  | "file_unreadable";

const MESSAGES: Record<WorkspaceErrorCode, string> = {
  no_roots:
    "protect_file only reads files inside the workspace folders your client shares with the server, and this client shared none. Open a folder or workspace in the client, or use protect_text with the text instead.",
  roots_unavailable:
    "The client did not return its workspace folders, so protect_file cannot check the path. Try again, or use protect_text.",
  path_outside_roots:
    "This path is outside the client's workspace folders (symlinks are followed before the check). protect_file only reads files inside them.",
  ambiguous_relative_path:
    "The client shares several workspace folders, so a relative path is ambiguous. Pass an absolute path.",
  file_not_found: "No file at this path inside the workspace folders.",
  file_unreadable: "This file cannot be opened (permission denied or a symlink loop).",
};

function refusal(code: WorkspaceErrorCode): ToolError {
  return new ToolError(code, MESSAGES[code]);
}

function errnoOf(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
    ? err.code
    : undefined;
}

/** True when `p` is `root` itself or below it. Uses path.relative, never a string prefix. */
export function isInside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function insideSomeReal(roots: readonly WorkspaceRoot[], p: string): boolean {
  return roots.some((r) => isInside(r.real, p));
}

/**
 * Reads the client's roots (`roots/list`) on every call, with no cache.
 * No roots capability or no usable root → `no_roots`; timeout, error or bad result → `roots_unavailable`.
 */
export async function getWorkspaceRoots(
  server: Server,
  opts: { timeoutMs?: number } = {},
): Promise<WorkspaceRoot[]> {
  if (!server.getClientCapabilities()?.roots) throw refusal("no_roots");
  let listed: Awaited<ReturnType<Server["listRoots"]>>;
  try {
    listed = await server.listRoots(undefined, { timeout: opts.timeoutMs ?? 5000 });
  } catch {
    throw refusal("roots_unavailable");
  }
  const roots: WorkspaceRoot[] = [];
  const seen = new Set<string>();
  for (const root of listed.roots) {
    let given: string;
    try {
      given = path.resolve(fileURLToPath(root.uri));
    } catch {
      continue; // not a file: URI, or a host this platform cannot read
    }
    let real: string;
    try {
      real = await fsp.realpath(given);
    } catch {
      continue; // the root does not exist (or cannot be resolved)
    }
    const key = `${given}\0${real}`;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push({ given, real });
  }
  if (roots.length === 0) throw refusal("no_roots");
  return roots;
}

/**
 * Steps 1 and 2: validate and normalise the input, then the lexical check against each root's
 * given and real path. Touches no filesystem.
 * @internal
 */
export function normaliseInside(input: string, roots: readonly WorkspaceRoot[]): string {
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    throw refusal("file_not_found");
  }
  let normalised: string;
  if (path.isAbsolute(input)) {
    normalised = path.resolve(input);
  } else {
    const first = roots[0];
    if (first === undefined) throw refusal("no_roots");
    if (new Set(roots.map((r) => r.real)).size > 1) throw refusal("ambiguous_relative_path");
    normalised = path.resolve(first.real, input);
  }
  if (!roots.some((r) => isInside(r.given, normalised) || isInside(r.real, normalised))) {
    throw refusal("path_outside_roots");
  }
  return normalised;
}

/** `lstat` succeeds: the entry exists (whether or not it resolves). */
async function entryExists(p: string): Promise<boolean> {
  try {
    await fsp.lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** Step 3's ancestor check after `realpath(normalised)` failed: picks the code without leaking existence outside the roots. */
async function realpathFailure(
  normalised: string,
  err: unknown,
  roots: readonly WorkspaceRoot[],
): Promise<ToolError> {
  // Exists but does not resolve (dangling or looping link, no permission past it): fail closed.
  if (await entryExists(normalised)) return refusal("path_outside_roots");
  let p = normalised;
  for (;;) {
    const parent = path.dirname(p);
    if (parent === p) return refusal("path_outside_roots"); // nothing resolved up to the fs root
    p = parent;
    let real: string;
    try {
      real = await fsp.realpath(p);
    } catch {
      if (await entryExists(p)) return refusal("path_outside_roots");
      continue;
    }
    if (!insideSomeReal(roots, real)) return refusal("path_outside_roots");
    break;
  }
  const code = errnoOf(err);
  return refusal(code === "ENOENT" || code === "ENOTDIR" ? "file_not_found" : "file_unreadable");
}

/** Step 3: real path of a lexically checked path, which must be inside some root's real path. @internal */
export async function realPathInside(normalised: string, roots: readonly WorkspaceRoot[]): Promise<string> {
  let realPath: string;
  try {
    realPath = await fsp.realpath(normalised);
  } catch (err) {
    throw await realpathFailure(normalised, err, roots);
  }
  if (!insideSomeReal(roots, realPath)) throw refusal("path_outside_roots");
  return realPath;
}

/** Resolves `input` to its real path inside the roots, or throws a ToolError. */
export async function resolveInsideRoots(input: string, roots: readonly WorkspaceRoot[]): Promise<string> {
  return realPathInside(normaliseInside(input, roots), roots);
}

/**
 * Step 5: open without following a final symlink and without blocking on a FIFO.
 * @internal
 */
export async function openNoFollow(realPath: string): Promise<FileHandle> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fsp.constants;
  try {
    return await fsp.open(realPath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    const code = errnoOf(err);
    if (code === "ELOOP" || code === "EMLINK") throw refusal("path_outside_roots");
    throw refusal(code === "ENOENT" || code === "ENOTDIR" ? "file_not_found" : "file_unreadable");
  }
}

/**
 * Step 6: the opened file must be the checked one (same dev/ino as `stat(realPath)`, and the input
 * still resolves to `realPath`). Closes the handle on any refusal.
 * @internal
 */
export async function verifyOpened(handle: FileHandle, normalised: string, realPath: string): Promise<Stats> {
  try {
    const opened = await handle.stat();
    const current = await fsp.stat(realPath);
    if (opened.dev !== current.dev || opened.ino !== current.ino) throw refusal("path_outside_roots");
    if ((await fsp.realpath(normalised)) !== realPath) throw refusal("path_outside_roots");
    return opened;
  } catch {
    await handle.close().catch(() => undefined);
    throw refusal("path_outside_roots");
  }
}

/**
 * Reads the roots, checks `input` against them and opens it read-only. The caller owns `handle`
 * and must close it in `finally`; on any refusal the guard has closed it already.
 * Type, size, empty and UTF-8 checks are the caller's.
 */
export async function openWorkspaceFile(
  server: Server,
  input: string,
): Promise<{ handle: FileHandle; realPath: string; stat: Stats }> {
  const roots = await getWorkspaceRoots(server);
  const normalised = normaliseInside(input, roots);
  const realPath = await realPathInside(normalised, roots);
  const handle = await openNoFollow(realPath);
  const stat = await verifyOpened(handle, normalised, realPath);
  return { handle, realPath, stat };
}
