<p align="left">
  <img src="./assets/icon.svg" width="52" height="52" alt="pi-context-radar icon" align="left" hspace="14" />
  <strong>pi-context-radar</strong><br/>
  Silent Context-Drop Radar &amp; Exact-Handle Local Artifact Recall for Pi Coding Agent
</p>

<br clear="left" />

[![npm package](https://img.shields.io/badge/npm-pi--context--radar-CB3837?logo=npm&logoColor=white)](https://www.npmjs.com/package/pi-context-radar)
[![Pi Extension](https://img.shields.io/badge/Pi-1.12%2B%20Extension-4F46E5)](https://pi.dev/packages)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-10B981)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-3B82F6)](./LICENSE)

> **Your coding agent didn't get dumber — its tool results silently vanished mid-session. `pi-context-radar` catches every silent drop and gives your model exact-handle line recall.**

## Install in 3 Seconds

```bash
pi install npm:pi-context-radar
```

Try it for one session without touching your Pi config:

```bash
pi -e npm:pi-context-radar
```

Install scoped to a single repository (`.pi/settings.json`):

```bash
pi install --local npm:pi-context-radar
```

![pi-context-radar preview](./assets/preview.png)

---

## Why This Exists (Verified Community Evidence)

In long coding-agent sessions, tool outputs disappear or shrink silently between turns — through background microcompaction, cached microcompact rewrites, proxy trimming, or hard message-builder caps. Neither the developer nor the model sees a warning, so the agent starts reasoning over placeholder stubs and hallucinating file contents it read 15 turns ago.

This failure mode is documented across two high-signal open GitHub issues:

### 1. Silent Context Degradation & Hidden Handles (`anthropics/claude-code#42542`)

Tracked in [`anthropics/claude-code#42542`](https://github.com/anthropics/claude-code/issues/42542) (+11 reactions, 30 comments):

> "Since ~v2.1.89/2.1.90, tool result content from earlier in a session is being silently replaced with `[Old tool result content cleared]`. No compaction notification is shown. No `/compact` was triggered. The agent and user have no indication this is happening."
> — **`@Sn3th`**, issue author

> "For anyone who wants to at least see when this happens: I added a context-drop notice to the status line of reflex-router, a local proxy I maintain that runs in front of Claude Code. When a main-chat request's context is below 60% of the previous request's and at least 20k tokens smaller, the status line shows `Context: compacted 183k→41k` for that turn and the next two."
> — **`@ziyacivan`**

And **`@m13v`** pinpointed the exact two reasons why naive banners and external audit logs still fail the agent:

> "the three-turn window has a timing problem: the notice fades before the damage shows. you only feel the drop when the agent later reaches back for a cleared file, often many turns on, and by then the status line is clean again."
> — **`@m13v`** (2026-09-28)

> "an external log fixes the audit trail, not the agent. once the result is cleared the model still can't see it, and exact-handle recall only works if it knows which handle to ask for, which is exactly what microcompact hides."
> — **`@m13v`** (2026-10-02)

### 2. Silent Tool-Output & File Truncation (`cline/cline#13263`)

Tracked in [`cline/cline#13263`](https://github.com/cline/cline/issues/13263) (+11 reactions, 29 comments, updated 2026-12-24):

> "Cline's Message Builder silently truncates the conversation context it sends to the LLM. This is a data-integrity bug: the model receives placeholder markers where full content should be, which breaks everyday workflows"
> — **`@rvnlord`**, issue author

> "One more case for the per-line cap (`read_files` cuts every line at 2,000 characters with `[line truncated]`)"
> — **`@vixlima`** (2026-12-19)

### 3. Verified Supply Gap in the Pi Ecosystem

In an audit of **16,181 `pi-package` packages** on npm (2026-12-30), existing context utilities only compress *new* oversized tool outputs (`pi-diet`, 335 monthly downloads) or replace Pi's built-in compaction mechanism wholesale (`pi-lazy-compact`). **Zero** Pi packages detected cross-turn silent context drops *and* injected a vanished-handle recall index so the model knows the exact handle to request back.

`pi-context-radar` closes both halves of the problem directly inside Pi.

---

## How `pi-context-radar` Works

```text
  tool_result hook               context / session_compact hooks            recall_artifact tool
  ────────────────               ───────────────────────────────            ────────────────────
  Archive full text              Diff current context vs prev turn          Model calls:
  + SHA-256 fingerprint   ───▶   • Drop < 60% without /compact?     ───▶    recall_artifact({
  + line/byte counts             • Archived tool result cleared or            id: "art_002",
  Assign short handle              shrunk (< 75% of original)?                startLine: 250,
  (art_001, art_002, ...)        Emit persistent status + notify              endLine: 280
                                 Append compact tail handle manifest        }) → verbatim lines
```

1. **Local Verbatim Archive (`tool_result`)**: Every substantial tool result (`>= 256` chars or `>= 8` lines) is hashed (SHA-256) and stored locally under `<sessionDir>/context-radar/<sessionId>/` with a short deterministic handle (`art_001`, `art_002`, ...). If Pi pre-truncated a huge output and wrote a spill file, `pi-context-radar` preserves the full original file (up to 10 MiB).
2. **Cross-Turn Silent Drop & Truncation Radar (`context`, `session_before_compact`, `session_compact`, `session_compact_failed`, `session_tree`)**: On every turn, the extension compares the live context footprint and per-tool-result SHA-256 fingerprints against the prior turn and local archive. Explicit user `/compact` runs are distinguished from unannounced drops, proxy trims, microcompaction, and silent truncation (`< 60%` default volume floor or `< 75%` per-output shrink).
3. **Persistent Alert + Cache-Friendly Tail Manifest**: Unlike a transient 3-turn banner, the radar keeps a persistent Pi status-line alert (`ctx.ui.setStatus`) and triggers `ctx.ui.notify`. When silent loss occurs, it appends a compact, tail-only vanished-handle manifest listing the exact affected handles (`art_002`, tool name, summary, line count, loss reason) without mutating earlier messages — preserving your prompt-cache prefix.
4. **Exact-Handle Verbatim Recall (`recall_artifact`)**: Because the model now sees *which* handle vanished, it can fetch exact line ranges (`startLine`, `endLine`) or regex matches (`grep`, `contextLines`, `caseInsensitive`) directly from disk, bounded safely (`200` lines default, `48 KiB` max per call) with pagination (`nextStartLine`).

---

## Comparison

| Capability | `pi-context-radar` | `pi-diet` | `pi-lazy-compact` | Stock (Pi / Claude Code / Cline) |
|---|---|---|---|---|
| **Cross-turn silent context-drop alert (`< 60%` default)** | Yes (persistent status + notify) | No | No | No |
| **Per-output SHA-256 vanish / silent-truncation detection** | Yes (cleared, vanished, shrunk) | No | No | No |
| **Local verbatim archive of tool results** | Yes (`art_001` handles on disk) | New oversized outputs only | Full-session dump on compact | No unified handle store |
| **Model-visible vanished-handle recall manifest** | Yes (tail-only, injected on drop) | Previews new spills only | Replaces compaction summary | No |
| **Exact line-range & regex recall tool** | Yes (`recall_artifact`) | File path read | Yes (`history_pull`) | No |
| **Keeps native Pi compaction & workflow intact** | Yes | Yes | No (deprecates default compaction) | Yes |
| **Prompt-cache friendly (never rewrites earlier turns)** | Yes | Yes | Resets on compact | N/A |
| **Runtime npm dependencies** | **0** | Runtime deps | Runtime deps | Built-in |

---

## Usage

### `/radar` Slash Command

Inspect context integrity, browse archived handles, tune sensitivity, or toggle manifest injection at any time:

| Command | Action |
|---|---|
| `/radar status` | Show current turn footprint, threshold (`60%` default), manifest mode, archived count, and recent silent-drop events. |
| `/radar list` | List session artifact handles (`art_001`, `art_002`, ...) with tool name, line count, SHA-256 prefix, and live/vanished/truncated status. |
| `/radar show <id> [start] [end]` | Inspect verbatim lines of an archived handle (defaults to lines `1–40`, e.g., `/radar show art_002 250 280`). |
| `/radar threshold <pct>` | Set the silent volume-drop alert threshold between `5` and `99` (default: `60`). |
| `/radar manifest <on\|off>` | Toggle automatic injection of the tail-only vanished-handle manifest when silent drops occur (default: `on`). |
| `/radar clear` | Clear archived artifacts and drop history for the current session. |
| `/radar help` | Print concise command usage in the Pi TUI. |

### `recall_artifact` Tool (Model-Callable)

When a silent drop occurs, `pi-context-radar` appends a compact tail manifest so the model knows the exact handles to inspect:

```text
[context-radar] Silent context loss detected (-47% · 3 tool outputs affected without /compact).
Call recall_artifact({ id, startLine?, endLine?, grep? }) to read exact verbatim lines:
- art_002 | bash("pnpm test --filter auth") | 412 lines | sha256:9c4e..a1b | CLEARED
- art_005 | read("src/oauth/refresh.ts")    | 298 lines | sha256:3f81..09d | CLEARED
- art_007 | grep("invalid_grant", "src/")   | 184 lines | sha256:7d02..e4f | TRUNCATED (-82%)
```

#### Recall an Exact Line Range

```json
{
  "id": "art_002",
  "startLine": 250,
  "endLine": 280
}
```

Returns verbatim line-numbered output directly from the local archive:

```text
[Artifact art_002] bash("pnpm test --filter auth") | 412 lines (18.4 KB, sha256:9c4e7b801a1b) | lines 250-280
250| FAIL src/auth/token-refresh.test.ts > stops retry loop on invalid_grant
251|   AssertionError: expected refreshAttempts (14) to equal 1
252|     at OAuthSession.refresh (src/oauth/refresh.ts:164:11)
...
280| Test Files  1 failed (1) | Tests  1 failed | 18 passed (19)
```

#### Search Inside a Vanished Artifact with Regex (`grep`)

```json
{
  "id": "art_005",
  "grep": "invalid_grant|refreshToken",
  "contextLines": 3,
  "caseInsensitive": true
}
```

| Parameter | Type | Default | Description |
|---|---|---|---|
| `id` | `string` | required | Short artifact handle (e.g., `art_002`), or `"list"` to list all archived handles. |
| `startLine` | `number` | `1` | 1-based inclusive starting line number. |
| `endLine` | `number` | `startLine + 199` | 1-based inclusive ending line number (capped at `2000` lines or `48 KiB` per call). |
| `grep` | `string` | — | Regular expression filter over archived lines (or within `startLine..endLine`). |
| `contextLines` | `number` | `0` | Surrounding lines (`0–20`) to include before and after each regex match. |
| `caseInsensitive` | `boolean` | `false` | Perform case-insensitive regex matching. |

---

## Privacy, Storage & Pi Package Hygiene

- **100% Local**: Artifacts are stored purely on local disk under `<sessionDir>/context-radar/<sessionId>/`. Nothing is uploaded, proxied, or sent to any external service.
- **Zero Runtime Dependencies**: Uses only Node.js built-ins (`node >= 22.19.0`).
- **Strict Pi 1.12+ Host Hygiene**: Host-provided packages (`@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`) are declared strictly in `peerDependencies: "*"` — never bundled in `dependencies` — so `pi install` loads cleanly with zero host-dependency warnings.

---

## Frequently Asked Questions (SEO & GEO)

### What causes silent context degradation in a coding agent?

**Silent context degradation in a coding agent** happens when earlier tool outputs (file reads, test logs, grep results) are stripped, replaced with stubs like `[Old tool result content cleared]`, or truncated mid-session without triggering an explicit user compaction event. As documented in [`anthropics/claude-code#42542`](https://github.com/anthropics/claude-code/issues/42542) and [`cline/cline#13263`](https://github.com/cline/cline/issues/13263), the model receives incomplete history while believing it still remembers the full output, leading to confident hallucinations and broken edits.

### How do I detect when tool results are cleared without notification?

`pi-context-radar` detects **tool results cleared without notification** by combining two checks on every Pi turn: (1) a cross-turn context volume check that alerts whenever total context drops below a configurable threshold (default `60%` of the previous turn) outside an explicit `/compact`, and (2) per-artifact SHA-256 fingerprint diffing that catches individual tool outputs that vanished, were replaced by placeholders, or shrank below `75%` of their archived size. Alerts persist in Pi's status bar instead of fading after a few turns.

### What is a microcompact recall handle, and why aren't external logs enough?

A **microcompact recall handle** is a compact, stable identifier (`art_001`, `art_002`, ...) paired with the tool name, line count, and summary that is exposed to the model *after* silent clearing occurs. As `@m13v` explained in `claude-code#42542`, writing an external log only helps humans audit failures after the fact — the model still cannot recover lost details unless it knows *which handle* to request. `pi-context-radar` injects a tail-only vanished-handle manifest on drop so the model can immediately call `recall_artifact({ id, startLine, endLine, grep })` to restore exact verbatim lines.

### Does `pi-context-radar` break prompt caching?

No. When no silent drop occurs, `pi-context-radar` injects zero extra messages. When silent loss is detected, it appends a compact manifest strictly at the tail of the message sequence (capped at 20 handles) without rewriting earlier turns or mutating the system prompt prefix. You can also turn manifest injection off anytime with `/radar manifest off` while keeping the local archive and status radar active.

See [docs/faq.md](./docs/faq.md) for the complete technical FAQ and [llms.txt](./llms.txt) for machine-readable documentation.

---

## License

[MIT](./LICENSE)
