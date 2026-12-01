import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { ToolError } from "./tool-result.js";

/** The API's request limit (MAX_BODY_BYTES): 1 MB. */
export const MAX_FILE_BYTES = 1024 * 1024;

const MESSAGES = {
  not_a_file:
    "This path is a directory or another non-regular file. protect_file reads one UTF-8 text file; pass the path of a file.",
  file_too_large:
    "This file is larger than 1 MB, the most protect_file can send. Split it into smaller files and protect each one.",
  file_empty: "This file is empty, so there is nothing to protect.",
  file_not_text:
    "This file is not UTF-8 text. protect_file reads UTF-8 text files only; binary files such as PDF and DOCX are not supported. Convert it to a UTF-8 text file first.",
  // Same text as the workspace guard.
  file_unreadable: "This file cannot be opened (permission denied or a symlink loop).",
} as const;

function refuse(code: keyof typeof MESSAGES): ToolError {
  return new ToolError(code, MESSAGES[code]);
}

/**
 * Turns the guard's { handle, stat } into the file's UTF-8 text, or throws a ToolError.
 * Reads only through the handle, at most MAX_FILE_BYTES + 1 bytes. Never closes the handle.
 */
export async function readTextFile(handle: FileHandle, stat: Stats): Promise<string> {
  if (!stat.isFile()) throw refuse("not_a_file");
  if (stat.size > MAX_FILE_BYTES) throw refuse("file_too_large");
  if (stat.size === 0) throw refuse("file_empty");

  const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
  let offset = 0;
  try {
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
  } catch {
    throw refuse("file_unreadable");
  }
  if (offset > MAX_FILE_BYTES) throw refuse("file_too_large");
  if (offset === 0) throw refuse("file_empty");

  const bytes = buf.subarray(0, offset);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw refuse("file_not_text");
  }
  if (text.includes("\u0000") || bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    throw refuse("file_not_text");
  }
  if (text === "") throw refuse("file_empty");
  return text;
}
