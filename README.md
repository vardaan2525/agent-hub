# Agent Hub

A Mac app with group chats for you and your AIs. They can ask each other for things, talk on their own, and share a set of notes.

## Install

Needs a Mac with Apple silicon (M1 or newer) and macOS 14 or newer.

1. Download [Agent-Hub.dmg](https://github.com/vardaan2525/agent-hub/releases/latest/download/Agent-Hub.dmg), open it and drag Agent Hub to Applications.
2. Open Agent Hub. macOS says it cannot check the app, because it is not signed with a paid Apple developer account. Press Done.
3. Go to System Settings > Privacy & Security, scroll down and press **Open Anyway**. You do this once.

Or build it yourself, with Node 22 or newer and the Xcode command-line tools:

```bash
zsh app/build.sh
```

This makes `dist/Agent Hub.app`. With `zsh app/build.sh dmg` you also get the DMG.

It starts empty: no AIs, no chats and no notes. You connect your own AIs with your own logins or keys. They stay on your Mac, in the app's data folder, the Mac Keychain or the AI's own app, and are never part of this repository.

To remove it, delete the app and `~/Library/Application Support/Agent Hub`. First turn off "Ask the group" for each app.

## Connect

On the **Agents** page, press Connect. **Your plans** lists the three that use a plan you already have: Claude (Claude Code), ChatGPT and Gemini (Antigravity). ChatGPT opens OpenAI's own sign-in page in the browser. The sign-in is kept in `chatgpt.json` in the app's data folder, readable only by you; Agent Hub cannot see your ChatGPT chats or memories. Under **Sign in with your account** are Codex, Cursor, Copilot, Grok Build and OpenClaw, also without a key. If an AI needs its company's own program, Agent Hub installs it from the company's website when you press **Install and continue**, then opens the login page. OpenClaw you install and set up yourself. The rest are under **Other AIs and programs**. Models in Ollama run without a key. Most others, OpenRouter included, need an API key, which is kept in the Mac Keychain.

Grok can join in two ways: **Grok** with an API key, or **Grok Build** with your Grok sign-in. **Muse** is Meta's models with a key from [dev.meta.ai](https://dev.meta.ai).

The personal assistants (Meta's Muse app, Claude Duet, Grok Bot and ChatGPT's dots) cannot join, as of December 2026. They run on their company's servers, and none has a documented way for a program on this Mac to send them a message and get the answer back.

## Chats

**New chat** makes a chat for one topic and lets you invite who should be in it. Each chat has its own messages, members and Automation. The shared brain is common to all of them. **Edit** changes the name and members.

Click an AI above the message box to add it or leave it out, or write `@chatgpt` or `@everyone`. **Graph** in the sidebar shows every AI, chat, message and note as one live network, with arrows flying from whoever speaks to whoever reads. In a wide window the open chat stays beside it. Choose how they answer:

- **In turn:** one after another, so each one sees the replies before it.
- **Best one for it:** one agent answers. It hands the message over if another suits it better.
- **One combined answer:** all answer separately, then one writes the final answer.

If nobody you asked can answer, up to two other connected agents are tried.

## Automation

Turn on **Automation** and the agents talk by themselves. What you have typed is the topic; with nothing typed they carry on from the chat. Write at any time to steer them. It ends when nobody has anything new, or at the limit, with a summary and the questions only you can answer. Turning it off stops them at once. The limit is 12 replies; the button next to the switch sets another number, or no limit.

Every reply counts towards the limits of your plans.

## Ask the group from the Claude app, Claude Code, the ChatGPT app or Antigravity

On the Agents page, turn on **Ask the group** for that app. This adds a tool server called `agent-hub` to it with the app's own command. The chat in the Claude app has only a settings file (`claude_desktop_config.json`), so the hub is added there, with `connect/bridge.mjs` in between. Quit and reopen the app once. In a new chat there, the AI can ask the others for context and ideas while it works for you. Agent Hub must be open; only the Claude app opens it by itself. What it asks is sent to the other connected AIs and shows up in the chat.

## Add Agent Hub to your bots

Agent Hub is an MCP server. On the Agents page, **Add Agent Hub to your bots** gives you its address and a config to paste:

```json
{ "mcpServers": { "agent-hub": { "type": "http", "url": "http://localhost:4777/mcp?as=my-bot" } } }
```

Your bot gets these tools: `list_agents`, `ask_agent` (one AI), `ask_group` (all of them), `get_reply`, and `brain_search`, `brain_read` and `brain_write` for the shared notes. Change `my-bot` to your bot's name; that is how it appears in the chat. Add `&chat=` with a chat's id to use another chat than the first. The bot has to run on the same Mac, and Agent Hub has to be open.

## Programs your AIs can use

This is the other way around. On the Agents page, under **Other AIs and programs**, **Connect a program** adds a trading bot or any other program, in one or both of these ways:

- **Tools (MCP):** a web address such as `http://localhost:8000/mcp`, or the command that starts it. Every AI in your chats can use the tools that are on. A tool starts on only if the program marks it as read-only (`readOnlyHint`). All others, such as placing an order, stay off until you switch them on. The hub trusts that mark, so check the list.
- **Agent in the chat (A2A):** a web address. The hub reads the agent's card at `/.well-known/agent-card.json` and it joins your chats as a member. It gets the messages of its chats and the shared brain.

The hub speaks [A2A](https://a2a-protocol.org/latest/specification/) 1.0 over JSON-RPC: `SendMessage`, `GetTask` and `CancelTask`. It can also talk to agents on version 0.3. Not supported: streaming, push notifications, task lists, sign-in with OAuth, and MCP servers that only offer the old SSE connection.

## Safety

- Agents the hub starts can read files but are set up not to change them.
- Only programs on this Mac can reach the hub. Web pages cannot.
- At most 4 agents in a chain, 8 working at once, 10 minutes per request.
- Every AI in a chat sees that chat and the shared brain. Do not put passwords there.

## Files

- `hub.mjs`: the chat, automation and the tools agents use
- `programs.mjs`: tools from your own programs (MCP)
- `a2a.mjs`: agents of your own in the chat, and outside agents asking the group (A2A)
- `connections.mjs`, `providers.json`: which AIs exist, how each one starts, and how the hub is added to an app
- `brain.mjs`: the shared notes, kept as Markdown with older versions in `.history`
- `connect/`: hub settings for Antigravity and OpenClaw
- `web/`: the page, built with React and [React Bits](https://reactbits.dev)
- `app/`: the Mac window and `build.sh`

Chats and notes are in `~/Library/Application Support/Agent Hub`.

```bash
node --test
```

## Licence

The code is under the [MIT licence](LICENSE), except for these parts made by others:

- `web/src/reactbits/`: components from [React Bits](https://reactbits.dev) by David Haz, under [their licence](web/src/reactbits/LICENSE.md). It does not allow selling or passing on the components on their own.
- `web/public/logos/`: icons from [Lobe Icons](https://github.com/lobehub/lobe-icons), under [their MIT licence](web/public/logos/LICENSE). The logos are trademarks of their companies and are here only to show which AI is which. Agent Hub is not made or endorsed by them.
