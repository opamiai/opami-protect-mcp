import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import { APIConnectionError, APIError, APITimeoutError, OpamiProtectError } from "opami-protect";

export function ok<S extends z.ZodObject>(_schema: S, structured: z.input<S>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

/** A refusal by the server itself (no API call): rendered by runTool with its code and message, no request_id. */
export class ToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

/**
 * Builds an MCP tool error: `isError: true` and one JSON text block of `{ message, ...extra }`.
 * Error results must never set `structuredContent`: the MCP client checks it against the tool's
 * `outputSchema` even when `isError` is set, so API error fields there would fail that check.
 */
export function fail(message: string, extra: Record<string, unknown> = {}): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ message, ...extra }, null, 2) }],
  };
}

export const TIMEOUT_TOOL_MESSAGE =
  "The request to the Opami Protect API timed out. It may have reached the API and run, and it may have been billed. Calling this tool again sends a new request, which may be billed too.";
export const CONNECTION_FAILED_TOOL_MESSAGE =
  "The connection to the Opami Protect API failed before an answer came back. The request may have reached the API and run, and it may have been billed. Calling this tool again sends a new request, which may be billed too.";
export const CONNECTION_NOT_OPENED_TOOL_MESSAGE =
  "Could not connect to the Opami Protect API. The request never reached the API, so it did not run and was not billed. Calling this tool again sends a new request.";

/** Appended to the message of an API error, timeout or dropped connection when the input was split into parts. */
export const SPLIT_BILLING_SENTENCE =
  "This input was split into several API requests. Parts sent before this failure have already run and may have been billed; calling the tool again sends every part again.";
/** Replaces CONNECTION_NOT_OPENED_TOOL_MESSAGE when the input was split: earlier parts may have run. */
export const SPLIT_CONNECTION_NOT_OPENED_TOOL_MESSAGE =
  "Could not connect to the Opami Protect API. This input was split into several API requests: the one that failed never reached the API, but parts sent before it have already run and may have been billed. Calling this tool again sends every part again.";

const splitErrors = new WeakSet<object>();

/**
 * Marks an error thrown on the split (session) path, so runTool tells the agent that earlier parts already ran.
 * Returns the same error. Non-objects are returned unmarked.
 */
export function markSplit(err: unknown): unknown {
  if (typeof err === "object" && err !== null) splitErrors.add(err);
  return err;
}

function isSplit(err: unknown): boolean {
  return typeof err === "object" && err !== null && splitErrors.has(err);
}

function withSentence(message: string, sentence: string): string {
  return message.trimEnd() + " " + sentence;
}

/** The wait sentence for a `Retry-After` of `seconds` whole seconds. */
export function retryAfterSentence(seconds: number): string {
  if (seconds === 0) return "You can try again now.";
  if (seconds === 1) return "Wait 1 second before trying again.";
  return `Wait ${seconds} seconds before trying again.`;
}

/** Adds the wait sentence to a message. */
export function withRetryAfter(message: string, seconds: number): string {
  return message.trimEnd() + " " + retryAfterSentence(seconds);
}

/**
 * The SDK Session's own fixed error messages (no text, no value in any of them). They become tool errors with
 * code `session_error` and the message as written. Any other RangeError stays an internal error. The server never
 * passes a request key to the SDK, so the session's key-length RangeError cannot happen and is not listed.
 */
export const SESSION_ERROR_MESSAGES: ReadonlySet<string> = new Set([
  "session: no safe border between parts",
  "session: the API placeholder text does not match its detections",
  "session: the API usage cost is not a decimal",
  "session: maxChars must be an integer from 1000 to 1000000",
]);

/**
 * Runs a tool body and turns thrown errors into MCP tool errors. Never logs.
 *
 * Timeouts and connection failures get server-owned codes and messages that say whether the
 * call may have run and been billed. The SDK message and cause are never used: the message mentions an
 * Idempotency-Key an MCP agent cannot set, and the cause can carry platform details.
 * APIError: when the SDK parsed a Retry-After (`retryAfter !== null`), `retry_after` is added and
 * the message gets the wait sentence. The server never reads status or headers and never retries or sleeps.
 * APITimeoutError is a subclass of APIConnectionError, so it is checked first.
 * Errors marked by markSplit (the input went down the split path) get a fixed sentence saying earlier parts
 * already ran and may have been billed, with no counts, text or values; a connection that never opened gets
 * SPLIT_CONNECTION_NOT_OPENED_TOOL_MESSAGE and may_have_run true. Single-call errors are unchanged.
 */
export async function runTool(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ToolError) return fail(err.message, { code: err.code });
    const split = isSplit(err);
    if (err instanceof APIError) {
      const retry = err.retryAfter;
      const base = split ? withSentence(err.message, SPLIT_BILLING_SENTENCE) : err.message;
      return fail(retry !== null ? withRetryAfter(base, retry) : base, {
        code: err.code,
        request_id: err.requestId,
        ...(retry !== null ? { retry_after: retry } : {}),
      });
    }
    if (err instanceof APITimeoutError) {
      const message = split ? withSentence(TIMEOUT_TOOL_MESSAGE, SPLIT_BILLING_SENTENCE) : TIMEOUT_TOOL_MESSAGE;
      return fail(message, { code: "api_timeout", may_have_run: true });
    }
    if (err instanceof APIConnectionError) {
      if (split) {
        // may_have_run answers for the whole tool call: parts sent before this one may already have been billed.
        return err.mayHaveRun === false
          ? fail(SPLIT_CONNECTION_NOT_OPENED_TOOL_MESSAGE, { code: "api_connection_failed", may_have_run: true })
          : fail(withSentence(CONNECTION_FAILED_TOOL_MESSAGE, SPLIT_BILLING_SENTENCE), {
              code: "api_connection_failed",
              may_have_run: true,
            });
      }
      return err.mayHaveRun === false
        ? fail(CONNECTION_NOT_OPENED_TOOL_MESSAGE, { code: "api_connection_failed", may_have_run: false })
        : fail(CONNECTION_FAILED_TOOL_MESSAGE, { code: "api_connection_failed", may_have_run: true });
    }
    if ((err instanceof OpamiProtectError || err instanceof RangeError) && SESSION_ERROR_MESSAGES.has(err.message)) {
      return fail(err.message, { code: "session_error" });
    }
    if (err instanceof OpamiProtectError) return fail(err.message);
    return fail("Internal error in opami-protect-mcp");
  }
}
