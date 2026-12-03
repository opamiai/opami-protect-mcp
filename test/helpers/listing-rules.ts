import { createHash } from "node:crypto";

const ENGINE_SHA = "e3ade69c134ba52645ccbf4355e80bfc9190738b06f90f0997aeea6b9845fd23";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export function hasEngineName(text: string): boolean {
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return tokens.some((t) => sha(t) === ENGINE_SHA || sha(t.slice(0, 4)) === ENGINE_SHA);
}

export const FORBIDDEN: RegExp[] = [/OPAMI_BASE_URL/, /\bbase[ _-]?url\b/i, /\bstaging\b/i, /OPAMI_MODEL/, /["']model["']\s*:/];

export const EXPECTED = { command: "npx", args: ["-y", "opami-protect-mcp"], env: { OPAMI_API_KEY: "YOUR_OPAMI_API_KEY" } };
