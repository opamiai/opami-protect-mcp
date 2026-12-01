import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import fsp from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FILE_BYTES, readTextFile } from "../src/file-text.js";
import { ToolError } from "../src/tool-result.js";

const MARKER = "R30-SECRET-MARKER";
const MSG = {
  not_a_file:
    "This path is a directory or another non-regular file. protect_file reads one UTF-8 text file; pass the path of a file.",
  file_too_large:
    "This file is larger than 1 MB, the most protect_file can send. Split it into smaller files and protect each one.",
  file_empty: "This file is empty, so there is nothing to protect.",
  file_not_text:
    "This file is not UTF-8 text. protect_file reads UTF-8 text files only; binary files such as PDF and DOCX are not supported. Convert it to a UTF-8 text file first.",
} as const;

let dir: string;
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "file-text-"));
});
afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

async function run<T>(
  content: Buffer | string,
  fn: (h: FileHandle, st: Stats) => Promise<T>,
): Promise<T> {
  const p = path.join(dir, "f.txt");
  await fsp.writeFile(p, content);
  const h = await fsp.open(p, "r");
  try {
    return await fn(h, await h.stat({ bigint: false }));
  } finally {
    await h.close();
  }
}

const read = (content: Buffer | string) => run(content, (h, st) => readTextFile(h, st));

async function refusal(p: Promise<unknown>, code: keyof typeof MSG): Promise<void> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ToolError);
  const te = err as ToolError;
  expect(te.code).toBe(code);
  expect(te.message).toBe(MSG[code]);
  expect(te.message).not.toContain(MARKER);
}

describe("readTextFile", () => {
  it("1. returns UTF-8 text exactly", async () => {
    const t = `${MARKER} é 漢字 😀`;
    expect(await read(t)).toBe(t);
  });

  it("2. strips a leading BOM", async () => {
    const t = `${MARKER} é`;
    expect(await read(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(t)]))).toBe(t);
  });

  it("3. accepts exactly MAX_FILE_BYTES", async () => {
    const out = await read(Buffer.alloc(MAX_FILE_BYTES, "a"));
    expect(out.length).toBe(MAX_FILE_BYTES);
  });

  it("4. refuses MAX_FILE_BYTES + 1 with no read", async () => {
    await run(Buffer.alloc(MAX_FILE_BYTES + 1, "a"), async (h, st) => {
      const spy = vi.spyOn(h, "read");
      await refusal(readTextFile(h, st), "file_too_large");
      expect(spy).not.toHaveBeenCalled();
    });
  });

  it("5. refuses a file that grew after stat (bounded read)", async () => {
    await run(Buffer.alloc(MAX_FILE_BYTES + 1, "a"), async (h, st) => {
      const stale = Object.assign(Object.create(Object.getPrototypeOf(st)), st, { size: 10 }) as typeof st;
      const spy = vi.spyOn(h, "read");
      await refusal(readTextFile(h, stale), "file_too_large");
      expect(spy).toHaveBeenCalled();
    });
  });

  it("6. empty files", async () => {
    await run("", async (h, st) => {
      const spy = vi.spyOn(h, "read");
      await refusal(readTextFile(h, st), "file_empty");
      expect(spy).not.toHaveBeenCalled();
    });
    await refusal(read(Buffer.from([0xef, 0xbb, 0xbf])), "file_empty");
    await run("", async (h, st) => {
      const stale = Object.assign(Object.create(Object.getPrototypeOf(st)), st, { size: 5 }) as typeof st;
      await refusal(readTextFile(h, stale), "file_empty");
    });
  });

  it("7. returns whitespace-only text unchanged", async () => {
    expect(await read("  \n\t")).toBe("  \n\t");
  });

  it("8. directory gives not_a_file", async () => {
    const h = await fsp.open(dir, "r");
    try {
      await refusal(readTextFile(h, await h.stat({ bigint: false })), "not_a_file");
    } finally {
      await h.close();
    }
  });

  it.skipIf(process.platform === "win32")("8. FIFO gives not_a_file without hanging", async (ctx) => {
    const p = path.join(dir, "fifo");
    try {
      execFileSync("mkfifo", [p]);
    } catch {
      ctx.skip();
      return;
    }
    const h = await fsp.open(p, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      await refusal(readTextFile(h, await h.stat({ bigint: false })), "not_a_file");
    } finally {
      await h.close();
    }
  });

  it("9. invalid UTF-8", async () => {
    const m = Buffer.from(MARKER);
    for (const bad of [[0xff], [0xe6, 0xbc], [0xc0, 0xaf]]) {
      await refusal(read(Buffer.concat([m, Buffer.from(bad), m])), "file_not_text");
    }
  });

  it("10. PDF-like files", async () => {
    const bin = Buffer.concat([
      Buffer.from("%PDF-1.7\n%"),
      Buffer.from([0xe2, 0xe3, 0xcf, 0xd3]),
      Buffer.from(`\n${MARKER}`),
    ]);
    await refusal(read(bin), "file_not_text");
    await refusal(read(`%PDF-1.4\n${MARKER}`), "file_not_text");
  });

  it("11. DOCX-like file", async () => {
    const header = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
    const body = zlib.deflateRawSync(`<w:t>${MARKER}</w:t>`);
    await refusal(read(Buffer.concat([header, body])), "file_not_text");
  });

  it("12. UTF-16LE with and without BOM", async () => {
    const u16 = Buffer.from(MARKER, "utf16le");
    await refusal(read(u16), "file_not_text");
    await refusal(read(Buffer.concat([Buffer.from([0xff, 0xfe]), u16])), "file_not_text");
  });

  it("13. refusals hold no marker or byte values", async () => {
    for (const code of Object.keys(MSG) as (keyof typeof MSG)[]) {
      expect(MSG[code]).not.toContain(MARKER);
      expect(MSG[code]).not.toMatch(/0x|\\x|\d{3,}/);
    }
  });
});
