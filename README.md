# AegisFlux Harness UI

Track Claude Code, Codex CLI and Qoder CLI in one local console. Filter DeepSeek sessions across hosts, follow a tool call to its result and inspect the source records behind a failure.

![Trace dashboard with synthetic sessions](docs/screenshots/traces.png)

## Start locally

```bash
npm ci
npm run build       # builds the web client once
npm start           # prints a link with a one-time token; open it
```

Use Node 22.18 or newer. Open the one-time link printed in your terminal. The server listens on `127.0.0.1:4317` and keeps a private SQLite index in `~/.aegis`. The first start after upgrading rebuilds derived data while preserving triage, integrity alerts and activity history.

### Transcript sources

| Host | Default source | Override |
|---|---|---|
| Claude Code | `~/.claude/projects/<project>/*.jsonl` and subagents | `--claude-home` |
| Codex CLI | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and `archived_sessions` | `--codex-home` or `CODEX_HOME` |
| Qoder CLI | `~/.qoder/projects/<project>/*.jsonl` and subagents | `--qoder-home` or `QODER_CONFIG_DIR` |

Use `npm start -- --codex-home /path/to/codex --qoder-home /path/to/qoder` for custom homes. Keep the state directory outside the agent homes. No CLI, API key, network collector or plugin installation is required to read existing history. An ephemeral run that writes no transcript cannot appear here.

The DeepSeek launcher from Harness PR #34 runs Claude or Codex with a DeepSeek model. The console recognizes DeepSeek model IDs and the Codex provider marker `aegisops_deepseek`. The DeepSeek card represents sessions with this evidence. It overlaps the host cards. Counts include the full session, even when a model changes. Use **Cost → Model** to isolate usage per model. There is no standalone DeepSeek log directory to configure.

### Investigate a trace

1. Pick a source and time range in **Traces**. The range selects sessions by last activity. The bars bin those timestamps, scaled to each card's peak. Search by prompt, reply, command, session ID or exact indexed call ID.
2. Open a session and select **Issues only** to find errors, blocks or denials. Use **Latest first** to follow new activity. Changes arrive through file watchers and server-sent events with a 15-second fallback scan.
3. Expand a bar to inspect a command, duration and source lines. Tool spans run from call to result. Hook and turn spans use reported durations. A marker represents an event with no measured interval. Model records show input, output and cache counts. Codex turns include time to first token when recorded.
4. Switch to **Replay**, **Path** or **Tape** for conversation context. Use **Export JSON** for a masked snapshot of the first 10,000 events in the whole session. The `more` flag indicates truncation. The authenticated endpoint `/api/sessions/<encoded-id>/trace?limit=1000&offset=10000` can retrieve later pages.

![Waterfall with a synthetic failed command](docs/screenshots/waterfall.png)

| View | Answers |
|---|---|
| **Traces** | Per-host and DeepSeek session activity, waterfall timing, errors, model usage, thread links and JSON export. |
| **Now** | Traffic and recent activity across hosts. Only Claude Code exposes the local process registry used for the running board. |
| **Sessions** | Every session, searchable by what was said or run, under a calendar of spend per day; each row carries the shape of its session (prompts, tool calls, failures, in order). Each opens as a replay (step through it and watch which part of the harness every row touched, with running cost and context), as its path (the instruction files, hooks, skills, permission decisions, subagents and MCP servers it went through, in order) or as a tape: prompts, replies and tool calls in order, every call paired with its result, duration, outcome and how it was allowed. |
| **Audit** | Findings drawn day by day; a map of the folders and files the agent read and changed most; a ledger of every command, file write, fetch, MCP call and subagent dispatch; risk findings with triage; tamper evidence; CSV and JSON Lines export; a log of what was done through the console. |
| **Cost** | Spend flowing from projects through models to the main thread and each kind of subagent; spend and tokens by model, host, project, skill, plugin or agent type, with the share of input served from cache. |
| **Ops** | Hook events drawn as gates along the life of a session, with what did not pass at each; reliability of hooks, tools, MCP servers and the API; Claude configuration on disk; doctor checks. |
| **Run** | Launch and stop Claude Code headless runs. Off unless started with `npm run start:control`. |

Keyboard: `Ctrl K` palette and search, `g` then `t n s a c o r` to jump, `/` to filter, `j` `k` `Enter` over rows, `Esc` to close.

