import { ToolError } from "./tool-result.js";

export type KeyProblem = "missing" | "empty" | "invalid";

/** Returns what is wrong with OPAMI_API_KEY, or null when the SDK can use it. Never returns or logs the value. */
export function keyProblem(env: NodeJS.ProcessEnv = process.env): KeyProblem | null {
  const value = env.OPAMI_API_KEY;
  if (value === undefined) return "missing";
  if (value.trim() === "") return "empty";
  if (!/^[\x21-\x7E]+$/.test(value)) return "invalid";
  return null;
}

const SETUP =
  'Create an API key at https://console.opami.ai, add it as OPAMI_API_KEY in the "env" section of this server\'s entry in your MCP client config, then restart the server. restore_text works without a key.';

/** Throws ToolError for a KeyProblem; returns nothing otherwise. */
export function assertApiKey(env: NodeJS.ProcessEnv = process.env): void {
  switch (keyProblem(env)) {
    case "missing":
      throw new ToolError("missing_api_key", `OPAMI_API_KEY is not set. ${SETUP}`);
    case "empty":
      throw new ToolError("missing_api_key", `OPAMI_API_KEY is empty. ${SETUP}`);
    case "invalid":
      throw new ToolError(
        "invalid_api_key",
        "OPAMI_API_KEY contains a space, line break or other character that is not allowed in an API key. Copy the key again from https://console.opami.ai, set it as OPAMI_API_KEY in this server's MCP client config, then restart the server.",
      );
    default:
  }
}
