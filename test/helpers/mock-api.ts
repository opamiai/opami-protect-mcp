import { vi } from "vitest";

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface JsonMockResponse {
  status?: number;
  headers?: Record<string, string>;
  body: unknown;
}

/** A network-level failure instead of a JSON answer. */
export interface NetworkMockResponse {
  network: "dropped" | "refused" | "body_read" | "hang";
}

export type MockResponse = JsonMockResponse | NetworkMockResponse;

/**
 * Stubs global fetch, records each request and answers with the given JSON fixtures in order (the last repeats).
 * restore() returns to the no-network guard from test/setup.ts, not the real fetch.
 */
export function mockApi(responses: MockResponse[]): { requests: RecordedRequest[]; restore: () => void } {
  const requests: RecordedRequest[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      const raw = typeof init?.body === "string" ? init.body : undefined;
      requests.push({
        url: String(input instanceof Request ? input.url : input),
        method: init?.method ?? "GET",
        headers,
        body: raw === undefined ? undefined : JSON.parse(raw),
      });
      const r = responses[Math.min(i++, responses.length - 1)];
      if (!r) throw new Error("mockApi: no response configured");
      if ("network" in r) {
        if (r.network === "hang") {
          // Never answers: rejects only when the request signal aborts (the SDK's per-attempt timeout).
          const signal = init?.signal;
          return new Promise<Response>((_resolve, reject) => {
            if (!signal) return;
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        if (r.network === "dropped") throw new TypeError("fetch failed");
        if (r.network === "refused") {
          throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
        }
        const stream = new ReadableStream({
          start(controller) {
            controller.error(new TypeError("terminated"));
          },
        });
        return new Response(stream, { status: 200 });
      }
      return new Response(JSON.stringify(r.body), {
        status: r.status ?? 200,
        headers: { "content-type": "application/json", ...r.headers },
      });
    }),
  );
  return { requests, restore: () => vi.unstubAllGlobals() };
}
