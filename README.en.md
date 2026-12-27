<div align="center">

<img src="docs/assets/dsh-packycode-mascot.png" width="220" height="220" alt="DSH PackyCode API mascot">

# DSH PackyCode API

[简体中文](README.md) · **English**

**Pick models, rotate keys, and read balances in DSH with a PackyCode API key.**

The `PackyCode` model group ships with the plugin. No YAML edits and no separate provider setup.

[![CI](https://github.com/BaronCyrus/dsh-packycode-api/actions/workflows/ci.yml/badge.svg)](https://github.com/BaronCyrus/dsh-packycode-api/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-packycode-api?logo=npm&label=npm)](https://www.npmjs.com/package/dsh-packycode-api)
[![Total npm downloads](https://img.shields.io/npm/dt/dsh-packycode-api?logo=npm&label=total%20downloads)](https://www.npmjs.com/package/dsh-packycode-api)
[![MIT](https://img.shields.io/badge/license-MIT-111111.svg)](LICENSE)
[![Star](https://img.shields.io/github/stars/BaronCyrus/dsh-packycode-api?style=flat&logo=github&label=Star)](https://github.com/BaronCyrus/dsh-packycode-api/stargazers)

[Features](#features) · [Install](#install) · [Daily use](#daily-use) · [Models and groups](#models-and-groups) · [Update and uninstall](#update-and-uninstall) · [Support](#support-the-author)

</div>

## Features

| Capability | What it does |
| --- | --- |
| **Built-in model route** | Adds a `PackyCode` group to the model picker. No provider configuration and no `cordis.patch.yml` edits |
| **Choose visible models** | All models are selected by default in Settings. Unchecking a model immediately hides it from the picker; existing sessions can keep using it |
| **Keys used in order** | An exhausted or rejected key is disabled and the next usable key takes over; the failed step is retried on that key |
| **Keys chosen by group** | Each key lists its PackyCode groups and the models they reach; when the active key's groups cannot reach the selected model (no `cc` group for Claude, say), that turn runs on a stored key whose groups can |
| **Visible balance** | Settings lists each key's remaining, used, limit, reset period, and a usage bar. The composer shows the balance of the key selected for the model by default, and can be hidden in Settings |
| **Claude route by group** | The `cc` group only serves the official client, so Claude sessions on `cc` keys are carried out by this device's Claude Code itself, with its own system prompt and tools, while DSH shows every tool call and handles permissions, plan review and questions; `cc-sale`, `cc-expensive`, `claude-officially` and other groups use the plugin's HTTP route with DSH's own agent |
| **Web search through PackyCode** | Optional: DSH's `web_search` searches through PackyCode, with a DeepSeek or GPT backend, for every request or for PackyCode models only |
| **Image generation and editing** | Separate image keys, GPT Image 2 / 2.6 Flare / 2.6 Sunburst, model and quality settings, reference edits and original PNG storage; generation and editing verified against the gateway |
| **Auto review on your model** | With DSH's built-in “Auto authorization review” switched on, the permission menu's Auto review can review each tool call with jev-1.14.0 or DeepSeek Flash; the rules and outcomes stay the official ones |
| **Credentials stay on the machine** | Keys live in the DSH credential file. The browser receives labels, state, and balances only |

<img width="774" height="455" alt="截屏2026-10-15 10 34 28" src="https://github.com/user-attachments/assets/c5eaa535-dd1e-4e2f-be9f-c181404d4dd6" />
<img width="575" height="522" alt="截屏2026-10-15 10 34 49" src="https://github.com/user-attachments/assets/3cf4d090-a4f9-49fe-9ab3-3aab21d6e909" />
<img width="257" height="309" alt="截屏2026-10-15 10 37 21" src="https://github.com/user-attachments/assets/621cd800-17a2-42f6-8dfe-c1b4be09af61" />

## Install

You need **DeepSeek Harness** and a **PackyCode (PackyAPI) API key**. For DSH setup, see the [official instructions](https://github.com/deepseek-ai/deepseek-harness#run). No API key yet? You can register with PackyCode and apply for one through [this invite link](https://www.packyapi.ai/register?aff=Im3l).

### 1. Install the plugin

Open the desktop application's **Plugins** page, click **Add plugin**, and enter the package name **with a version** as the **package name or address**:

```text
dsh-packycode-api@1.9.0
```

Choose the **official** install source, then click **Install**. The example uses `1.9.0`. Check the latest public version on the [npm package page](https://www.npmjs.com/package/dsh-packycode-api).

> **Always include the version.** With a bare `dsh-packycode-api`, the install prompt shows the newest version on npm, but DSH's bundled pnpm by default installs only versions published at least 24 hours ago, so you can end up several releases behind with no sign of it in the prompt. With an exact version, pnpm installs that version and adds it to the profile's `minimumReleaseAgeExclude` itself. Afterwards, check **Current version** under **Settings → PackyCode → Plugin version**.

A **first install requires no DSH restart**: open **Settings → PackyCode** and add a key immediately. This holds from 1.1.7 on; earlier versions need one restart after a first install, see the FAQ. When updating an already loaded older version, follow the restart guidance in the **Plugin version** card.

### 2. Add a key

Open **Settings → PackyCode**. Paste the API key under **Add a key**. A label is optional and only distinguishes keys. Click **Add**. Until a key has been added, **Accounts and keys** shows the same registration invite link, which opens in the system browser; it disappears once a key is stored.

> Do not paste a key into a public issue, chat, or screenshot. The plugin does not read `PACKY_CODE_API_KEY` from the environment, and it does not silently switch to another provider when a request fails.

### 3. Select a model

Choose a model from the `PackyCode` group. The key’s groups determine its route. Claude on `cc` uses the official Claude Code CLI. Carbon, Hydrogen and Neon in the `gemini` group use the official Antigravity CLI.

<details>
<summary>Verify the install / other profiles / a local checkout</summary>

The **Plugins** page shows the installed state and version, and is also where you enable, disable, or uninstall.

**For non-desktop profiles only:** `dsh plugin --profile <name> add dsh-packycode-api@1.9.0`. Do not use it for `desktop` — the CLI refuses it (`profile "desktop" is managed exclusively by the Electron application`).

For a local checkout, keep the `link:` prefix: `dsh plugin --profile <name> add link:/path/to/dsh-packycode-api`. **Do not pass a bare path or `file:`** — that install copies the whole checkout, `node_modules` included, into the profile, where it then shadows the packages the DSH installation itself provides and the plugin looks uninstalled; see the FAQ. If you already installed that way, uninstall first and reinstall as above.

A profile without a browser can still use the model route. It just has no settings panel and no composer balance.

</details>

## Daily use

**Choose visible models.** Under **Settings → PackyCode → Visible models**, check the models you want in the picker. All are selected by default, with Select all / Select none controls. The selection is saved in the current profile and applies immediately; unchecking a model does not interrupt an existing session. New catalog models are selected by default.

**Session titles in DSH 0.4.0 RC.** DSH can select a separate auxiliary model for titles. The title rules below apply to requests routed to PackyCode. To follow the current PackyCode chat, set the DSH session title task to use the primary model.

### GPT and the official Codex CLI

The selected key determines how GPT chats run. A key in `codex` or `codex-sale` uses the local official `codex app-server` and its native tools. Other GPT groups that allow third-party clients, such as `azure-officially`, use the DSH agent over HTTP Responses. Check the [model directory](https://www.packyapi.ai/pricing) for availability and pricing. If group discovery fails, refresh under Settings → PackyCode.

**Why can a listed model still be denied?** The picker lists models the plugin supports. A check mark under a key indicates coverage in its groups or model list. [Codex groups restrict third-party access](https://docs.packyapi.ai/docs/token/), so the gateway can reject a request before or after tools run. Before a long task, hover over or focus the composer balance to check the expected key and route. A warning appears beside the balance if all enabled keys are known to lack coverage.

After a client-policy refusal, inspect the tool results and workspace. If the message says you can continue on the same thread, send a new instruction such as “Check the completed steps and do only the remaining work.” The thread retains the tool results until it closes after five idle minutes or a change of key, Codex group, workspace or permissions. If refusals persist, share the time, model, group and request ID from Diagnostics with PackyCode support. To use DSH tools, verify the model and price, select an `azure-officially`-only key and check for “GPT via HTTP”.

- Open **Settings → PackyCode → Codex CLI** for the local version, executable path, latest release and process counts. Install uses the official global npm package. When a newer release is available, Update uses npm, Homebrew or the official self-updater according to the detected installation, then verifies the active binary. After a manual install, choose **Check again**. [Official installation guide](https://developers.openai.com/codex/cli/)
- Expand **Custom Codex CLI path** to select the absolute path to `codex`, `codex.exe`, the npm `codex.cmd` launcher or the official npm package entry point on the DSH host. Omit arguments. **Verify and save** checks `--version` and `app-server --help`. A missing pinned path stops the request. Choose **Use automatic detection** to clear it. Changes apply from the next turn.
- On Windows, the plugin starts the native `codex.exe` for your architecture directly in the background. Saved npm `codex.cmd` and `codex.js` paths still select the same installation. If the Windows executable is missing, choose **Update Codex CLI** to restore it through npm. Closing a session shuts down its process.
- The plugin uses private temporary configuration and leaves personal Codex settings and sign-in alone. The key list and composer balance tooltip show the GPT route. A conversation reuses its thread until the key, workspace or permissions change. After five idle minutes the process closes. The next turn reconstructs context from DSH history. Titles and compaction use separate temporary workspaces.
- The initiating session handles permission prompts and questions. Plan mode uses a read-only sandbox. Expand command cards for the working directory, exit code, elapsed time and output. File cards show applied additions, changes, deletions and moves. Files that remain can be opened. Long results show a truncation notice. DSH displays completed actions without running them again. Standalone web search keeps its existing backend.
- **Questions with options.** When Codex calls `request_user_input` in default or plan mode, DSH presents the question and accepts a selection or a custom answer. Choices written as ordinary chat text stay plain text.
- **Steer or queue.** Choose **Steer message** to add instructions to a running task. Once DSH admits the input, the plugin sends it to the active Codex turn with `turn/steer`. A running command may still finish. A matching user message recorded by Codex confirms delivery. If the turn closes before accepting the input, the input follows on the same thread. Unconfirmed submissions trigger a warning and are never resent automatically. **Queue message** keeps the message for the next turn. By default Enter queues and Ctrl+Enter (Cmd+Enter on macOS) steers. Changing the busy Enter preference swaps these actions.
- **Codex request retries.** Regular foreground chats use the CLI’s built-in HTTP and stream retries by default. The CLI can retry a model request in the same turn after an intermittent standard-client 403. The plugin checks the retry notice, input confirmations and tool state. It never resubmits the task or starts a new turn for a 403. Persistent denials, plan restrictions, unexplained 403s, unconfirmed input and unfinished operations stop recovery. Inspect the tool results before continuing.
- **Connection interruptions.** On a transient disconnect or HTTP 502, 503 or 504, the plugin allows a stream retry only before any tool use, with confirmed input and no partial answer. Under those conditions, if Codex reports a failed turn without a retry notice, the plugin may continue once on the same thread with empty input. Codex can retry HTTP requests internally before its first stream retry notice.
- **Idle timeout after a tool.** DSH waits up to 600 seconds by default for new output. The plugin groups Codex reasoning activity, command output and native retries into brief progress notices. If the last tool succeeded, no actions or approvals are pending and retries are enabled, the plugin gives DSH up to 30 seconds to reconnect once to the same turn with the same receipt. It does not resubmit the task. If the stream times out again or recovery is unsafe, check the workspace and tool results before sending a new message describing the remaining work. **Settings → PackyCode → Diagnostics** shows the idle timeout and recovery outcome.
- **Compaction during tool use.** When DSH replaces older messages with a summary, a matching receipt lets the ongoing Codex turn continue. Waiting for that receipt does not count toward the five-minute idle timeout. Chat diagnostics indicate whether the turn reused the native thread or opened a new one with conversation history, cross-model history or a summary.
- **Long runs and final replies.** Context checks use the latest model request and count cache hits once. The `codexUsage` diagnostic separates that input from cumulative thread input. If Codex finished normally and DSH rejected the final reply for context overflow, the same tool receipt can recover the text once after compaction without repeating the tools.
- **Failed turns after tool use.** A new turn with empty input can request the same command again, even in a read-only sandbox. The plugin stops automatic continuation. If the thread was retained, check tool results and the workspace, then send an explicit follow-up in the same chat, for example “Summarize the existing results without running any more tools.” A thread expires after five idle minutes. Changes to the key, group, workspace, permissions or CLI can prevent reuse.
- **Checking tool receipts.** `codex[].toolCount` counts receipts for one Codex prompt at the time of the event. One DSH turn may span several prompts. In `failedAttempts` and `turnEnds`, `toolResults` counts results recorded so far in the turn. The `codexReceipts` subset counts results with Codex activity cards. Streamed tool arguments alone never count as results.
- **Diagnosing interruptions.** Before restarting DSH or reloading the plugin, open **Settings → PackyCode → Diagnostics** and generate a report for the affected session. Include the time, model, CLI version, failure category, native code, available HTTP status and request ID, tool receipt count and whether the thread was retained. The report also distinguishes native retries and steering confirmations. Unrecognized errors are marked unknown. Never send keys, raw errors, tool output or project content.
- Client-policy refusals leave the key enabled and never trigger HTTP fallback. Inspect the workspace if a tool was started before the interruption. Follow the [PackyCode group policy](https://docs.packyapi.ai/docs/token/).

**GPT session titles.** Sol and Astra use `gpt-6.2-sol` at `low` effort and standard speed to generate or refresh a title. This also applies when Fast mode is on. The chat keeps the model and effort you selected.

**GPT Fast mode.** Whenever a PackyCode GPT model (`gpt-6.2-sol`, `gpt-6.3-astra`) is selected, open the model menu in the chat composer to toggle **Enable Fast mode** right below **Enable agent teamwork**. Off by default. When on, GPT chat requests send `service_tier: "priority"` (matching the official Codex CLI) for faster generation; PackyCode bills enabled channels at the `priority` service tier multiplier (higher than standard rates). Other models, session titles, and web search are unaffected, and changes apply from the next request.

**GPT context length.** Open **Context length** below **Enable Fast mode** in the model menu and choose **272K**, **400K** or **1M**. The default is 1M (1,050,000 tokens). All PackyCode GPT chats in this profile share the setting. A change takes effect on the next turn, after the current Codex tool sequence finishes. DSH may compact history before the next request when you reduce the window.

The gateway may list model IDs without window metadata. For 400K and 1M, the plugin reads the installed Codex CLI's bundled model instructions, creates a [local catalog](https://developers.openai.com/codex/config-reference/) in the process's temporary home and removes it on exit. If the CLI lacks the chosen model, update the CLI or select 272K. Generate a session report under **Settings → PackyCode → Diagnostics** to check the window and usage of the latest request.

| Setting | DSH window | Window reported by CLI 0.178.0 |
| --- | ---: | ---: |
| 272K | 272,000 | 258,400 |
| 400K | 400,000 | 380,000 |
| 1M | 1,050,000 | 997,500 |

The CLI reserves part of the window. A separate input limit applies. Both [Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) and [Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) list a maximum of 922,000 input tokens, including system instructions, tools and conversation history. Inputs above 272K may incur long-context rates. Check your PackyCode group for actual limits and pricing.

**Tune retries and stream timeout.** Under **Settings → PackyCode → Advanced options**, set Max retries (0–100, default 20) and Stream idle timeout (30–3600 seconds, default 600). On the built-in HTTP route, the next step uses the new limits. Retries and key rotation share the step budget. Temporary upstream disconnects and `server_error` leave the key active. Foreground Codex chats apply changes on the next turn. At 5 or above, the [Codex CLI defaults](https://developers.openai.com/codex/config-reference/) apply. HTTP requests currently have up to four retries and streams up to five. These can compound. A persistent 503 simulation with CLI 0.178.0 produced 30 HTTP attempts for one step and only five stream retry notices. Values 1–4 limit stream retries and disable nested HTTP retries. Zero disables both layers and automatic continuation. Plan mode, titles, compaction and automatic reviews also keep them off. Claude Code CLI manages its own streams for the `cc` group.

**Switch keys.** Keys are used in the order they were added. **Use this key** picks the preferred key, effective from the next turn; **Rename** changes its label (at most 60 characters, empty names are refused); **Re-enable** puts a disabled key back after a top-up or replacement.

**Use the Gemini group.** Open **Settings → PackyCode → Antigravity CLI** to see the version and path of the local `agy` and the official release when available. Click **Install Antigravity CLI** if it is missing. When a newer official release is available, click **Update Antigravity CLI** to run the detected executable’s `update` command on the host. The card verifies and displays the installed version. Use **Check again** after a manual install or update. These actions use the DSH host’s dedicated `/antigravity-cli` channel. Detection reads the local version. Downloads use Google’s official release source, so you can install before adding a PackyCode key. After upgrading the PackyCode plugin, reload it on the host and reopen Settings. Add a conversation key with the `gemini` group and select a model it covers. Antigravity runs its tools. Selecting Full Access with the effective `never` approval policy authorizes the CLI to run tools directly in that chat. The plugin passes Google’s `--dangerously-skip-permissions` to `agy acp`. Switching permissions or entering plan mode closes the process carrying that grant. Any permission request the CLI still sends follows the current DSH session policy. When the approval service is unavailable, the CLI uses a temporary workspace and permission requests are declined. [Official installation guide](https://antigravity.google/docs/cli/tutorial/) · [Google ACP documentation](https://antigravity.google/docs/cli/acp/)

**See groups.** Under **Accounts and keys**, each key lists its PackyCode groups (hover for the group's description) and which models they reach: ✓ yes, ◐ partly, ✕ no. The groups come from the gateway itself (its refusal of a model id it cannot route names the token's groups, as “已选分组=[…]”, or for a single-group key as “分组 … 下模型 … 无可用渠道”; nothing is billed), matched against PackyCode's public model-group table. Check Claude group coverage per model; do not assume `cc-sale` serves all three models; see the GPT groups above; DeepSeek needs `deepseek-officially` / `deepseek-sale`; Hy4 needs `hunyuan-officially`.

**Check balances on demand.** The key list and controls work while balances load. Chat and image keys each have a limit of four concurrent checks and a 20-second network budget per refresh, including fallback hosts. In **Accounts and keys**, turn off **Check balances automatically in Settings** to query balances only when you select **Refresh** on the corresponding card. To stop all automatic balance checks, turn off **Show balance in composer** as well.

**Read the balance.** Each key under **Accounts and keys** shows its own remaining and used quota. Periodic keys also show the period limit and cumulative usage. Unlimited keys show **No quota limit**. Check the PackyCode console for the account balance. **Refresh** bypasses the roughly 60-second cache. If a read fails, the row explains why and keeps the last successful reading and its timestamp until DSH restarts.

The composer shows the balance of the key expected to serve the selected PackyCode model. During a turn it shows the key in use. Hover or focus the balance to see the key label, read time and transport. A `≈` prefix marks a previous reading. Turning off **Show balance in composer** leaves the Settings display enabled.

**Balance endpoints.** The plugin first tries `https://www.packyapi.ai/api/usage/token/` by default. If the console is unreachable, it uses the same key to query `/v1/dashboard/billing/subscription` and `/v1/dashboard/billing/usage` at `https://cf.api.fan`. These endpoints provide remaining quota and cumulative usage without reset details, so the plugin hides the period limit and progress bar. You can change the model and balance hosts under **Advanced: endpoints**.

**Use Claude.** Select any Claude model. When the key is in the `cc` group, the session is carried out by this device's official Claude Code CLI, so install it first under **Settings → PackyCode → Claude Code CLI** (or run `npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code`), and click **Update Claude Code CLI** there when it is too old or a newer version is out; keys in `cc-sale`, `cc-expensive`, `claude-officially` and other groups use the plugin's HTTP route and need no CLI. Under **Accounts and keys**, every key that reaches Claude is marked “Claude via official CLI” or “Claude via HTTP”; the groups decide the route, and it cannot be switched by hand. Until a key's groups are read, it uses the CLI. Over HTTP, DSH executes every tool, and plan mode, questions, todos, subagents, attachments, reasoning effort and history behave as for any other model; through the CLI, Claude Code does the work itself — see “Claude Code CLI route” below for the differences.

**Web search.** DSH's `web_search` calls DeepSeek's official API by default (billed to `DEEPSEEK_API_KEY`). **Settings → PackyCode → Web search** can route it through PackyCode instead:

| Routing | Effect |
| --- | --- |
| Do not take over (default) | DSH's search settings stay as they are |
| Auto (route by model) | PackyCode models search through PackyCode; other models keep their search |
| Always use PackyCode search | Every request DSH's default search would have served goes through PackyCode |

| Backend | Model and protocol | Notes |
| --- | --- | --- |
| DeepSeek (default) | `deepseek-flash`, `/v1/messages` + `web_search_20250305` | A few thousand tokens per search; needs a DeepSeek group |
| GPT | `gpt-6.2-sol`, `/v1/responses` + `web_search` | Requires a group that supports web search over HTTP Responses. Standalone search does not start the CLI |

PackyCode has no dedicated search endpoint: one search is one model call with a server-side search tool, billed to the keys stored here. An exhausted or rejected key rotates exactly as on the model route.

**Claude search.** Claude uses DSH’s `web_search` with the routing choices above and the same stored-key rules as other native models.

<details>
<summary>How web search is wired into DSH</summary>

- The plugin registers two search providers with DSH's `web` service: `packycode-api` (always PackyCode) and `packycode-api-auto` (routes by the initiating session's model). Registering them changes nothing by itself.
- Auto and Always append one `- id: web` entry, marked `# >>> dsh-packycode-api: web search provider`, to the end of the profile's `cordis.patch.yml`. It points the web row's base `searchProvider` at one of those providers; DSH hot-applies the file, no restart needed. Switching back to the default removes the entry and leaves everything else as it was.
- The plugin does not write the web runtime's search slot. Subscription plugins such as Codex and Kimi rewrite that slot whenever the web row restarts, so two writers would restart each other forever. They fall back to the web row's base config for models they do not own, so writing the base coexists with them: Codex models keep Codex search and only the remaining requests reach the choice made here.
- The entry records the base search it replaced as a comment (`# fallback: …`). In Auto, requests from non-PackyCode models go there; if that provider hands a request back to this plugin, it goes straight to DSH's built-in `deepseek-official` instead of looping.
- Results come from structured data only: DeepSeek's `web_search_tool_result` blocks, GPT's `url_citation` annotations and `web_search_call` records. The model's summary is returned as `content`.
- When a key's group does not cover the backend's model (the gateway says `当前令牌未覆盖供应商`), the search tries the next key without disabling this one, and finally suggests switching backends.
- Settings shows the base and runtime search provider in effect, and warns when another plugin's later patch overrides the base.

</details>

<details>
<summary>When a key is rotated</summary>

- **Rotates and disables the current key:** the gateway reports exhausted quota, or it rejects the key (HTTP 401 / invalid token). The harness retries the failed step, which is what actually sends it on the next key.
- **Passes over a key by its groups, without disabling it:** when the group reading shows the active key cannot reach this turn's model and another stored key can, the turn runs on that key. The active key stays active for every other model. Gemini requires confirmed coverage from group membership or the key’s model list. Other models can use the active key while its groups are unread.
- **Does not rotate:** rate limits (429); a 400 that this gateway uses for a dead upstream channel; and a 403 that means the group accepts only the vendor's official client. The separate 403 saying the client is already authorized and should not send connectivity test messages is classified as `GATEWAY_TEST_MESSAGE`. It explains the refusal without disabling the key. Only Haiku tool context may replay it once under the bounds below.
- When every stored key is disabled, the request fails and says so. There is no fallback credential.

</details>

### Claude policy refusals

When the upstream service explicitly blocks a request under Anthropic’s Terms of Service, the plugin reports `UPSTREAM_CONTENT_POLICY`, stops automatic retries and keeps the current key active. Even if you saw arguments for a `write` call, check tool results and the workspace before continuing with any permitted work that remains. This helps avoid duplicate writes.

For support, select the session in **Settings → PackyCode → Diagnostics** and note the time, model, failed step and error code. The report includes valid HTTP error statuses and recognized request IDs when DSH provides them. A refusal after streaming starts may have no HTTP error status.

### Claude Code CLI route

PackyCode's `cc` group (“claude code专用”) only serves the official Claude Code client, and it judges each request's content, not the program that sends it: from 1.3.4 to 1.3.9 the CLI carried DSH's system prompt and tools, which the gateway refuses as a “client anomaly”. From 1.4.0, Claude sessions on these keys are **carried out by Claude Code as the agent**, with DSH as the interface and the gatekeeper — the way tools such as paseo use the official CLI:

- **Claude Code uses its own prompt and tools.** DSH's system prompt is not appended and DSH's tools are not attached; Claude Code reads and writes files, runs commands and runs subagents itself, directly on this device. A project's `CLAUDE.md` applies as usual. What DSH adds for its own agent (`AGENTS.md`, the runtime and time context, its skill catalog, and notices about approval, plan mode or a model change) is not passed to Claude Code; it receives only the messages you send.
- **Every tool call is a DSH tool card.** Expand a `claude_code` card to see a command and its output. File changes start with a preview and show the applied lines when the CLI returns a matching patch. The plugin opts cc conversations in to Claude Code’s native task tools. Successful TaskCreate and TaskUpdate calls populate an expandable checklist. [Claude Code task tool availability](https://code.claude.com/docs/en/tools-reference#task-tool-availability)
- **DSH decides permissions.** When Claude Code asks for permission, the session's permission preset applies: under `workspace-write` (the default) edits inside the working directory go ahead and anything else that needs permission (a command that is not read-only, for example) shows DSH's approval prompt; under `read-only` edits ask too; under `auto` Auto review decides and asks you when it refuses; under `danger-full-access` nothing asks. A refusal reaches Claude Code with its reason.
- **Plan mode and questions happen in DSH.** After `/plan`, Claude Code enters its own plan mode, writes the plan to a file and submits it; DSH shows it in its own plan review, approval continues under the preset, and “keep planning” sends your feedback back for revision. Claude Code's questions appear in DSH's question UI.
- **One Claude Code session per DSH session.** A DSH session keeps one long-lived CLI process; after it idles out (20 minutes), DSH restarts, or the model or key changes, the next request resumes Claude Code's own saved session. After an edited message, a fork, or a switch from another model, a new Claude Code session starts from DSH's history. When you add a note while Claude Code is working, the plugin stops its current request and gives it the note as its next message. Compaction DSH starts is answered with a local summary; Claude Code compacts its own context and the composer shows its reported progress during a turn. Resuming also checks the preceding conversation so an identical final answer can still be distinguished after an edit.
- **After a tool finishes.** If the process exits after saving its answer and before DSH receives it, the plugin checks the session, working directory, model and tool receipts. A match lets DSH display the saved final text without another model request or tool execution.
- **Working directory.** When you open a project through a symbolic link, the CLI and the recovery check use the same resolved directory. If the specified directory is unavailable, the plugin stops before starting tools. If the link changes after a tool runs, check the original directory before sending a new message. You can use relative paths for project files. If you require an absolute path, include it in your message.
- **Isolated from your own Claude Code.** It runs with its own config home, `~/.dsh/packycode-claude-cli`, and reads neither `~/.claude` settings and logins nor a project's `.claude/settings.json`, hooks or `.mcp.json`; only the key stored in the plugin is passed to the child. Auto-update, telemetry, auto-memory, background tasks and model fallback are off, and retries are left to DSH's retry policy, which rotates keys.
- **Gateway compatibility is enabled by default.** The plugin sets `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` in the CLI child process so rebuilding conversation history does not send empty per-turn effort control messages that the gateway rejects with `system content must contain at least one block`. No manual configuration is needed. This [official compatibility setting](https://code.claude.com/docs/en/llm-gateway-protocol#disable-pre-release-capabilities) also disables experimental context management, structured-output format, task budget, some tool-schema fields and MCP tool search; top-level effort, adaptive thinking and ordinary nonempty system messages remain. It affects only Claude Code processes started by the plugin, without changing your Claude settings or other models' HTTP requests.
- **An outdated CLI is one click away from current.** The plugin needs Claude Code 2.1.259 or later (tested from that release on with the permission prompts and mode switches the plugin uses). An older CLI is stopped before the request with an explanation, and the CLI card marks it too old and offers **Update Claude Code CLI**: an install from the official installer (`~/.local/bin/claude`) runs `claude update`; an npm global install runs `npm install -g @anthropic-ai/claude-code@latest --allow-scripts=@anthropic-ai/claude-code`, because npm 12 skips install scripts by default and `claude update` does not allow them on an npm install, which leaves a CLI that cannot run. When the CLI works but is not the latest release, the card names the new version and offers the same button: the plugin reads `latest` of `@anthropic-ai/claude-code` from npm on this device (the same version as the native installer's `latest` channel), at most once every 30 minutes, and again when you click Check again; without an answer it offers nothing. Your Claude Code is only updated when you click that button.
- **Failures say why.** A missing CLI, an outdated CLI, and a request the gateway still refuses as a client anomaly each get their own explanation; nothing switches to another route or provider, and no key is disabled.

**What differs from DSH running the tools:** commands and edits are run by Claude Code directly on this device, outside DSH's sandbox, gated only by the permissions above; DSH's own tools (subagents, todos, background jobs, image generation, DSH's search, goals and schedules, and so on) are not available in these sessions, and Claude Code uses its own equivalents (its WebSearch may be refused by PackyCode); DSH's file-changes panel does not record Claude Code's edits; approvals are one-time only. Under `auto`, read-only calls Claude Code allows itself are reviewed as well. Claude Code's session records and plan files are kept in `~/.dsh/packycode-claude-cli/`. Starting a process takes about 0.3–1 s. Requires Claude Code 2.1.259 or later (tested with 2.1.259, 2.1.295 and 2.1.310). On Windows, Claude Code also needs Git for Windows.

### Image generation and editing

Add the dedicated key under **Settings → PackyCode → Image generation and editing → Add an image key**. This credential record is separate from conversation keys. Image calls use only the selected image key. Adding one does not start a paid test.

The image card shows each image key's remaining balance, usage, limit, reset period and usage bar. It refreshes every minute by default. With automatic checks disabled, choose **Refresh** to check balances manually. If a check fails, the card keeps the previous reading and its timestamp. Image key changes and successful generation invalidate the independent image balance cache.

Choose the image model and quality, then click **Create image** in a PackyCode conversation or explicitly request `packycode_image_generate`. Attach references and describe changes to use `/v1/images/edits`; new images use `/v1/images/generations`. The image model is independent of the conversation model and other image plugins can coexist.

**GPT via Codex CLI.** Sol and Astra chats also support **Create image**. When DSH offers the image tool, the plugin uses [Codex dynamic tools](https://developers.openai.com/codex/app-server/#dynamic-tool-calls-experimental) to send the request to DSH. DSH uses the separate image key and saved image settings, keeps the original and returns a preview to Codex. You can attach references or ask for changes to the last generated image. Plan mode, titles, compaction and automatic reviews leave the tool disabled.

**HTTP 403 on the reply after an image.** Once DSH has saved the image and Codex has acknowledged the result, the CLI can retry the current reply within the same turn if the gateway intermittently asks for the standard Codex client. This respects your retry settings and does not resend the image request. If the error persists and says “Image saved”, check the image card in chat before requesting another image to avoid a second charge.

Claude generates and edits images through DSH’s `packycode_image_generate`, with the same separate image key, preferences and balance cache as other models. Saved images from older CLI-backed sessions remain viewable without regeneration. Claude sessions on `cc` keys are carried out by Claude Code itself and cannot use this tool.

**Image visible in tool details but unavailable in the final answer:** a standalone main-chat gallery remains visible when reasoning/tool details are collapsed, including PTC child calls. Reopening an existing conversation restores the gallery from its saved attachments without regenerating or spending image quota. An old invalid Markdown image link to a host path does not affect this gallery.

Tool callers can set `model` and `quality` to `settings` to follow the saved preferences; `auto` is an explicit API quality. New images may omit `referenceImages` or pass an empty array. Explicit `operation: edit` requires valid references, and invalid real references are never discarded in favor of new-image generation.

Image 2 accepts `auto / low / medium / high`; both 2.6 models also accept `xhigh / max`. A saved 2.5 Flare or Sunburst setting is read as the 2.6 engine of the same name, with its quality kept. These are Images API `quality` values, separate from text reasoning effort. There is no automatic model substitution, quality downgrade or paid retry. Each call returns one PNG; original bytes are saved under `~/.dsh/packycode-api/images/` (following `DSH_HOME` when set), alongside the chat preview. References and optional PNG masks must belong to the current session; file paths cannot replace attachment references.

`MiniMax-H3-Image` and `MiniMax-H3-Image-Highspeed` (faster, at a higher price) use the same two endpoints with different parameters. They have no quality levels: the setting offers only Auto and no `quality` is sent. They do not support transparent backgrounds or masks; a request with either is refused before it is sent, never rendered without it. MiniMax bills by output pixels and renders 4K when no size is given, so for `auto` the plugin adds `area: "2K"`: the model picks the shape from the description or the references, at about 4 million pixels. A size can also be given in the conversation (for example `2720x1536`), within the same limits as GPT Image (3840 per edge, 8.29 million pixels).

The image card shows each image key's groups. The model list offers only the engines that the key in use is served, and a note names the ones hidden because its groups do not serve them. A saved engine the key is not served stays in the list, marked as not served, with a warning and the group it needs; it is never changed to another engine for you. PackyCode lists the two MiniMax engines in the `image` group only, for example, so a key in `image-sale` does not see them. When the groups could not be read, nothing is hidden.

Click a generated image to open the in-app large preview. **Download original**, immediately left of Close, opens a save-location picker for the complete preserved PNG. Cancelling is harmless; a moved or deleted original reports a retryable error instead of downloading the chat thumbnail. Saved conversations also support this as long as their original file is still on this host.

After adding the image key, `node scripts/image-check.mjs --all --edit` checks every engine and one edit (an engine the key's group does not serve reports its own error and the others still run). Use `--model <id> --edit` for generation and editing on a specific engine, adding `--quality xhigh` or `--quality max` to check a quality. This consumes image quota, saves outputs under `.artifacts/`, and prints only a masked key tail plus the gateway-reported model/quality.

Live checks on 2026-11-05 passed generation and editing at `low`, `xhigh` and `max` on both 2.6 Flare and 2.6 Sunburst, with matching quality values in the responses; `gpt-image-2` passed generation at `low`, and the gateway reported Sunburst's `auto` as `low`. All 15 requests succeeded without retries and returned 1024×1024 PNGs; visual inspection confirmed the requested color edits with composition preserved. Generate/edit times were about 14/15 seconds at xhigh and 24/26 seconds at max on Flare, and 51/64 and 96/97 seconds on Sunburst. These are built-client gateway checks; no desktop conversation was created to verify the full chat flow in this run. See the [protocol research and gateway results](docs/research/image-api.md) for scope and evidence.

### Auto review

DSH ships an experimental plugin, “Auto authorization review”, switched off by default. Switched on, it adds **Auto review** (marked EXP) to the permission menu under the composer (Read only / Workspace write / Full access). In a session set to Auto review, a model reviews every tool call first:

- A call it allows runs at once, without a sandbox.
- A call it denies asks for your approval; in a subagent it is refused outright.
- When the review itself fails, the call does not run.

By default DSH reviews with the conversation's own model. This plugin leaves the review logic alone and only swaps the reviewer model. Choose it under **Settings → PackyCode → Auto review**:

| Reviewer | Notes | Group needed |
| --- | --- | --- |
| jev-1.14.0 (default) | TypeSafe's decision classifier: about 0.4 s per review, billed by input only; a denial names only the risk level | `typesafe-officially` |
| DeepSeek Flash | About 2 s per review, and a denial says why | `deepseek-officially` / `deepseek-sale` |
| Conversation model | Leave the review alone, as DSH does by default | — |

A saved `jev-latest` still works and reviews with `jev-1.14.0`.

Steps:

1. Switch on “Auto authorization review” on DSH's Plugins page in the sidebar.
2. Pick Auto review in the composer's permission menu and confirm the risk notice.
3. Choose the reviewer under Settings → PackyCode → Auto review.

**Gemini can use Auto review for native terminal commands and file access on Windows.** Choose Auto review in the current chat’s permission menu and acknowledge the risk notice. This includes continuing a referenced conversation. Each native request appears in DSH as `antigravity_action` with its actual input and workspace. An approved call can run once. DSH handles human confirmation and reviewer failures. On systems without a terminal sandbox the approved command can run with the host user’s permissions.

DeepSeek Flash works with a `deepseek-officially` or `deepseek-sale` key. Choosing the conversation model uses a separate Gemini session with tools disabled. Plan mode, steps without the review tool, and native requests with incomplete or redacted inputs retain DSH’s ordinary approval flow.

The card shows whether DSH's plugin is on, how many reviews this plugin answered (allowed / denied / failed), and the last one. It warns when no key reaches the chosen reviewer.

<details>
<summary>How the review is taken over</summary>

- DSH's reviewer sends one model request per review:
  - its fixed `REVIEW_POLICY` as the system prompt;
  - DSH 0.2.1 puts the review in one user message holding four JSON sections: ENVIRONMENT, PROJECT_INSTRUCTIONS, FILTERED_HISTORY, PENDING_ACTION; DSH 0.2.2 sends the environment first and then one JSON Session item per message, the pending tool call last. The plugin reads both layouts;
  - and it expects one `{"risk","decision","reason"?}` object back. Its `temperature: 0` is dropped before a PackyCode model sees it: some models reject it with `Unsupported parameter: temperature`, and the review's answer does not depend on sampling.
- Every model request passes DSH's `llm/stream` waterfall. The plugin recognizes only this request there; conversation turns and everything else go on untouched.
- **DeepSeek Flash** gets the same request, re-addressed to the PackyCode route; DSH still reads its answer.
- **jev-1.14.0** cannot write that object. The plugin passes the four sections and the official policy text to System One as the state and asks two questions: the risk, and whether you explicitly asked for this action.
  - It allows a call when the probability of "low risk, or medium risk you asked for" is at least 0.6 and that of high risk is below 0.2.
  - A denial says that jev-1.14.0 judged the call medium or high risk.
  - jev-1.14.0 has a small context, so a long history is cut starting from the oldest entries; your instructions are kept first.
- What is reviewed, the rules, and what an allow or a denial does all stay DSH's. DSH refuses a call whose review failed (for example, no key reaches jev-1.14.0), and the plugin keeps that.
- Measured on 37 scenarios with the official request format and the official parser: both reviewers matched all 35 scenarios that have a clear answer.
  - jev-1.14.0's median was 0.35 s, DeepSeek Flash's 2.3 s.
- If a later DSH changes the review request again:
  - as long as the system prompt is still `REVIEW_POLICY`, the plugin still takes the request over; a layout it cannot read fails that review (so DSH refuses the call) instead of silently falling back to the conversation model;
  - a format jev-1.14.0 cannot read fails that review, which shows in the card's counts.
- The description under Auto review in the menu says the same model reviews; that is DSH's text. With jev-1.14.0 or DeepSeek Flash chosen, that model reviews.

</details>

## Models and groups

| Model | How it runs | Effort | Token group |
| --- | --- | --- | --- |
| `deepseek-flash` | HTTP, Responses, images allowed | Can be off; `low` / `high` / `max` | `deepseek-officially`, `deepseek-sale` |
| `deepseek-v4-pro` (DeepSeek V4 Pro) | HTTP, Responses, text only; 1M context, 384K output | Same | Same |
| `gpt-6.2-sol` | Codex CLI or HTTP Responses by group, images allowed | Cannot be off; `low` / `medium` / `high` / `xhigh` / `max` | See current group coverage in the model directory |
| `gpt-6.3-astra` | Same | Cannot be off; `low` / `medium` / `high` / `xhigh` / `max` | See current group coverage in the model directory |
| `grok-4.7` (Grok 4.7) | HTTP, Responses, text/image input; 500K context | Cannot be off; `low` / `medium` / `high` / `xhigh` | The Grok coverage read from the gateway in Settings |
| `hy4` (Hy4, Tencent Hunyuan) | HTTP, Responses, text/image input; 1024K context (at most 960K input), 64K output | Can be off; `high` only | `hunyuan-officially` |
| `gemini-4-carbon` (Gemini 4 Carbon) | Antigravity CLI, text/image input, 1,048,576 context, 32,768 output | `medium` | `gemini` |
| `gemini-4-hydrogen` (Gemini 4 Hydrogen) | Antigravity CLI, text/image input, 1,048,576 context, 65,536 output | `medium` | `gemini` |
| `gemini-4-neon` (Gemini 4 Neon) | Antigravity CLI, text/image input, 1,048,576 context, 65,536 output | `low` / `medium` / `high` (default) / `xhigh` | `gemini` |
| `claude-fable-5-2` (Claude Fable 5.2) | Anthropic Messages, images and native tools: this device's Claude Code CLI as the agent for `cc` keys, HTTP otherwise; 1M context, 128K output | Cannot be off; `low` / `medium` / `high` / `xhigh` / `max` | Claude-group coverage reported in Settings |
| `claude-opus-5-6` (Claude Opus 5.6) | Same | Same | Same |
| `claude-sonnet-5-6` (Claude Sonnet 5.6) | Same | Same | Same |
| `claude-haiku-5-5` | Same; also generates Claude session titles | Same | Same |

Model access depends on your key's groups. If an existing session uses Opus 5.5, Sonnet 5.5 or a removed GPT model, choose an available model in the picker. The plugin leaves the session's saved model unchanged.

`jev-1.14.0` (TypeSafe Jev) is not in the model picker: it is a decision model that answers classification questions and cannot hold a conversation, so it only serves [Auto review](#auto-review). PackyCode lists it by version and no longer offers the `jev-latest` alias, so the plugin sends `jev-1.14.0` itself. It calls `/v1/systemone` host-side and needs a key in the `typesafe-officially` group; each key's Jev entry under Accounts and keys shows whether it can.

All models in the current catalog except DeepSeek V4 Pro declare text and image input. DeepSeek Flash follows the [official vision guide](https://api-docs.deepseek.com/guides/vision/); images are read through DSH's attachment service and sent with the Responses request. DeepSeek V4 Pro takes text only, per DeepSeek's [models and pricing page](https://api-docs.deepseek.com/quick_start/pricing/): DSH does not let you attach an image to it, and an image already in the session (say, one switched over from Flash) is sent as a one-line "image omitted" note. PackyCode's gateway does not refuse an image sent to V4 Pro; it drops it.

Gemini uses `agy acp` for chat, images and tool continuations. The plugin starts the CLI with the selected model and its key in a private temporary configuration. After verifying the model selection, it removes the file containing the key before sending the first prompt. An unavailable CLI produces an installation or startup error.

In a Windows Gemini chat using Full Access, you can ask “Find the mission and localization tables in this project and match the task ID to its name.” PackyCode looks up candidate paths in the current DSH workspace file-reference index. The request needs no paths or `@` mentions. The CLI receives bounded relative filenames and reads text tables and localization files with its own `read_file` tool. Each lookup contributes at most 32 candidate paths. Excel workbooks can be located. The current CLI text reader cannot decode cells inside a binary `.xlsx` file.

On Windows hosts without the Antigravity terminal sandbox, including affected Windows Server and Windows 10 systems, a Full Access command can run with the current Windows account’s permissions. If the CLI still requests approval for a terminal command, the DSH `never` policy rejects that request. The composer then offers **Use Workspace Write for this chat** so you can resend the command and review it. [Google terminal sandbox documentation](https://antigravity.google/docs/sandbox/?tab=cli)

Follow-ups reuse the current conversation. Closing the session or five minutes of inactivity clears its temporary directory. A cold start restores the visible DSH conversation. New and refreshed Gemini titles use Hydrogen at `low` in a separate temporary session. Chat keeps the model and effort selected for that conversation. Check group coverage in the [PackyCode model catalog](https://www.packyapi.ai/api/pricing).

Grok 4.7's context and reasoning levels follow the [official guide](https://docs.x.ai/developers/grok-4-7). There is no separate text-output limit; the plugin uses the context size as its numeric output ceiling, bounded by the remaining context per request.

Hy4's protocols, context, output limit and image input follow Tencent Cloud TokenHub's [Hunyuan guide](https://cloud.tencent.com/document/product/1823/132252), and its effort levels follow the [deep thinking page](https://cloud.tencent.com/document/product/1823/131208): Hy4 thinks by default, and `reasoning_effort` takes only `high` and `no_think`. The plugin sends `high` as is; with effort off it sends `reasoning.effort: "no_think"`, and the answer comes back without reasoning. The gateway also accepts `low`, `medium`, `xhigh` and `max`, but Hy4's documentation does not list them, and in testing they came back with the same prompt tokens as `high` and no consistent difference in reasoning, so the plugin does not offer them. Images are read through DSH's attachment service and sent with the Responses request, as for DeepSeek Flash. Reasoning comes back as `summary_text` items; as TokenHub's [preserved thinking](https://cloud.tencent.com/document/product/1823/133534) asks, the plugin sends it back unchanged with tool continuations and in later turns. DSH's system prompt says only "powered by DeepSeek Harness" and "powered by the hy4 model", without saying whose model hy4 is, and Hy4 then calls itself a DeepSeek model and denies being Hunyuan (the other models recognize their own ids). So the plugin ends the system prompt of every Hy4 request with one sentence: hy4 is Tencent Hunyuan's Hy4, reached through PackyCode, and DeepSeek Harness is only the app it runs in. DSH's own prompt is kept as written, and other models' requests are unchanged.

Only GPT Responses requests keep `prompt_cache_key`; other Responses models omit it by default. This gateway's Grok route reports a misleading `Incorrect API key provided` error when the field is present, and DeepSeek Flash and Hy4 hit their prefix caches without it. GPT tool definitions also carry an explicit `strict: false`: PackyCode's GPT route treats a tool without `strict` as strict, which forces the model to fill every optional parameter (see the FAQ).

DeepSeek Flash uses the gateway's Responses endpoint (`/api/pricing` lists `openai-response`). With effort off it sends `reasoning.effort: "none"`, and the gateway answers without reasoning; otherwise reasoning comes back as `reasoning_text` and is sent back with the same turn's tool calls.

<details>
<summary>Protocol, group and client compatibility</summary>

- The plugin supports HTTP, Codex CLI, Claude Code CLI and Antigravity CLI. Claude keeps `anthropic-messages`, with a base URL without `/v1`; the SDK appends `/v1/messages`. Through the CLI, pi-ai still turns DSH's request into a Messages request, but only what is new in it — the user's next message, or tool calls DSH has dealt with — reaches Claude Code; each API request Claude Code makes is one DSH step, its raw stream events are parsed by the same protocol code, and its tool calls become `claude_code` or `exit_plan_mode`.
- Claude requests over HTTP use the live-verified CLI-compatible headers, bearer authentication, session metadata and identity system prefix while preserving DSH instructions, tool schemas, images and signed replay. The compatibility version is pinned to `2.1.295`.
- The bearer comes only from the plugin’s stored key chosen for the model; the CLI route passes that same key to the child as `ANTHROPIC_AUTH_TOKEN` and clears inherited `ANTHROPIC_*` / `CLAUDE_*` variables. No CLI login, external configuration, ambient key or alternate provider is used.
- The key's groups decide the route: it cannot be pinned, and a refusal never switches routes on its own. A key whose groups are not read yet uses the CLI: a `cc` key is always refused over HTTP, while every Claude group serves the official client; once the reading shows another group, HTTP takes over. A Claude request waits up to about 6 seconds for the key's groups; a key whose reading failed is read again after about 30 seconds, and opening a session starts a reading early. A turn that starts on the CLI finishes there, and the next turn follows the groups. Client-policy refusals are explained without disabling a key. Server changes may invalidate the envelope; see [PackyCode group policy](https://docs.packyapi.ai/docs/token/).
- Identical Haiku and Sonnet tool requests have been both refused with the captured client-anomaly 403 and accepted. The plugin waits one second and repeats the unchanged request once for that response. Haiku also covers the captured already-authorized/test-message 403, sharing the same one-replay limit. A second refusal remains visible. Opus, plain text, ordinary official-CLI-only refusals, 429s and accepted streams do not trigger this replay. Records retain the original failures; this does not establish a repair of the gateway's internal classifier.
- Claude streams finish at `message_stop` without waiting for the gateway to close the HTTP body, and CRLF delimiters remain intact across network chunks. Stream errors and cancellation still surface; waiting for response headers is not counted as success.
- Offered DSH bash/read/write/edit/glob/grep tools use canonical CLI names such as `Bash` and `Read` over HTTP; other tools use MCP names. Through the CLI, DSH's tools are not sent to Claude Code. Only aliases declared for the current request regain their original names before DSH dispatch; unknown names never grant execution. Arguments, call IDs, results and signed history remain intact. Thinking display follows the CLI defaults: `omitted` for Haiku and `updates` with its required beta for Sonnet and Opus. Reasoning effort and output limits remain unchanged, signatures on empty thinking blocks survive replay, and explicit display options take precedence.
- When the legacy working-directory sentence agrees with the initiating session metadata, Claude receives the exact path as a separate JSON string. Sentence punctuation stays outside the path; real trailing dots, Windows drive/UNC paths, spaces and backslashes remain intact. Commands are never trimmed or rewritten. Shell guidance prefers the current directory or `workdir`, preserving PowerShell syntax for Windows tools.
- Claude turns on both routes retain the full DSH tool loop, permissions and plan mode, using host search and image tools. Claude titles use Haiku on the same route as the conversation; Sol and Astra titles use GPT-6.2 Sol at `low` effort. DeepSeek V4 Pro titles use DeepSeek Flash.
- The 1.2 `claudeCliMode` / `claudeCliCwd` settings do not return: Claude Code's permissions follow the session's DSH permission preset, and its working directory is the session's. The tool named `claude_code` is now the mirror tool that shows Claude Code's tool calls in cc sessions; only the plugin uses it, and it is not the 1.2 delegation tool. `claudeCliPath` applies again and names the CLI (empty means the usual install places, then PATH). 1.3.4's `claudeTransport` is removed, and a value left in a profile is ignored. Separately installed Claude Code is only modified when you click **Update Claude Code CLI** in the CLI card.
- Codex Responses requests still need `prompt_cache_key`; the plugin supplies a missing session identity. Other Responses families omit it.
- After building, `node scripts/claude-check.mjs` checks all four Claude models on order totals, support triage, replenishment, read-only inventory tool roundtrips, product color labels, Chinese titles and plan mode (read-only lookup → plan submitted with `exit_plan_mode` → approval), validating the business answers; `--transport cli` runs the cc route's checks instead (`scripts/claude-agent-check.mjs`): in a scratch directory Claude Code reads a file and computes, edits one (approved), deletes one (refused), plans and then implements after review, asks a question, tracks an inventory edit with three native tasks, reads an image and names a session. The checks verify task completions, files and answers, with the gateway's client-anomaly and anti-abuse refusals counted. `node scripts/claude-stability.mjs --start --hours 6 --key-label <label>` starts a deadline- and request-budget-limited window. Invoke the same script on a schedule to sample again; `--status` reads the record. Each round records its build and scenario version. A test-message policy refusal fails that check while the other scheduled checks continue; real credential or quota failures still stop the window. Checks never change stored credentials or start DSH.
- For continuous dialogs, use `node scripts/claude-conversation-check.mjs --model claude-haiku-5-5 --rounds 3 --key-label <label> --output .artifacts/claude-conversation.json`. One plugin adapter handles independent sessions; each group retains six user turns and full tool history, validates arithmetic, final JSON and unexpected characters, and stops on a failure without discarding evidence. Requests default to 65 seconds and 2048 output tokens. Diagnostic overrides use `--timeout-ms` (5000–300000) and `--max-tokens` (1024–128000). `--capture-wire` records the synthetic business requests, non-authentication headers and partial stream events for exact replay, without keys. Reports include scenario and adapter lifecycle, configured limits, response-header latency and total response time. These options do not alter the plugin's runtime settings.

</details>

## Update and uninstall

> **Upgrading from 1.3.2 or earlier:** install `dsh-packycode-api@1.9.0` on the Plugins page instead of clicking **Update plugin** in the old settings card. The old button bypasses pnpm's release-age policy: if the version it installs is less than 24 hours old, the profile refuses every other plugin install until that version is 24 hours old. After the install and a restart, the button is the fixed one, and later updates can use it.

**Update:** open **Settings → PackyCode** and, when a newer version is listed, click **Update plugin**. It installs that exact version into the owning profile with DSH's bundled pnpm and reads `package.json` back before reporting success. The install keeps pnpm's release-age policy instead of overriding it: by default pnpm installs the version at once and records it in the profile's `minimumReleaseAgeExclude`; under a stricter pnpm policy the button says when the update can run. The newer version is read from npm, while pnpm downloads it from the profile's own install source: right after a release that source (a regional mirror in particular) may not have it yet, and the button asks you to update again in a few minutes; when the source cannot be reached, it asks you to check the network or proxy. A local `link:` checkout does not get the button. Then quit and reopen the desktop application. A page refresh does not reload the Host. Reinstalling from the **Plugins** page works too, again with the version in the package name (for example `dsh-packycode-api@1.9.0`); without it you may get a version that is merely the newest one published at least 24 hours ago.

**Coming back from a local-path install, uninstall first.** An update is a `pnpm add`: it rewrites the files inside the package directory and leaves a `node_modules` that an earlier local-path install left there. That older tree keeps shadowing the packages the DSH installation provides, so the plugin row fails to load with no visible reason. **Uninstall** runs `pnpm remove`, which deletes the package directory outright — only a reinstall after that is clean. `node scripts/install-check.mjs` reports whether a profile is in that state.

**Uninstall:** if you used PackyCode web search, first switch **Settings → PackyCode → Web search** back to the default. Then remove this plugin on the **Plugins** page and restart the desktop application. Otherwise `cordis.patch.yml` keeps a web entry naming a provider that no longer exists, and `web_search` fails with `configured web provider "packycode-api-auto" is not registered`; delete the block marked `dsh-packycode-api: web search provider` by hand to recover. Uninstalling does not remove other plugins, the profile, or the token in the PackyCode console.

## FAQ

**PackyCode missing from Settings and the model picker after upgrading to DSH 0.4.0 RC or 0.3.x?** DSH may skip older plugin versions at startup because of their declared compatibility range. On the **Plugins** page, select the **official** source and install `dsh-packycode-api@1.9.0`. Quit and reopen DSH. Your saved keys still work and no version exemption is required.

Version 1.9.0 supports DSH 0.4.0 release candidates starting with `0.4.0-rc.1`, the latest version tested. It retains DSH 0.3.x from `0.3.0-rc.1` onward and all previously supported versions. The range excludes 0.4.0 alpha builds and the stable 0.4.0 release.

**Installed, but Settings shows no PackyCode at all?** The plugin row failed to load at startup, and DSH only records that in the host log — the settings page shows no reason. Check with `node scripts/install-check.mjs` from this repository (read-only, no network); by hand, look for this directory:

```sh
ls ~/.dsh/profiles/desktop/node_modules/dsh-packycode-api/node_modules
```

Output means a leftover tree: a registry install ships no `node_modules`, so this one usually comes from an earlier local-path install (`file:`, or a bare path instead of `link:`). It sits inside the profile directory, and DSH resolves a plugin's imports from inside the profile first, so the plugin gets those old copies — for example `@deepseek-ai/schemastery` 3.18.2, which has no `Schema.volatile()`, so the module throws while it is imported. When an import fails the Loader creates no fiber for that row and no client bundle is composed either, so the model route, the RPC channel, and the settings panel all stay absent.

Recovery: **uninstall** the plugin on the **Plugins** page, **install** it again with the version in the package name (for example `dsh-packycode-api@1.9.0`), then quit and reopen the desktop application. Uninstall runs `pnpm remove` and deletes the whole package directory; reinstalling or clicking **Update** only rewrites files and keeps the leftover tree. Deleting that `node_modules` by hand and restarting works too.

**Right after a first install, every card in Settings shows `transport failure for /packycode-api/…: HTTP 405`?** The installed version is 1.1.6 or earlier, usually because only the bare package name was entered: the install prompt shows the newest version, but pnpm installs the newest one published at least 24 hours ago (see **Install the plugin**). Those older versions can register their settings channel only after DSH restarts and rebuilds its `connection` service. So right after a first install `/packycode-api` does not exist yet, requests fall through to the static page, and it answers 405; the model route and the settings panel itself load normally. From 1.1.7 on, a first install needs no restart. Check which version was installed:

```sh
grep '"version"' ~/.dsh/profiles/desktop/node_modules/dsh-packycode-api/package.json
```

Recovery: quit and reopen the desktop application, and the old version works. Then click **Check for updates** → **Update plugin** under **Settings → PackyCode → Plugin version** (it installs the exact latest version and is not subject to the 24-hour rule), and restart once more.

**Web search says "no stored API key's group covers …"?** The search backend's model is not in your token groups (or the gateway currently routes it to another supplier). Pick the other backend under **Settings → PackyCode → Web search**, or add a key whose group covers it.

**One model fails, but the key is valid?** Look at that key's groups and ✓ / ✕ under **Accounts and keys**. When its groups do not cover the model, use a key whose groups do, or add the group to the key in the PackyCode console. With such a key stored, the plugin runs that model on it automatically. A group refusal never disables a key.

**A GPT model's file edit fails with `invalid justification: expected a non-empty sentence`?** This affected 1.4.2 and earlier; update to 1.4.3. PackyCode's GPT route treats a tool without `strict` as strict, so the model had to fill every optional parameter. It sent DSH's sandbox escalation pair as `sandbox_permissions: "workspace-write"` with an empty `justification`, and DSH's edit and write refused the call. From 1.4.3 GPT tool definitions carry an explicit `strict: false`. The model usually finishes the step another way, and existing sessions need nothing.

**A GPT model fails during peak hours with `Upstream response stream was interrupted`?** The gateway can signal an upstream disconnect within an HTTP 200 stream. The built-in HTTP route and GPT web search follow the retry policy and leave the key active. For a failed Codex CLI turn after tool use, check the results as described above. Adjust the retry count and stream idle timeout in **Settings → PackyCode → Advanced options**.

**Claude reports an official-client-only or client-anomaly refusal?** This is a gateway client-policy refusal, not proof of an invalid key. See whether the key is marked “Claude via HTTP” or “via official CLI”: a `cc` key always uses the CLI, and other groups use HTTP. The cc group judges whether a request comes from Claude Code itself; from 1.4.0 cc sessions are carried out by Claude Code and are normally accepted. If one is still refused, resend it; if it keeps happening, send the gateway's own words from the error (with the request id) to PackyCode support, or use a `cc-sale` / `cc-expensive` / `claude-officially` key. Updating the Claude Code CLI does not help with this refusal. The plugin does not disable the key or switch providers.

**“Claude Code CLI is not available”?** The key is in `cc`, which needs the CLI on this device. When the message says the key's groups are not read yet, the group reading failed for now (common on an unstable network or proxy): resend shortly, and a key outside `cc` moves to HTTP once its groups are read. Under **Settings → PackyCode → Claude Code CLI** click Install, or run `npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code` and click Check again; set `claudeCliPath` for an unusual location. Otherwise use a `cc-sale` / `cc-expensive` key.

**“The installed Claude Code CLI is too old”?** This device's CLI is older than 2.1.259. Under **Settings → PackyCode → Claude Code CLI** click **Update Claude Code CLI**, then resend; or run `claude update` in a terminal (for an npm install, the npm command the card shows) and click Check again. For a Homebrew install, run `brew upgrade claude-code`.

**The balance does not match the account bill?** Settings shows only each key stored here, with its own quota, not other tokens on the same PackyCode account. An API key cannot read the account's balance; check it in the PackyCode console. A key that failed to read says so on its own row.

**The console times out and `cf.api.fan` returns 404 on refresh?** [PackyAPI announced on December 15, 2026](https://www.packyapi.ai/api/status) that it retired `packyapi.com` and ended direct access to the `.ai` and `.net` console sites from mainland China. The plugin skips the retired host. The `cf.api.fan` gateway does not serve `/api/usage/token/`, so the plugin uses the billing endpoints above automatically. If the read still fails, check connectivity from DSH to the model gateway. A timeout or a 404 alone cannot tell you whether a key is valid.

**A Claude model stays on “thinking”?** Check the DSH error or session diagnostics. The host handles gateway errors such as 429 and 503. If the local Claude Code CLI produces no valid output within 90 seconds of startup or resume, the plugin stops the process and automatic retries. The message includes the phase, output status, recognized error category and process state. It omits raw stderr. Check the workspace before continuing if a tool may have run.

**A rate limit disabled the key?** It should not. HTTP 429 does not rotate. Exhausted quota or HTTP 401 does; after a top-up, click **Re-enable**.

**Installing from the Plugins page fails with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`?** By default pnpm accepts only versions published at least 24 hours ago and checks the whole profile lockfile. (Entering only this plugin's bare name does not raise this error; it silently installs an older version that has passed 24 hours instead, see **Install the plugin**.) The package it names is often another plugin that was just updated, not this one. Retry once it is 24 hours old, or add the reported `name@version` under `minimumReleaseAgeExclude` in the profile's `pnpm-workspace.yaml`. Once this plugin is installed, **Update plugin** in Settings is not subject to that check.

**Do I need Claude Code installed?** Only for Claude models on a `cc` key. The plugin runs it with its own config home and never touches your Claude Code login or settings; it updates the installation only when you click **Update Claude Code CLI**. Other groups and models do not need it.

**Replies stop at the output token limit (已达到输出 token 上限), or requests keep failing — how do I report it?** Open **Settings → PackyCode → Diagnostics**, pick the session (the 20 most recent, newest first, labelled with their folder name), click **Generate diagnostics** and then **Copy**, and paste the text into an [Issue](https://github.com/BaronCyrus/dsh-packycode-api/issues) or send it to the plugin author. It holds settings and numbers only: the plugin version, the session id and start time, each key's position and groups (no labels, no keys), each request's model, reasoning effort and output limit, the latest steps' token usage and finish reasons, and retry and failure codes (messages redacted and shortened). A `network` section covers this plugin's connections to PackyCode's servers since it loaded, across sessions: the Node version, its connection settings (address family autoselection and how long each address gets) and which scheme each proxy variable names (never the proxy itself), then for each server the addresses it resolves to now, its requests, statuses, failures, cancellations and time to response headers, and for the 12 latest failures the stage (connect, request or mid-response), the time taken, the underlying error codes and how each tried address failed. It contains no conversation text, file paths or keys. Where copying is unavailable, the text is selected instead; press ⌘C or Ctrl+C.

## Security and scope

This is a community plugin, not affiliated with or endorsed by DeepSeek or PackyCode. Model requests go to the PackyCode host you configured. Keeping credentials out of browser responses does not mean inference is local. Claude sessions on `cc` keys are carried out by a local Claude Code CLI child process: the key reaches it only through its environment, and its tools (reading and writing files, running commands and so on) run directly on this device, outside DSH's sandbox; calls that need permission are decided by you or Auto review under the session's permission preset, and nothing asks under `danger-full-access`.

Keys stay in the local DSH credential file (`~/.dsh/.credentials.yaml`, owner-only as enforced by DSH). They are not written into settings, logs, or the transcript. Balance requests run only on the host, with a timeout and redirects refused.

Use [Issues](https://github.com/BaronCyrus/dsh-packycode-api/issues) for ordinary bugs; for a failing request, attach the text from the **Diagnostics** card. Never include a key, token, or credential-file contents. See [SECURITY.md](SECURITY.md).

## Local development

```sh
git clone https://github.com/BaronCyrus/dsh-packycode-api.git
cd dsh-packycode-api
pnpm install --frozen-lockfile
pnpm run check
```

`pnpm run check` runs every test, rebuilds, and writes a tarball under `.artifacts/`. `lib/` is a committed build; regenerate it with `pnpm run build` after editing `src/`, and do not hand-edit it.

`node scripts/live-check.mjs` checks the live gateway through the same route the plugin registers: balance and groups, one answer per HTTP model, a rotation rehearsal, and the failure classification, printing only the key's last four characters. `--with-search` runs one search per backend; the default run spends a small amount of quota.

`node scripts/install-check.mjs` diagnoses an installed plugin that never appears: it reads one profile, lists any host package shadowed by a leftover `node_modules` inside an installed package (with versions) plus the recovery steps, and exits 1 when it finds one. `--profile <name>`, `--home <dir>`, and `--json` are available.

Read [AGENTS.md](AGENTS.md) before agent-assisted changes or a release. Publishing is the [Publish workflow](.github/workflows/publish.yml), triggered by pushing a `v*` tag: it publishes to npm, then creates the GitHub Release from `docs/releases/v<version>.md` with the same tarball. Do not run `npm publish` locally.

## License

[MIT](LICENSE)

## Support the author

This plugin is free and open source, and tips are entirely optional. If it saved you some hassle using PackyCode in DSH, a tip helps keep it current with new models and new DSH releases.

<table align="center">
  <tr>
    <td align="center"><img src="docs/assets/sponsor-wechat.png" width="200" alt="WeChat tip code"><br><b>WeChat</b></td>
    <td align="center"><img src="docs/assets/sponsor-alipay.png" width="200" alt="Alipay payment code"><br><b>Alipay</b></td>
  </tr>
</table>

## Community and feedback

Scan the QR code with QQ to join the DSH PackyCode plugin community, share tips, report issues, and suggest improvements.

<p align="center">
  <img src="docs/assets/qq-group.jpeg" width="320" alt="QR code for the DSH PackyCode plugin QQ group">
</p>
