import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FILE_BYTES } from "../src/file-text.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";

// Tool-level tests: every refusal is a tool error before any API call.

const MARKER = "R30-SECRET-MARKER";
const CONTROL_TEXT = `Olá ${MARKER}: ação, 漢字, café ✓ 🚀\n`;
const body = {
  request_id: "req_l1",
  model: "protect-v1",
  detections: [],
  usage: { characters: 30, cost_eur: "0.00003000" },
  placeholder_text: "Olá [X]\n",
  placeholders: [],
};

/** A ZIP local file header (as in a DOCX) followed by deflated XML holding the marker. */
function docxLike(): Buffer {
  const data = zlib.deflateRawSync(`<w:t>${MARKER}</w:t>`);
  const name = Buffer.from("word/document.xml");
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
  header.writeUInt16LE(0x14, 4); // version
  header.writeUInt16LE(0, 6); // flags
  header.writeUInt16LE(8, 8); // deflate
  header.writeUInt32LE(data.length, 18);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name, data]);
}

const FIXTURES: Record<string, Buffer | string> = {
  "big.txt": Buffer.alloc(MAX_FILE_BYTES + 1, MARKER),
  "invalid.txt": Buffer.concat([Buffer.from(`${MARKER} `), Buffer.from([0xff]), Buffer.from(` ${MARKER}`)]),
  "doc.pdf": Buffer.concat([
    Buffer.from("%PDF-1.7\n%"),
    Buffer.from([0xe2, 0xe3, 0xcf, 0xd3]),
    Buffer.from(`\n(${MARKER}) Tj\n`),
  ]),
  "ascii.pdf": `%PDF-1.4\n(${MARKER}) Tj\n`,
  "doc.docx": docxLike(),
  "empty.txt": "",
  "control.txt": "﻿" + CONTROL_TEXT,
};

const REFUSALS: [file: string, code: string][] = [
  ["big.txt", "file_too_large"],
  ["invalid.txt", "file_not_text"],
  ["doc.pdf", "file_not_text"],
  ["ascii.pdf", "file_not_text"],
  ["doc.docx", "file_not_text"],
  ["empty.txt", "file_empty"],
  ["sub", "not_a_file"],
];

let api: ReturnType<typeof mockApi>;
let dir: string;
let closers: (() => Promise<void>)[];

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pfl-"));
  for (const [name, content] of Object.entries(FIXTURES)) await fsp.writeFile(path.join(dir, name), content);
  await fsp.mkdir(path.join(dir, "sub"));
  await fsp.writeFile(path.join(dir, "sub", "inside.txt"), MARKER);
  api = mockApi([{ body }]);
  closers = [];
});
afterEach(async () => {
  for (const c of closers) await c();
  api.restore();
  vi.restoreAllMocks();
  await fsp.rm(dir, { recursive: true, force: true });
});

async function setup() {
  const c = await connect({}, { roots: [dir] });
  closers.push(c.close);
  return (file: string) => c.client.callTool({ name: "protect_file", arguments: { path: path.join(dir, file) } });
}

type Result = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>>>;

function expectRefused(res: Result, code: string) {
  expect(res.isError).toBe(true);
  expect(JSON.parse((res.content as { text: string }[])[0]!.text).code).toBe(code);
  expect(res.structuredContent).toBeUndefined();
  expect(JSON.stringify(res)).not.toContain(MARKER);
}

/** Wraps fsp.open so each returned handle's close() is counted. */
function spyClose() {
  let n = 0;
  const orig = fsp.open.bind(fsp);
  vi.spyOn(fsp, "open").mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
    const h = await orig(...args);
    const close = h.close.bind(h);
    h.close = async () => {
      n++;
      return close();
    };
    return h;
  }) as typeof fsp.open);
  return { count: () => n };
}

describe("protect_file limits", () => {
  it.each(REFUSALS)("%s is refused with %s, no fetch, handle closed once", async (file, code) => {
    const closes = spyClose();
    const call = await setup();
    expectRefused(await call(file), code);
    expect(api.requests).toHaveLength(0);
    expect(closes.count()).toBe(1);
  });

  it("control on the same server: a UTF-8 file with a BOM makes exactly 1 fetch, text without the BOM", async () => {
    const closes = spyClose();
    const call = await setup();
    for (const [file, code] of REFUSALS) expectRefused(await call(file), code);
    expect(api.requests).toHaveLength(0);
    expect(closes.count()).toBe(REFUSALS.length);

    const res = await call("control.txt");
    expect(res.isError).toBeFalsy();
    expect(api.requests).toHaveLength(1);
    const sent = (api.requests[0]!.body as { text: string }).text;
    expect(sent).toBe(CONTROL_TEXT);
    expect(sent.startsWith("﻿")).toBe(false);
    expect(closes.count()).toBe(REFUSALS.length + 1);
  });
});
