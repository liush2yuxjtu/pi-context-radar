# Launch Kit — `pi-context-radar`

> **STATUS: DRAFTS ONLY — DO NOT AUTO-POST.**
> Every draft below requires explicit human review and approval before publishing, posting, or commenting on any external platform. Publish order prerequisite: merge `dist/viral-seo-geo` + `main`, verify clean-room `pi install`, publish `pi-context-radar` to npm, and create the public GitHub repository `https://github.com/liush2yuxjtu/pi-context-radar`.

## Verified Facts & Media Assets Checklist

- **npm package**: `pi-context-radar` (`pi install npm:pi-context-radar`)
- **GitHub repo**: `https://github.com/liush2yuxjtu/pi-context-radar`
- **Hero / OpenGraph image**: `./assets/preview.png` (`1280×640`, verified visually)
- **Primary evidence cited** (all metrics captured 2026-12-30):
  - `anthropics/claude-code#42542` (+11 reactions, 30 comments) — `@Sn3th`, `@ziyacivan`, `@m13v`
  - `cline/cline#13263` (+11 reactions, 29 comments, updated 2026-12-24) — `@rvnlord`, `@vixlima`, `@MetalKnight`
  - Pi npm audit (2026-12-30, 16,181 `pi-package` packages): `pi-diet` (335/mo) only compresses new oversized outputs; 0 Pi packages combined cross-turn silent context-drop detection with a vanished-handle recall index (`recall_artifact`).

---

## 1. X / Twitter

### Option A — Single Long-Form Launch Post (Attach `assets/preview.png`)

> Your coding agent didn't get dumber — its tool results silently vanished mid-session.
>
> In `claude-code#42542`, `@m13v` nailed why external logs don't fix silent microcompaction:
> "exact-handle recall only works if it knows which handle to ask for, which is exactly what microcompact hides."
>
> I shipped `pi-context-radar` (MIT, 0 deps) for Pi:
> - Archives substantial tool outputs locally (`art_001`, `art_002`, ...) with SHA-256 fingerprints
> - Alerts persistently when context drops `<60%` or outputs vanish/shrink without `/compact`
> - Appends a cache-friendly vanished-handle manifest so the model can call `recall_artifact(id, startLine, endLine, grep)` verbatim
>
> `pi install npm:pi-context-radar`
> https://github.com/liush2yuxjtu/pi-context-radar

### Option B — 4-Post Engineering Thread

**Post 1/4 (Attach `assets/preview.png`)**
> Your coding agent didn't get dumber — its tool results silently vanished mid-session.
>
> `pi-context-radar` catches silent context drops in Pi and gives your model exact-handle verbatim line recall (MIT, 0 deps, local).
>
> `pi install npm:pi-context-radar`

**Post 2/4**
> Two GitHub issues nailed the bug:
> - `claude-code#42542`: outputs silently replaced with `[Old tool result content cleared]` without `/compact`.
> - `cline#13263`: silent truncation of `run_commands`, `read_files`, and `[line truncated]` caps.
>
> Neither human nor model gets warned.

**Post 3/4**
> Two sharp comments in `#42542` drove the design:
> 1. `@ziyacivan` flagged drops below `60%` of the prior turn.
> 2. `@m13v` pointed out two deeper traps: short banners fade before delayed damage hits, and external logs fail because the model doesn't know *which handle* to ask for.

**Post 4/4**
> `pi-context-radar` hooks `tool_result` + `context`:
> - Archives outputs locally (`art_001`..)
> - Diffs volume (`<60%`) + SHA-256 across turns
> - Appends tail handle manifest on drop (cache-safe)
> - Adds `recall_artifact` + `/radar`
>
> https://github.com/liush2yuxjtu/pi-context-radar

---

## 2. Show HN

**Title** (78 chars):
`Show HN: pi-context-radar – Catch silent agent context drops with handle recall`

**URL**:
`https://github.com/liush2yuxjtu/pi-context-radar`

