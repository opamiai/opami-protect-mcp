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

- **Glama:** claim the server through `glama.json` at the repo root (maintainer `aisohub`; check it is the right GitHub account before claiming). Glama takes the name, description and environment variables from the claim flow and the official MCP Registry.
- **Smithery:** the repo has no `smithery.yaml`. Smithery's docs were not reachable when this was prepared, and other projects report that Smithery no longer reads `smithery.yaml` for local stdio servers. Check the current Smithery publishing docs and submit through its web form or CLI with the text above.
- **mcp.so:** submit at https://mcp.so/submit. The repository URL is required. The paid option is not needed.
- **PulseMCP:** direct submissions are paused. PulseMCP picks servers up from the official MCP Registry, where `io.github.opamiai/opami-protect-mcp` is already listed.
- **Context7:** submit the repository URL. The README covers install, configuration and the four tools.

## Tags

`privacy`, `pii`, `pseudonymisation`, `security`
