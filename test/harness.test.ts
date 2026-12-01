import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { connect } from "./helpers/connect.js";
import { mockApi } from "./helpers/mock-api.js";
import { takeBlockedFetches } from "./setup.js";

const GUARD_MESSAGE = "Network is disabled in tests: use mockApi() from test/helpers/mock-api.ts";
const URL_DETECT = "https://api-protect.opami.ai/v1/detect";

describe("test harness guards", () => {
  it("starts every test with OPAMI_API_KEY unset", () => {
    expect(process.env.OPAMI_API_KEY).toBeUndefined();
  });

  it("rejects a direct fetch with the guard message and records the URL", async () => {
    await expect(fetch(URL_DETECT)).rejects.toThrow(GUARD_MESSAGE);
    expect(takeBlockedFetches()).toEqual([{ url: URL_DETECT }]);
  });

  it("returns to the guard, not the real fetch, after mockApi().restore()", async () => {
    const mock = mockApi([{ body: {} }]);
    mock.restore();
    await expect(fetch(URL_DETECT)).rejects.toThrow(GUARD_MESSAGE);
    expect(takeBlockedFetches()).toEqual([{ url: URL_DETECT }]);
  });

  it("connect() calls tools/list exactly once", async () => {
    const spy = vi.spyOn(Client.prototype, "listTools");
    try {
      const { close } = await connect();
      expect(spy).toHaveBeenCalledTimes(1);
      await close();
    } finally {
      spy.mockRestore();
    }
  });

  it("an error result passes client output validation without an McpError", async () => {
    const { client, close } = await connect();
    const result = await client.callTool({ name: "restore_text", arguments: { text: "x", map_id: "map_unknown" } });
    expect(result.isError).toBe(true);
    await close();
  });
});
