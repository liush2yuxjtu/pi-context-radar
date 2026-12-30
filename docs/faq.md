# Frequently Asked Questions — `pi-context-radar`

Detailed answers to common developer and search questions about **silent context degradation in coding agents**, **tool results cleared without notification**, **microcompact recall handles**, and how `pi-context-radar` works inside Pi Coding Agent.

---

## 1. What is silent context degradation in a coding agent?

**Silent context degradation** happens when a coding agent harness, proxy, or message builder removes or truncates earlier tool results mid-session without showing a warning or running an explicit user `/compact`.

In [`anthropics/claude-code#42542`](https://github.com/anthropics/claude-code/issues/42542) (+11 reactions, 30 comments), users documented three silent mechanisms (microcompact, cached microcompact, and session memory compact) where earlier tool results were quietly replaced with `[Old tool result content cleared]`. In [`cline/cline#13263`](https://github.com/cline/cline/issues/13263) (+11 reactions, 29 comments, updated 2026-12-24), users reported silent message-builder truncation (`run_commands` at 8,000 chars, `read_files` at 50,000 chars, and per-line `[line truncated]` at 2,000 chars).

The visible symptom is often mistaken for "the model got dumber": the agent begins fabricating stack traces, repeating commands it already ran, or editing code against stale assumptions because its earlier tool results silently disappeared.

---

## 2. How does `pi-context-radar` detect tool results cleared without notification?

`pi-context-radar` combines **two complementary detectors** on every turn via Pi's `context`, `session_before_compact`, `session_compact`, `session_compact_failed`, and `session_tree` hooks:

1. **Cross-turn volume drop detector** (inspired by `@ziyacivan`'s `< 60%` detector in `claude-code#42542`): compares the current turn's context footprint against the prior turn's baseline and fires when retained volume falls below your configured threshold (default **`60%`**, adjustable via `/radar threshold <pct>` from `5` to `99`) without an explicit user `/compact`.
2. **Per-artifact SHA-256 fingerprint diff**: compares every live tool result in the current message list against its locally archived SHA-256 hash and character count. Even if overall session size stayed above `60%`, `pi-context-radar` catches individual outputs that were **vanished** (removed from context), **cleared** (replaced with a short placeholder stub), or **truncated** (shrunk below `75%` of archived length).

---

## 3. Why aren't status-line banners or external transcript logs enough?

Two separate failure modes were identified in [`anthropics/claude-code#42542`](https://github.com/anthropics/claude-code/issues/42542) by `@m13v`:

- **Fading banners miss delayed damage (2026-09-28)**: *"the three-turn window has a timing problem: the notice fades before the damage shows. you only feel the drop when the agent later reaches back for a cleared file, often many turns on, and by then the status line is clean again."*
- **External logs are invisible to the model (2026-10-02)**: *"an external log fixes the audit trail, not the agent. once the result is cleared the model still can't see it, and exact-handle recall only works if it knows which handle to ask for, which is exactly what microcompact hides."*

`pi-context-radar` solves both:
1. It keeps a **persistent status-bar alert** (`ctx.ui.setStatus`) alongside `ctx.ui.notify` and a queryable `/radar status` / `/radar list` history.
2. It injects a **compact vanished-handle manifest** naming the exact short handles (`art_002`, `art_005`, `art_007`), tool name, line count, and loss reason — so the model knows *exactly which handle* to pass to `recall_artifact`.

---

## 4. What is a microcompact recall handle and how does `recall_artifact` work?

A **microcompact recall handle** is a short session-scoped ID (`art_001`, `art_002`, ...) assigned whenever `pi-context-radar` archives a substantial tool output (`>= 256` chars or `>= 8` lines) in `tool_result`.

When a handle vanishes or gets truncated, the model calls the registered `recall_artifact` tool:

```json
{
  "id": "art_002",
  "startLine": 250,
  "endLine": 280
}
```

Or filters the archived artifact with a regular expression before reading:

```json
{
  "id": "art_002",
  "grep": "AssertionError|invalid_grant",
  "contextLines": 2,
  "caseInsensitive": true
}
```

Each call returns exact 1-based line-numbered text straight from local disk, bounded to `200` lines by default (`2000` hard cap, `48 KiB` max bytes per call) with a `nextStartLine` pointer if more lines remain. Passing `id: "list"` enumerates all archived handles in the session, and `contextLines` supports `0–20` lines around each regex match. That prevents a single recall from re-flooding your context window.

---

## 5. Does `pi-context-radar` invalidate prompt caching or increase token spend?

No — it is designed to be **zero-overhead on normal turns and prefix-safe on drop turns**:

- **Zero injection when healthy**: When no silent drop or truncation occurs, `pi-context-radar` does not inject any messages into context.
- **Tail-only manifest on loss**: When a silent drop occurs, the compact vanished-handle manifest (capped at `20` handles) is appended strictly at the tail of the turn rather than modifying the system prompt or rewriting earlier messages. That preserves provider prompt-cache prefixes and local KV-cache reuse.
- **Opt-out toggle**: Run `/radar manifest off` at any time if you want pure observability + manual `/radar show <id>` without injecting handle manifests into model context.

---

## 6. How does `pi-context-radar` differ from `pi-diet` and `pi-lazy-compact`?

All three extensions touch Pi context management, but they solve different problems:

- **`pi-diet`** (0.1.13, 335 monthly downloads as of 2026-12-30): Proactively compacts *newly generated* oversized tool results into previews + spill files. It does **not** monitor cross-turn silent drops or detect when earlier tool outputs vanish from context.
- **`pi-lazy-compact`** (0.5.2): Explicitly replaces Pi's built-in LLM compaction with a zero-LLM full-session dump and `history_pull`. It deprecates Pi's default compaction workflow rather than acting as a non-invasive silent-drop radar.
- **`pi-context-radar`** (0.1.0): Works alongside your normal Pi setup without replacing native compaction. It tracks every substantial tool output with SHA-256 fingerprints across turns, catches unannounced volume drops (`< 60%` default) and silent per-output clearing/truncation, alerts you persistently, and gives the model exact vanished handles via `recall_artifact`.

---

## 7. Does `pi-context-radar` interfere with explicit `/compact`?

No. `pi-context-radar` listens to `session_before_compact` and `session_compact` so it knows when you intentionally ran `/compact`. Explicit manual compaction is recorded as `compacted` rather than firing a false-positive silent-drop alarm — while archived handles remain available on disk if you still want to inspect an exact pre-compaction log line with `/radar show <id>` or `recall_artifact`.

---

## 8. Where are archived artifacts stored, and is any data sent off-machine?

- **Location**: `<sessionDir>/context-radar/<sessionId>/` on your local disk.
- **Network traffic**: Zero. `pi-context-radar` makes no HTTP requests and has **0 runtime npm dependencies**.
- **Cleanup**: Run `/radar clear` inside any session to remove that session's archived handles and drop history.

---

## 9. What Pi version and Node.js version are required?

- **Pi Coding Agent**: `1.12+` (uses standard Pi extension hooks `tool_result`, `context`, `session_before_compact`, `session_compact`, `session_compact_failed`, `session_tree`, plus `pi.registerTool` and `pi.registerCommand`).
- **Node.js**: `>= 22.19.0`.
- **Host dependencies**: All `@earendil-works/pi-*` packages and `typebox` are declared strictly in `peerDependencies: "*"` so `pi install npm:pi-context-radar` loads cleanly with zero duplicate host-module warnings.

---

## 10. How can I test or verify that `pi-context-radar` is loaded?

1. Install:
   ```bash
   pi install npm:pi-context-radar
   ```
2. Inside Pi, run:
   ```text
   /radar status
   ```
3. You should see the active drop threshold (`60%` by default), manifest injection state (`on`), archived handle count, and current turn status. You can also test it in a single isolated run without modifying settings:
   ```bash
   pi -e npm:pi-context-radar
   ```