**First Comment (Author Context)**:
> Hi HN — I built `pi-context-radar`, a zero-dependency MIT extension for Pi Coding Agent (`pi install npm:pi-context-radar`) that detects unannounced mid-session context drops and gives the model exact-handle verbatim line recall.
>
> **Why I built it**
>
> A recurring failure mode in long agent sessions looks like "the model suddenly got dumber," when in reality earlier tool outputs were silently cleared or truncated between turns. Two GitHub issues documented this clearly:
> - `anthropics/claude-code#42542` (+11, 30 comments): tool results replaced with `[Old tool result content cleared]` with no compaction notice.
> - `cline/cline#13263` (+11, 29 comments): silent truncation of tool outputs and large files in the message builder.
>
> Two comments in `#42542` crystallised the design constraints:
> - `@ziyacivan` built a proxy status notice when request context drops below 60% of the previous turn.
> - `@m13v` noted that a 3-turn notice fades before the agent reaches back for the cleared file, and that an external transcript log still fails the agent because *"exact-handle recall only works if it knows which handle to ask for, which is exactly what microcompact hides."*
>
> **How it works**
>
> 1. On `tool_result`, outputs `>= 256` chars or `>= 8` lines are hashed (SHA-256) and written locally under `<sessionDir>/context-radar/<sessionId>/` with short IDs (`art_001`, `art_002`, ...). If Pi pre-truncated a huge result to a spill file, it archives the full original (up to 10 MiB).
> 2. On `context`, it diffs total volume (default `< 60%` threshold, configurable via `/radar threshold <pct>`) and per-artifact SHA-256 fingerprints against the prior turn, while ignoring explicit user `/compact` runs via `session_before_compact` / `session_compact`.
> 3. When silent loss occurs, it sets a persistent Pi status-line alert and appends a compact tail-only vanished-handle manifest (capped at 20 handles) — leaving earlier turns untouched so prompt-cache prefixes stay intact.
> 4. The model can call `recall_artifact({ id, startLine?, endLine?, grep?, contextLines?, caseInsensitive? })` to pull bounded verbatim slices (`200` lines default, `48 KiB` cap) straight from disk.
>
> **Trade-offs & open questions**
>
> - Currently Pi-specific (uses Pi's `tool_result`, `context`, and compaction hooks directly without a proxy).
> - Default shrink threshold is `< 75%` of archived chars and volume drop floor is `< 60%`; curious what false-positive / false-negative rates people see in heavy bash/test loops.
>
> Happy to hear feedback on the detection heuristics or handle manifest format.

---

## 3. Reddit — `r/ClaudeAI`

**Title**:
`Your coding agent didn't get dumber — its tool results silently vanished mid-session (open-source Pi extension + architecture notes from #42542)`

**Body**:
> If you've been following `anthropics/claude-code#42542` (silent context degradation where earlier tool results get replaced with `[Old tool result content cleared]` without `/compact`), two comments in that thread completely changed how I thought about fixing it:
>
> 1. `@ziyacivan` added a status-line alert whenever request context drops below 60% of the previous turn.
> 2. `@m13v` pointed out why neither temporary banners nor external logs solve the model-side bug: short banners disappear before the agent reaches back for the cleared output turns later, and *"an external log fixes the audit trail, not the agent. once the result is cleared the model still can't see it, and exact-handle recall only works if it knows which handle to ask for, which is exactly what microcompact hides."*
>
> Since Pi Coding Agent exposes `tool_result`, `context`, and compaction lifecycle hooks directly to extensions, I implemented that exact pattern as an open-source, zero-dependency, 100%-local Pi extension: **`pi-context-radar`**.
>
> What it does:
> - Archives every substantial tool output locally under `<sessionDir>/context-radar/<sessionId>/` with short handles (`art_001`, `art_002`, ...) and SHA-256 fingerprints.
> - Detects both cross-turn volume drops (`< 60%` default without explicit `/compact`) and individual vanished/cleared/shrunk outputs (`< 75%` of archived length).
> - Keeps a persistent status-bar warning instead of a fading toast, and appends a compact **tail-only** vanished-handle manifest so prompt-cache prefixes aren't busted.
> - Gives the model `recall_artifact({ id, startLine?, endLine?, grep? })` so it can pull exact verbatim lines instead of hallucinating.
>
> Install (if you use Pi):
> ```bash
> pi install npm:pi-context-radar
> ```
>
> Even if you stay on stock Claude Code, the pattern (local artifact archive + persistent drop indicator + tail-only vanished-handle manifest + bounded line/grep recall) is small enough to replicate in a proxy or MCP wrapper.
>
> Repo (MIT): https://github.com/liush2yuxjtu/pi-context-radar

---

## 4. Reddit — `r/LocalLLaMA`

**Title**:
`Built a zero-dependency, KV-cache-friendly silent context-drop radar + exact-handle artifact recall extension for Pi (inspired by claude-code#42542 & cline#13263)`

**Body**:
> Running coding agents against local servers (`llama-server`, vLLM, etc.) makes silent context truncation doubly painful:
> 1. As `@MetalKnight` and `@rvnlord` noted in `cline/cline#13263`, truncated file reads and command outputs force models to re-read files in chunks or hallucinate missing lines.
> 2. Naive "fixes" that rewrite earlier messages or bloat the system prompt blow up your KV-cache prefix and force expensive prompt re-evaluation.
>
> I built **`pi-context-radar`** (MIT, 0 runtime deps, 100% local disk) for Pi Coding Agent to handle silent mid-session context drops and tool-output truncation cleanly without touching earlier turns:
>
> - **Local Archive (`tool_result`)**: Every tool output `>= 256` chars or `>= 8` lines gets a SHA-256 hash and a short handle (`art_001`, `art_002`, ...) on local disk.
> - **Cross-Turn Radar (`context`)**: Diffs live context size (`< 60%` default threshold without explicit `/compact`) and per-artifact SHA-256 fingerprints across turns. Catches cleared stubs and silent `< 75%` shrink.
> - **Prefix-Safe Tail Manifest**: Injects zero tokens on healthy turns. Only when silent loss happens does it append a compact vanished-handle index at the *tail* of the conversation (max 20 handles), preserving KV-cache prefix reuse.
> - **Bounded Verbatim Recall**: The model calls `recall_artifact({ id, startLine?, endLine?, grep?, contextLines? })` capped at 200 lines / 48 KiB per call so a recall can't overflow smaller local context windows.
>
> Try it in Pi:
> ```bash
> pi install npm:pi-context-radar
> ```
>
> GitHub + FAQ: https://github.com/liush2yuxjtu/pi-context-radar

---

## 5. GitHub Release Notes (`v0.1.0`)

**Tag**: `v0.1.0`
**Title**: `v0.1.0 — Silent Context-Drop Radar & Exact-Handle Local Artifact Recall`

**Body**:
```markdown
![pi-context-radar preview](https://raw.githubusercontent.com/liush2yuxjtu/pi-context-radar/main/assets/preview.png)

> Your coding agent didn't get dumber — its tool results silently vanished mid-session. `pi-context-radar` catches every silent drop and gives your model exact-handle line recall.

### Install

```bash
pi install npm:pi-context-radar
```

### Highlights

- **Session-Scoped Local Artifact Archive (`tool_result`)**: Archives substantial tool outputs (`>= 256` chars or `>= 8` lines, following Pi spill files up to `10 MiB`) under `<sessionDir>/context-radar/<sessionId>/` with SHA-256 fingerprints and short handles (`art_001`, `art_002`, ...).
- **Cross-Turn Silent Drop & Truncation Radar**: Hooks `context`, `session_before_compact`, `session_compact`, `session_compact_failed`, and `session_tree` to detect unannounced volume drops (`< 60%` default without explicit `/compact`) and vanished, cleared, or silently shrunk (`< 75%`) tool results.
- **Persistent Alert + Cache-Friendly Tail Manifest**: Sets a persistent Pi status-line alert (`ctx.ui.setStatus`) + notification (`ctx.ui.notify`) and appends a compact vanished-handle manifest strictly at the tail only when loss occurs — preserving prompt-cache prefixes.
- **Exact-Handle Recall Tool**: Registers `recall_artifact({ id, startLine?, endLine?, grep?, contextLines?, caseInsensitive? })` with bounded pagination (`200` lines default, `48 KiB` cap).
- **`/radar` Command**: `status`, `list`, `show <id> [start] [end]`, `threshold <pct>`, `manifest <on|off>`, `clear`, and `help` with argument completions.
- **Zero Runtime Dependencies**: 100% local, Node `>= 22.19.0`, strict Pi 1.12+ `peerDependencies: "*"` hygiene.

### Acknowledgments

Built directly from the failure analyses and design insights documented by `@Sn3th`, `@ziyacivan`, and `@m13v` in [`anthropics/claude-code#42542`](https://github.com/anthropics/claude-code/issues/42542) and by `@rvnlord`, `@vixlima`, and `@MetalKnight` in [`cline/cline#13263`](https://github.com/cline/cline/issues/13263).
```

---

## 6. Value-First Engineering Issue Comments (Drafts Only — Explicit Disclosure)

> **Posting Guardrail**: These comments are strictly value-first technical contributions with explicit author disclosure. Do NOT post until human approval is granted and the repository is publicly live.

### Draft A — Comment for `anthropics/claude-code#42542`

```markdown
The exchange between @ziyacivan and @m13v above isolated the two exact design requirements needed to survive silent clearing without waiting on an upstream toggle:

1. **Detection persistence**: @ziyacivan's `< 60%` previous-turn volume check catches abrupt drops, and per-tool-result SHA-256 + length diffing catches individual cleared results even when total context stays above 60%. Keeping the indicator persistent (rather than expiring after 3 turns) avoids @m13v's delayed-damage blind spot.
2. **Model-visible vanished-handle manifest**: As @m13v noted, an external archive only fixes human auditing unless the model knows *which* handle disappeared. Injecting a tiny tail-only manifest solely on turns where archived hashes disappear (listing `handle | tool | lines | cleared/truncated`) lets the model fetch exact slices without mutating earlier turns or breaking the cached prefix.

Disclosure: I implemented this pattern as a zero-dependency local extension for Pi Coding Agent (`pi-context-radar`, MIT: https://github.com/liush2yuxjtu/pi-context-radar). Even for folks staying in Claude Code, the same 3-piece design (archive on tool result -> cross-turn hash/volume diff -> tail-only vanished-handle manifest + bounded `recall_artifact(id, startLine, endLine, grep)`) maps cleanly onto a local proxy like `reflex-router` or an MCP tool + hook pair.
```

### Draft B — Comment for `cline/cline#13263`

```markdown
One pattern that helps decouple context-window caps from silent data loss — including per-line caps like the 2,000-char `[line truncated]` behavior @vixlima hit — is keeping a local verbatim artifact store alongside the message list and surfacing short recall handles whenever an output is shrunk:

1. Hash and persist substantial tool outputs locally with short session handles (`art_001`, `art_002`, ...) before message-builder truncation runs.
2. Compare live message-builder text against the archived SHA-256 / char length on each turn; when an output shrinks below a ratio (e.g. `< 75%`) or disappears, emit a persistent notice and append a compact tail manifest naming the affected handles and original line counts.
3. Expose a bounded recall tool (`recall_artifact({ id, startLine, endLine, grep, contextLines })`, e.g. capped at 200 lines / 48 KiB per call) so the model can pull exact original lines on demand instead of guessing around placeholder markers or forcing manual file splitting.

Disclosure: I built a zero-dependency MIT implementation of this radar + exact-handle recall loop for Pi Coding Agent (`pi-context-radar`: https://github.com/liush2yuxjtu/pi-context-radar). Sharing the architecture here in case it is useful for anyone prototyping a configurable truncation / artifact-recall layer for Cline's Message Builder.
```
