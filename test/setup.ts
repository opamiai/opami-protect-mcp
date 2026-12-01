import { afterEach, beforeEach, vi } from "vitest";

const blockedFetches: { url: string }[] = [];

function guardFetch(input: string | URL | Request): Promise<Response> {
  blockedFetches.push({ url: String(input instanceof Request ? input.url : input) });
  return Promise.reject(new Error("Network is disabled in tests: use mockApi() from test/helpers/mock-api.ts"));
}

// Plain assignment (not vi.stubGlobal), so vi.unstubAllGlobals() restores this guard, never the real fetch.
globalThis.fetch = guardFetch as typeof fetch;

/** Returns the fetches the guard received and empties the list. */
export function takeBlockedFetches(): { url: string }[] {
  return blockedFetches.splice(0, blockedFetches.length);
}

beforeEach(() => {
  vi.stubEnv("OPAMI_API_KEY", undefined);
  vi.stubEnv("OPAMI_BASE_URL", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (blockedFetches.length > 0) {
    const urls = takeBlockedFetches().map((b) => b.url);
    throw new Error("fetch was called without mockApi: " + urls.join(", "));
  }
});
