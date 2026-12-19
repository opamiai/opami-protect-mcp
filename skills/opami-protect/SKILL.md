---
name: opami-protect
description: Use when text or files may hold names, emails, phone numbers or other private data, or when the user asks to hide, mask, pseudonymise or restore private data. Calls the Opami Protect MCP tools.
---

# Opami Protect

Use the `opami-protect` MCP server to hide private data before you read, quote or send it on, and to put the real details back afterwards. The server must be installed first (`npx -y opami-protect-mcp`, with `OPAMI_API_KEY` set). If its tools are missing, tell the user to install it.

## Which tool

- **`protect_file`**: use it for a file path. The server reads the file and the content never enters your context. Prefer it over reading the file yourself. It takes UTF-8 text files of at most 1 MB inside the workspace folders; PDF and DOCX are refused.
- **`protect_text`**: use it for text you already hold. It returns the text with placeholders such as `[PERSON_1]` and a `map_id`.
- **`detect_pii`**: lists what was found. Its result shows the real values, so use it only when the user needs to see them.
- **`restore_text`**: pass it your text and the `map_id` to put the real details back. It runs locally, with no network call.

## Rules

- To keep the same person under the same label across calls, pass the same `conversation` (a short id you choose) to `protect_text` or `protect_file`, and to `restore_text` instead of a `map_id`. The label table stays in the server for 2 hours without use.
- Keep the `map_id` from every `protect_text` or `protect_file` call. Maps live only for the server session (at most 500, oldest dropped first) and are lost on restart.
- Work with the placeholder text, and call `restore_text` only when the real values are needed in the final result.
- `output: "replace"` returns fake data instead of placeholders. It costs twice as much and cannot be restored, so use it only when asked.
- Use `exclude` to list values that must stay as they are.
- Do not ask for `return_map` unless you need it: it puts the real values in your context.
