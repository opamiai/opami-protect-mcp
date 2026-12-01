import { OpamiProtect } from "opami-protect";
import { assertApiKey } from "./api-key.js";

/**
 * Returns a getter that checks OPAMI_API_KEY, then builds `new OpamiProtect()` on first use
 * and memoises it. A failed check is not memoised. The SDK reads the key itself.
 */
export function lazyClient(env: NodeJS.ProcessEnv = process.env): () => OpamiProtect {
  let client: OpamiProtect | undefined;
  return () => {
    if (client) return client;
    assertApiKey(env);
    client = new OpamiProtect();
    return client;
  };
}
