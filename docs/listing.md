# Listing text

Shared text for directory submissions. Paste from here.

## Name

- Name: `Opami Protect`
- npm package: `opami-protect-mcp`

## Short description

Hide private and sensitive data in text and local text files with Opami Protect pseudonymisation.

## Longer description

Opami Protect MCP lets Claude Code, Cursor, Codex and other MCP clients hide private and sensitive data in text and local text files. It runs on your machine as a local process over stdio, started with `npx -y opami-protect-mcp`. The text is sent to the Opami Protect API, which keeps nothing. Names, emails and other private details come back as placeholders such as `[PERSON_1]`. The server keeps the placeholder map in memory for the session, so it can put the real values back locally.

## Tools

- `protect_text`: hides private data in text and returns placeholder text and a `map_id`.
- `protect_file`: hides private data in a UTF-8 text file inside the client's workspace folders, without the file's content entering the model's context.
- `detect_pii`: lists each detection's `text`, `type`, `start`, `end` and `entity_id`, plus usage.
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

`privacy`, `pii`, `pseudonymisation`, `security`
