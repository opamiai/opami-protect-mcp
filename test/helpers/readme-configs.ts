export interface ClientConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface ReadmeConfigs {
  claude: ClientConfig;
  cursor: ClientConfig;
  codex: ClientConfig;
}

const SERVER_NAME = "opami-protect";

const CODEX_TOML = [
  "[mcp_servers.opami-protect]",
  'command = "npx"',
  'args = ["-y", "opami-protect-mcp"]',
  'env = { OPAMI_API_KEY = "YOUR_OPAMI_API_KEY" }',
].join("\n");

function blocks(readme: string, lang: string): string[] {
  const out: string[] = [];
  const re = /^```([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
  for (const m of readme.matchAll(re)) {
    if (m[1] === lang) out.push(m[2] ?? "");
  }
  return out;
}

function single(readme: string, lang: string, client: string): string {
  const found = blocks(readme, lang);
  if (found.length === 0) throw new Error(`README ${client} config: no \`\`\`${lang} block found`);
  if (found.length > 1) throw new Error(`README ${client} config: ${found.length} \`\`\`${lang} blocks found, expected exactly one`);
  return found[0]!;
}

function parseClaude(readme: string): ClientConfig {
  const body = single(readme, "sh", "claude");
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  if (lines.length !== 1) throw new Error(`README claude config: the sh block must hold exactly one line, found ${lines.length}`);
  const tokens = lines[0]!.split(/\s+/);
  if (tokens[0] !== "claude" || tokens[1] !== "mcp" || tokens[2] !== "add" || tokens[3] !== SERVER_NAME) {
    throw new Error(`README claude config: line must start with "claude mcp add ${SERVER_NAME}", got: ${lines[0]}`);
  }
  const sep = tokens.indexOf("--");
  if (sep < 0) throw new Error(`README claude config: no "--" separator in: ${lines[0]}`);
  const env: Record<string, string> = {};
  const opts = tokens.slice(4, sep);
  for (let i = 0; i < opts.length; i += 2) {
    const flag = opts[i];
    const pair = opts[i + 1];
    const eq = pair?.indexOf("=") ?? -1;
    if (flag !== "-e" || pair === undefined || eq < 1) {
      throw new Error(`README claude config: expected "-e KEY=VALUE" before "--", got: ${opts.slice(i).join(" ")}`);
    }
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const [command, ...args] = tokens.slice(sep + 1);
  if (!command) throw new Error(`README claude config: no command after "--"`);
  return { command, args, env };
}

function parseCursor(readme: string): ClientConfig {
  const body = single(readme, "json", "cursor");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    throw new Error(`README cursor config: the json block is not valid JSON: ${(e as Error).message}`, { cause: e });
  }
  const server = (parsed as { mcpServers?: Record<string, unknown> } | null)?.mcpServers?.[SERVER_NAME] as
    | Partial<ClientConfig>
    | undefined;
  if (!server || typeof server.command !== "string" || !Array.isArray(server.args)) {
    throw new Error(`README cursor config: mcpServers["${SERVER_NAME}"] with command and args is missing`);
  }
  return { command: server.command, args: server.args as string[], env: (server.env ?? {}) as Record<string, string> };
}

function parseCodex(readme: string): ClientConfig {
  const body = single(readme, "toml", "codex");
  if (body.trim() !== CODEX_TOML) {
    throw new Error(`README codex config: the toml block does not equal the expected 4 lines:\n${CODEX_TOML}\ngot:\n${body.trim()}`);
  }
  return { command: "npx", args: ["-y", "opami-protect-mcp"], env: { OPAMI_API_KEY: "YOUR_OPAMI_API_KEY" } };
}

export function readReadmeConfigs(readme: string): ReadmeConfigs {
  return { claude: parseClaude(readme), cursor: parseCursor(readme), codex: parseCodex(readme) };
}
