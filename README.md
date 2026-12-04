# opami-protect-mcp

[![npm](https://img.shields.io/npm/v/opami-protect-mcp)](https://www.npmjs.com/package/opami-protect-mcp)

An MCP server for PII detection and redaction (pseudonymisation with placeholders) for Claude Code, Cursor, Codex and other MCP clients, using Opami Protect. Source: https://github.com/opamiai/opami-protect-mcp

Install: run `npx -y opami-protect-mcp` with `OPAMI_API_KEY` set to your key; the configs for each client are below. It adds four tools: `protect_text`, `protect_file`, `detect_pii` and `restore_text`. It runs locally over stdio and hides names, emails and other private data in text and local text files behind placeholders such as `[PERSON_1]`, which it can put back locally.

## Before you start

- Node.js 22 or newer.
- An API key from the console: https://console.opami.ai

## Add it to your client

### Claude Code

```sh
claude mcp add opami-protect -e OPAMI_API_KEY=YOUR_OPAMI_API_KEY -- npx -y opami-protect-mcp
```

Run it in the project folder; add `--scope user` (before `--`) to use it in every project.

### Cursor

Put this in `.cursor/mcp.json`:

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

Put the same block in `~/.cursor/mcp.json` to use it in every project, and never commit a file that holds your key.

### Codex

Put this in `~/.codex/config.toml`:

```toml
[mcp_servers.opami-protect]
command = "npx"
args = ["-y", "opami-protect-mcp"]
env = { OPAMI_API_KEY = "YOUR_OPAMI_API_KEY" }
```

After adding it, the client lists four tools: `protect_text`, `protect_file`, `detect_pii`, `restore_text`.

## Tools

- **`protect_text`**: inputs `text`, optional `exclude` (at most 50), `output` (`"placeholders"` by default, or `"replace"`) and `return_map`. Returns the text with placeholders such as `[PERSON_1]` and a `map_id`. `output: "replace"` puts fake data in instead. It works in 7 languages, costs twice as much and cannot be restored.
- **`protect_file`**: inputs `path` and optional `exclude`. Reads a UTF-8 text file of up to 1 MB inside the workspace folders the client shares. Paths outside them are refused, including through symlinks. PDF, DOCX and other binary files are refused. The file's content never enters the model's context. If the client shares no workspace folders, every path is refused, so use `protect_text`.
- **`detect_pii`**: inputs `text` and optional `exclude`. Returns each detection's `text`, `type`, `start`, `end` (UTF-16 indices) and `entity_id`, plus usage. The detections include the real values.
- **`restore_text`**: inputs `text` and `map_id`. Puts the real values back from the map the server kept. Runs locally, with no network call.

## Long texts and files

In placeholders mode, `protect_text` and `protect_file` split a text longer than 20,000 characters into overlapping parts, send one API request per part and return one placeholder text and one `map_id`. Shorter texts are sent in a single request.

- The overlap between parts is billed, about 1% of a long text. `usage` is the sum over the parts, `request_id` is the first part's, and `request_ids` lists every part's.
- Labels are linked across parts by exact spelling, so "Ana Silva" and "Dr. Silva" in different parts can stay two labels.
- With `return_map: true`, each entry's `entity_id` for a split text is the entry's own placeholder, not an API entity id. So above 20,000 characters one placeholder is one entity, and the API's grouping of two spellings under one entity id is not available.
- Each tool call uses one session, which is dropped when the call returns. Two calls (for example two files) never share labels, and each `map_id` restores only its own text. The merged map is kept in memory under that `map_id`, never written to disk and never sent.
- If a part fails, the call fails with that part's error and keeps no map. The error message then says that parts sent before the failure have already run and may have been billed, and that calling the tool again sends every part again; `may_have_run` is `true` for a timeout or connection failure on a later part.

## Claude Code skill

This repo ships a skill that tells Claude Code when to call the four tools. Install it for your user:

```bash
mkdir -p ~/.claude/skills/opami-protect
curl -fsSL https://raw.githubusercontent.com/opamiai/opami-protect-mcp/main/skills/opami-protect/SKILL.md \
  -o ~/.claude/skills/opami-protect/SKILL.md
```

For one project only, use `.claude/skills/opami-protect/` in that project instead.

## AGENTS.md snippet

Add this to your `AGENTS.md` (or `CLAUDE.md`) so agents use the tools well:

```markdown
- For a file path that may hold private data, call `protect_file` so the content stays out of your context; for text you already hold, call `protect_text`.
- Keep the `map_id` they return and pass it to `restore_text` to put the real values back. It runs locally, and maps are lost when the server restarts.
- `detect_pii` returns the real values, so call it only when they are needed.
- Use `exclude` for values to keep, and do not ask for `return_map` unless you need the map.
- `output: "replace"` gives fake data, costs twice as much and cannot be restored.
```

## Privacy

- Text (and file text) is sent to the Opami Protect API, which keeps nothing.
- Placeholders are pseudonymisation, not anonymisation: they can be reversed.
- The placeholder map (the real values) stays in the server's memory for the session and is never written to disk. It is returned to the agent only when `return_map` is true. A restart drops every map. The map is never sent to the API, including for long texts split into parts.
- The server logs no text, detections, placeholders or keys, and sends no telemetry.

## Errors

Failures come back as tool errors with the API error code, message, request id and, when there is one, the time to wait before retrying. When the parts of a long text cannot be joined safely, the code is `session_error`.

## Links and licence

- Docs: https://console.opami.ai/docs
- MIT, see [`LICENSE`](LICENSE).