## What it is built on

The indexer reads completed JSONL lines. Codex and Qoder session IDs are prefixed with `codex:` and `qoder:` to preserve Claude links and isolate host records. Raw evidence stays in the source file. Codex child threads link to their parent when the rollout records a parent thread ID.

- Codex messages and calls come from `response_item`. Native usage and mirrored token-count updates are deduplicated by cumulative thread totals. Cached tokens are subtracted from total input. Shell failures use recorded status or recognizable exit-code text. Patch tracking covers the first 1,000 distinct file headers, including move destinations.
- Claude and Qoder messages use assistant content blocks and paired tool results. Qoder denials can come from per-result metadata. Missing outcomes stay unresolved. A session that branches may include historical events from other branches.
- Claude can repeat token usage on every content block of one API response. Aegis counts usage once per response id, with the last record winning. Summing lines roughly doubles the figure.
- Prices come from the table the harness itself caches (`additionalModelCostsCache` in `~/.claude.json`), with separate rates for input, output, cache read and the two cache-write lifetimes. Nothing is hard-coded. A model with no price is shown as unpriced and counted, never guessed.
- Where the transcript carries the harness's own running cost, it is shown beside the estimate. Use `--config` to supply a separate JSON price table with the same format for additional models.

**Every row is evidence.** Each timeline item, ledger row and finding carries the transcript file and line it came from and opens the raw record.

**The index is a cache.** It holds derived facts and pointers; timelines and records are read from the transcript on demand. Deleting `~/.aegis` also removes triage notes, acknowledgements and audit history.

**Unknown is shown as unknown.** The transcript format is not a published contract. Record types Aegis does not know are counted and listed in Ops, so a change in the harness is visible instead of silent. A tool call with no result is shown as "no result", not as "awaiting approval", because the transcript cannot tell the two apart.

## Trust

- Loopback only. Every request needs the per-start token (exchanged once for an HttpOnly, SameSite=Strict cookie), a loopback `Host`, and for anything that changes state the same `Origin` plus a custom header. No CORS. A strict content security policy; the client loads nothing from a remote host.
- Read-only towards the harness. Transcripts are opened read-only and selected only through ids resolved by the index; symbolic links out of the configured transcript roots are never followed.
- Secrets are masked before anything is stored or shown: private keys, cloud and vendor tokens, JWTs, bearer values, credentials in URLs, and values under credential-like names. Tool output is never copied into the index. One record at a time can be revealed, after a confirmation, and each reveal is logged. Masking is by pattern and cannot be complete; the export dialog says so.
- A transcript should only grow. Aegis alerts when an indexed transcript is truncated or rewritten, and can re-hash every transcript on request.
- Control mode is a start-time switch. Without it the run routes do not exist. With it, a run is `claude -p` started without a shell, in a project the index already knows, with the prompt on standard input and a permission mode from a list that has no bypass mode.

Transcripts can hold source code, credentials and personal data pasted during work. Aegis keeps derived copies of prompts, replies and commands (masked) in `~/.aegis`, readable only by you. Treat that directory and any export with the care the transcripts themselves need.

## Risk rules

Sixteen built-in rules flag tool calls: recursive forced deletes of root-like paths, forced pushes, discarded history, skipped verification, downloads piped into a shell, privilege escalation, world-writable modes, credential-store reads, environment dumps, verification switched off, uploads to remote hosts, destructive infrastructure and database commands, publishing, writes outside the session's project, and sessions run with permission checks bypassed. The matcher reads shell quoting and here-documents: the text of a commit message or of a file being written is not a command, while a here-document fed to a shell or a database client is. The Audit view lists every rule with what it fires on.

## Development

```bash
npm test            # server tests through the HTTP API against synthetic agent homes
npm run typecheck
npm run dev         # client dev server on :5173, proxying /api to a running Aegis
```

Options: `bin/aegis --help`. The server (`server/src`) is TypeScript run directly by Node with no package dependency; it uses Node's bundled SQLite with full-text search. The client (`web/src`) is React, built by Vite, with hand-drawn SVG charts.

The original Claude console specification is in `docs/specs/harness-console/`. The multi-host contract is exercised by `server/test/traces.test.ts`. This console covers local CLI transcripts. OpenTelemetry ingestion, remote machines, IDE-only histories and interactive approvals are outside that contract.
