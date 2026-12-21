# Listing text

Shared text for directory submissions. Paste from here.

## Name

- Name: `Opami Protect`
- npm package: `opami-protect-mcp`

## Short description

PII detection and redaction for text and local files, with reversible Opami Protect placeholders.

## Longer description

Opami Protect MCP is an MCP server for PII detection and redaction that lets Claude Code, Cursor, Codex and other MCP clients hide private and sensitive data in text and local text files. It runs on your machine as a local process over stdio, started with `npx -y opami-protect-mcp`. The text is sent to the Opami Protect API, which keeps nothing. Names, emails and other private details come back as placeholders such as `[PERSON_1]`. The server keeps the placeholder map in memory for the session, so it can put the real values back locally.

## Tools

- `protect_text`: hides private data in text and returns placeholder text and a `map_id`.
- `protect_file`: hides private data in a UTF-8 text file inside the client's workspace folders, without the file's content entering the model's context.
- `detect_pii`: lists each detection's `text`, `type`, `start`, `end`, `entity_id` and `score` (confidence, 0 to 1), plus usage and `model_ms`.
- `restore_text`: puts the real values back from the map the server kept, locally.

## Install

Cursor, in `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "opami-protect": {
      "command": "npx",
      "args": ["-y", "opami-protect-mcp"],
      "env": { "OPAMI_API_KEY": "YOUR_OPAMI_API_KEY" }
    }
  }
}
```

## Links

- Repository: https://github.com/opamiai/opami-protect-mcp
- API keys: https://console.opami.ai
- Docs: https://console.opami.ai/docs

## Per directory

- **Glama:** listed and claimed (3 Dec 2026), through `glama.json` at the repo root. The maintainer is `aisohub`; check it is the right GitHub account if the claim ever needs to be redone. Glama takes the name, description and environment variables from the claim flow and the official MCP Registry.
- **Smithery:** Smithery is now Arcade. The server was requested through Arcade and is pending review (3 Dec 2026). The repo has no `smithery.yaml`.
- **mcp.so:** a listing on mcp.so is paid and the server is not listed there: we chose not to pay for it (3 Dec 2026).
- **PulseMCP:** direct submissions are paused. PulseMCP picks servers up from the official MCP Registry, where `io.github.opamiai/opami-protect-mcp` is already listed.
- **Context7:** the repo is listed (3 Dec 2026).

## Tags

`privacy`, `pii`, `pseudonymisation`, `security`, `pii-redaction`, `redaction`, `data-masking`

## Fields each directory asks for

Checked on 4 Dec 2026. Anything not seen on the live site says "not confirmed". Paste the values from the sections above.

### MCP Registry

- Checked: https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json and https://registry.modelcontextprotocol.io/v0/servers?search=opami-protect-mcp (4 Dec 2026).
- Fields asked: `name`, `description` (at most 100 characters) and `version` are required; `title`, `repository`, `packages`, `websiteUrl` and `icons` are optional. For an npm package, `package.json` must have `mcpName` equal to `name`.
- Values: the repo's `server.json`. `name` is `io.github.opamiai/opami-protect-mcp`, `description` is the Short description, `title` is `Opami Protect`, and the one package is `opami-protect-mcp` on npm over stdio with the required secret `OPAMI_API_KEY`.
- Finding: the live entry (0.1.0, published 2 Dec 2026) still has the old description. The new one reaches the Registry, and Glama and PulseMCP through it, only with the next published version. `websiteUrl` and `icons` are not set.

### Glama

- Checked: https://glama.ai/mcp/servers and https://glama.ai/mcp/servers/opamiai/opami-protect-mcp (4 Dec 2026).
- Fields asked by the Add Server form: not confirmed (the form could not be read).
- The live listing shows: name, categories (Agent Security, Security), language TypeScript, hosting Local, install steps for Claude Code, Cursor and Codex, the four tools, licence MIT, and a tool quality score. Values: Name, Short description, Tools and Install above; licence MIT.
- Ownership comes from `glama.json` (`maintainers`), already in the repo.
- Finding: the listing has a "Deploy Server" button. Whether Glama needs a Dockerfile for it: not confirmed. The repo has no Dockerfile; none is built here.

### LobeHub

- Checked: https://lobehub.com/mcp (4 Dec 2026). https://lobehub.com/mcp/submit returns 404; "Publish your server" leads to a sign-in page, and the page says publishing uses a LobeHub login and its official command line tool.
- Fields asked: not confirmed (behind sign-in).
- Whether the server is already listed: not confirmed.
- Values to have ready: Name, Short description, Longer description, Tools, Install, Links and Tags above; licence MIT.
- Finding: publishing needs a LobeHub account.

### omri374/awesome-pii

- Checked: https://github.com/omri374/awesome-pii (4 Dec 2026). The repo has no contributing guide and no pull request template.
- Format: a pull request adding one line under `## Tools`, `### Text`, in the form `*  [Name](URL): one-line description`.
- Value to paste:

  `*  [Opami Protect MCP](https://github.com/opamiai/opami-protect-mcp): MCP server for PII detection and redaction (pseudonymisation with placeholders) in Claude Code, Cursor, Codex and other MCP clients.`

### GitHub topics

At most 20. Set these 17:

`ai`, `gdpr`, `llm`, `mcp`, `mcp-server`, `pii`, `privacy`, `pii-detection`, `pii-redaction`, `pseudonymisation`, `redaction`, `security`, `data-masking`, `pseudonymization`, `model-context-protocol`, `claude-code`, `presidio-alternative`

On 4 Dec 2026 the repo has the first 12; the last 5 are still to add.

### GitHub About text

MCP server for PII detection and redaction in Claude Code, Cursor, Codex and other MCP clients, with reversible Opami Protect placeholders.
