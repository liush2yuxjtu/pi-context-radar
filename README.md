<img src="assets/icon.svg" width="64" height="64" alt="">

# pi-context-radar

Silent context-drop & microcompact radar with exact-handle local artifact recall for [Pi Coding Agent](https://pi.dev) (Pi 1.12.0+).

## Why this exists

Long coding-agent sessions suffer from two silent failure modes documented in [`anthropics/claude-code#42542`](https://github.com/anthropics/claude-code/issues/42542) and [`cline/cline#13263`](https://github.com/cline/cline/issues/13263):

1. **Silent context clearing / microcompaction**: Prior tool outputs disappear or get rewritten to stub placeholders mid-session without notice, leaving the model blind to what vanished and unable to request exact handles (`@m13v`: *"exact-handle recall only works if it knows which handle to ask for"*).
2. **Silent tool-output truncation**: Large command or file outputs get chopped mid-context while later turns continue as if nothing was lost.

`pi-context-radar` solves both without bloating prompt caches on healthy turns:

- **Session-Scoped Artifact Archive (`tool_result`)**: Archives substantial tool outputs verbatim under `<sessionDir>/context-radar/<sessionId>/` with SHA-256 fingerprints, byte/line counts, tool metadata, and short handles (`art_001`, `art_002`, ...).
- **Cross-Turn Silent Drop & Truncation Radar (`context`, `session_before_compact`, `session_compact`)**: Tracks turn-over-turn context size and live `toolResult` SHA-256 fingerprints. Alerts via `ctx.ui.setStatus` and `ctx.ui.notify` whenever context drops below your threshold (default `< 60%` of the previous turn without explicit user `/compact`) or any archived tool output vanishes, is cleared, or shrinks.
- **Cache-Friendly Handle Manifest**: Leaves `event.messages` untouched on healthy turns (zero prompt-cache churn). Only when context loss is detected does it append one compact tail manifest listing the exact vanished/truncated handles so the model can recall verbatim lines instead of guessing.
- **Exact-Handle Recall Tool (`recall_artifact`)**: Lets the model fetch exact 1-based line slices (`startLine`, `endLine`) or regex matches (`grep`, `contextLines`, `caseInsensitive`) from any archived handle.

## Install

```bash
pi install npm:pi-context-radar
```

Or try it for one session:

```bash
pi -e npm:pi-context-radar
```

## Tool: `recall_artifact`

Registered automatically for the LLM:

```ts
recall_artifact({
  id: "art_001",        // or "list" to inspect all archived handles
  startLine: 250,       // optional 1-based inclusive start line
  endLine: 280,         // optional 1-based inclusive end line
  grep: "ERROR|FAIL",   // optional regex filter (can combine with startLine/endLine)
  contextLines: 2,      // optional surrounding lines around each grep match (0-20)
  caseInsensitive: true // optional case-insensitive regex flag
})
```

## Command: `/radar`

| Command | Description |
|---|---|
| `/radar` or `/radar status` | Show drop threshold, archive path, turn metrics, and affected handles |
| `/radar list` | List all archived tool outputs with status (`live`, `vanished`, `cleared`, `truncated`, `compacted`), lines, bytes, and SHA-256 prefix |
| `/radar show <id> [start] [end]` | Display verbatim line-numbered slices of an archived artifact |
| `/radar threshold <pct>` | Set the silent context-drop alert threshold (default `60`, range `5`-`99`) |
| `/radar manifest <on\|off>` | Toggle tail handle-manifest injection when context loss occurs (default `on`) |
| `/radar clear` | Remove archived artifacts for the current session and reset radar alerts |
| `/radar help` | Print command usage |

## Development & Verification

Zero external runtime npm dependencies. Host packages (`@earendil-works/pi-*`, `typebox`) are declared strictly under `peerDependencies: "*"`.

```bash
npm test
```

## License

MIT — see [LICENSE](LICENSE).
