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
- **`detect_pii`**: inputs `text` and optional `exclude`. Returns each detection's `text`, `type`, `start`, `end` (UTF-16 indices), `entity_id` and `score` (the model's confidence, 0 to 1, not calibrated; 1 for checksum-validated values and rule matches), plus usage and `model_ms` (the model's own run time in milliseconds). The detections include the real values.
- **`restore_text`**: inputs `text` and `map_id`. Puts the real values back from the map the server kept. Runs locally, with no network call.

## Long texts and files

In placeholders mode, `protect_text` and `protect_file` split a text longer than 20,000 characters into overlapping parts, send one API request per part and return one placeholder text and one `map_id`. Shorter texts are sent in a single request.

- The overlap between parts is billed, about 1% of a long text. `usage` is the sum over the parts, `request_id` is the first part's, and `request_ids` lists every part's.
- Labels are linked across parts by exact spelling, so "Ana Silva" and "Dr. Silva" in different parts can stay two labels.
- With `return_map: true`, each entry's `entity_id` for a split text is the entry's own placeholder, not an API entity id. So above 20,000 characters one placeholder is one entity, and the API's grouping of two spellings under one entity id is not available.
- Each tool call uses one session, which is dropped when the call returns. Two calls (for example two files) never share labels, and each `map_id` restores only its own text. The merged map is kept in memory under that `map_id`, never written to disk and never sent.
- If a part fails, the call fails with that part's error and keeps no map. The error message then says that parts sent before the failure have already run and may have been billed, and that calling the tool again sends every part again; `may_have_run` is `true` for a timeout or connection failure on a later part.

## Same label across calls

Without help, placeholder numbers restart in every call: `[PERSON_1]` in one call is not `[PERSON_1]` in the next. Give `protect_text` and `protect_file` the same `conversation` (a short id you choose, such as a chat or task id: 1 to 64 characters from letters, digits and `. _ : @ -`) and the same person keeps the same label in every call. Pass the same `conversation` to `restore_text` instead of a `map_id` to put the real values back.

- The server keeps one label table per conversation in memory, sends it to the API with each text and keeps the table that comes back. The API stores nothing. Billing does not change: only the characters of the text are billed.
- At most 200 conversations are kept, the least recently used first out. A conversation is dropped after 2 hours without use, and a restart drops all of them. Tables are never written to disk or logged.
- It works with `output: "placeholders"` only. A table holds up to 5,000 entries; a full table is refused with `conversation_full`, and the fix is a new id.
- A long text or file is split at line breaks and the table goes through the parts in order, so no overlap is billed and no session is used. `map_id` still comes back and still restores that call alone.
- The store lives in the server process and is keyed only by the conversation id, so any caller of that same process that knows the id can restore the real values with `restore_text`. With the stdio transport there is one client per process, so this is your own data. If you run the server for several clients over a shared transport, do not share one process between people. Use ids that are hard to guess.
- Calls on one conversation run one after another. Without `conversation`, nothing changes.
- `restore_text` takes either `map_id` or `conversation`. Per placeholder it puts back the first entry of the table, and placeholders that are not in the table stay as written.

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
- A conversation's label table holds real values too: it stays in the server's memory (see above), goes only to the API with your text, and is never in a tool result, log or error message. Errors name the conversation id only.
- The server logs no text, detections, placeholders or keys, and sends no telemetry.

## Errors

Failures come back as tool errors with the API error code, message, request id and, when there is one, the time to wait before retrying. When the parts of a long text cannot be joined safely, the code is `session_error`.

## Links and licence

- Docs: https://console.opami.ai/docs
- MIT, see [`LICENSE`](LICENSE).

<a href="https://serverdex.io/server/io-github-opamiai-opami-protect-mcp?utm_source=badge"><img src="https://serverdex.io/brand/badge.svg" alt="Opami Protect — listed on Serverdex" width="123" height="40" loading="lazy"></a>
