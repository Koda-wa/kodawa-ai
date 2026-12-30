# Kodawa AI

A desktop assistant for Windows that talks to every chat model on an Amazon Bedrock account and to the local Kodava model, with its own browser, desktop control, memory and a local voice mode.

## Features

- **Models**: every Bedrock chat model the account can use, from the saved region plus Mumbai (ap-south-1) and US East (us-east-1),
  with GPT-6.3 Astra, Claude Opus 5.6 and Claude Fable 5.2 pinned first, plus Kodava running on `http://127.0.0.1:8080/v1` at no cost.
  The model menu shows each model's logo, inputs (text, images, video, audio), thinking, effort support, region and list price,
  with search, filters and starred models. Claude Fable and Claude Opus 5.6 need Bedrock's `aws_review` data retention, which Settings can switch on; they then run in a Bedrock project of their own.
- **Every model gets the tools**: natively where Bedrock supports tool use, otherwise through tool calls written in text
  (also used for the local Kodava model). Prompt caching keeps repeated context cheap on Claude, and cache tokens count in the cost.
- **Agent tools**: multi-step tool use on the PC.
  - PowerShell commands (`shell_run`), including administrator commands through the Windows UAC prompt.
  - Files anywhere on the PC: list, read, search, write and exact-text edits.
  - Own browser in a side panel (separate session, no shared logins): open, read, click, type, scroll, screenshot.
  - Windows desktop control and the user's Zen browser through local MCP servers.
  - Ultracode: big jobs split across helper agents that run in parallel.
  - Skills: playbooks from `~/.claude/skills`, `~/.kodawa/skills`, Antigravity (`~/.gemini`) and the app, loaded when a task matches,
    found with `skill_search`, or used with `/name`.
  - Long-term memory added to every chat, imported from LibreChat, the Claude profile in `~/.claude/CLAUDE.md` and Antigravity's profile
    plugin. Forgotten memories stay forgotten. Project chats also get the folder's `CLAUDE.md`, `AGENTS.md` and `GEMINI.md`.
- **Connectors**: a directory of 39 apps with remote MCP servers (Composio for Gmail, Google Drive, YouTube, Instagram, Discord and
  1,000+ more; Notion, Linear, GitHub, Vercel, Supabase, Stripe, Canva, Figma, Zapier and others). Browser sign-in uses OAuth with
  dynamic client registration and PKCE through a local callback page; keys and sign-ins are encrypted with Windows DPAPI.
  Custom connectors take any MCP server, online (URL, optional header key) or on the PC (command and environment), and servers set up
  in Claude Code or Claude Desktop can be imported. Read-only tools never ask; the AI confirms before it sends, posts, pays or deletes.
- **Side panel**: tabs next to the chat, opened from the + button in the top bar or with a shortcut.
  - Changes (Ctrl+Shift+D): every file the AI wrote or edited in the chat, with a diff and Revert.
  - Browser (Ctrl+Shift+P): the AI's own browser.
  - Files (Ctrl+Shift+F): a file tree of the project folder with previews.
  - Terminal (Ctrl+\`): PowerShell in the project folder; `cd` carries over, and the AI can read it with `terminal_read`.
  - Side chat (Ctrl+;): a second conversation that sees the chat but does not change it.
  - Background tasks: Ultracode helper agents with live progress, tokens and a Stop button for each.
  - Plan: the checklist the AI keeps with `plan_update` for work with several steps.
- **Live meter**: while an answer runs, the time, tokens written and their speed, tokens read and the cost so far.
- **Long runs**: very long tool output is cut, old steps are shortened before a run outgrows the model's context window, and
  pictures are scaled down before they are sent.
- **Message actions**: copy, fork into a new chat from any message, pin to a strip at the top, ask about it in a side chat.
- **Settings**: General (defaults, app size with Ctrl+Plus and Ctrl+Minus, text size, chat width, start with Windows, shortcuts), Models and AWS, Connectors, Permissions,
  Memory (search, edit, export), Projects, Skills, Voice, Usage (estimated spend by day and model) and Data (import, Markdown export,
  clearing the AI browser).
- **Permission modes**: Ask first, Auto edits (file changes run freely) or Full access (nothing asks). Shift+Tab switches.
- **Effort**: Low, Medium, High, Extra high or Max for Claude and GPT-6 models.
- **Projects**: chats grouped by project, each with an optional linked folder.
- **Voice**: Silero VAD, Whisper turbo and Piper / Kokoro voices, all on the PC. Hindi or English replies, wake word "Kodawa", Ctrl+Space to toggle.

## Requirements

- Windows 11, Node.js 24.
- Voice models in `%USERPROFILE%\.kodawa\voice-models` (or set `KODAWA_VOICE_DIR`).
- Optional MCP servers: Windows-MCP on `127.0.0.1:8932` and the Zen bridge on `127.0.0.1:8931`.

## Development

```powershell
npm install
npm run dev        # start with hot reload
npm run check      # typecheck, lint, unit tests
npm run e2e        # build and run the Playwright end-to-end tests (uses a few Bedrock tokens)
npm run dist       # installer in release\
```

AWS keys are stored encrypted with Windows DPAPI. On first start the app imports them from `%USERPROFILE%\LibreChat\.env` when that file exists; otherwise enter them in Settings.

## License

MIT, see [LICENSE](LICENSE).

## Credits

Provider logos come from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT); see `src/renderer/src/assets/logos/LICENSE.md`.
Connector logos come from [Simple Icons](https://simpleicons.org) (CC0 1.0); see `src/renderer/src/assets/connectors/LICENSE.md`.
The logos are trademarks of their owners.
