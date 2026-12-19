import { OpamiProtect } from "opami-protect";
import { assertApiKey } from "./api-key.js";

/** One spelling bound to a placeholder. The first entry of a placeholder is the value to restore. */
export interface LabelEntry {
  readonly placeholder: string;
  readonly text: string;
  readonly type?: string;
}

/** The API's label table (the `labels` object of POST /v1/detect). It holds real values: memory only. */
export interface LabelTable {
  readonly language?: string;
  readonly entries: readonly LabelEntry[];
}

/** What one labelled call sends and what came back. The SDK has no `labels` option yet. */
export interface LabelChannel {
  /** The table sent with the next request. */
  send: LabelTable;
  /** The table of the last answer; undefined when the answer had none. */
  received: LabelTable | undefined;
}

function parseTable(value: unknown): LabelTable | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { language, entries } = value as { language?: unknown; entries?: unknown };
  if (entries !== undefined && !Array.isArray(entries)) return undefined;
  if (language !== undefined && typeof language !== "string") return undefined;
  const out: LabelEntry[] = [];
  for (const e of (entries as unknown[] | undefined) ?? []) {
    if (typeof e !== "object" || e === null) return undefined;
    const { placeholder, text, type } = e as { placeholder?: unknown; text?: unknown; type?: unknown };
    if (typeof placeholder !== "string" || typeof text !== "string") return undefined;
    if (type !== undefined && typeof type !== "string") return undefined;
    out.push({ placeholder, text, ...(type !== undefined && { type }) });
  }
  return { ...(language !== undefined && { language }), entries: out };
}

/**
 * Builds an SDK client that adds the channel's `labels` to each detect request and reads `labels` from the answer.
 * This is the only place the server touches the request: the SDK does not carry `labels` yet, so its own `fetch`
 * option is used. The API refuses `labels` together with an Idempotency-Key, so that header is dropped here, and
 * retries are off (a retry without the key could be billed twice). The URL, key and errors stay the SDK's.
 */
export function createLabelClient(channel: LabelChannel, apiKey?: string): OpamiProtect {
  const labelFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const send = globalThis.fetch.bind(globalThis);
    if (typeof init.body !== "string") return send(url, init); // the SDK always sends a JSON string
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      // A fixed message: a parse error would quote part of the body.
      throw new TypeError("labels transport: the request body is not JSON");
    }
    body["labels"] = channel.send;
    const headers = new Headers(init.headers);
    headers.delete("idempotency-key");
    const res = await send(url, { ...init, headers, body: JSON.stringify(body) });
    if (res.ok) {
      const data: unknown = await res
        .clone()
        .json()
        .catch(() => undefined);
      channel.received = parseTable((data as { labels?: unknown } | undefined)?.labels);
    }
    return res;
  };
  return new OpamiProtect({ fetch: labelFetch, maxRetries: 0, ...(apiKey !== undefined && { apiKey }) });
}

/** The default for the server: checks OPAMI_API_KEY like the main client, then builds the labelled client. */
export function defaultLabelClient(channel: LabelChannel): OpamiProtect {
  assertApiKey();
  return createLabelClient(channel);
}
