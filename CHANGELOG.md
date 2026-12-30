# Changelog

All notable changes to `pi-context-radar` are documented in this file.

## [0.1.0] - 2026-12-30

### Added
- Session-scoped local artifact archive (`tool_result`) recording SHA-256 fingerprints, byte/line counts, tool metadata, and verbatim untruncated text under `<sessionDir>/context-radar/<sessionId>/` with short handles (`art_001`, `art_002`, ...).
- Cross-turn silent context-drop and tool-output truncation radar (`context`, `session_before_compact`, `session_compact`, `session_compact_failed`, `session_tree`) detecting volume drops below the configurable threshold (default `60%` of previous turn without explicit user `/compact`) and cleared, vanished, or truncated tool results.
- Visible user alerts via `ctx.ui.setStatus` and `ctx.ui.notify`, plus an optional cache-friendly tail handle manifest injected only when context loss occurs so the model knows exact handle IDs to recall.
- `recall_artifact({ id, startLine?, endLine?, grep?, contextLines?, caseInsensitive? })` tool for verbatim line-numbered slices and regex search over archived tool outputs.
- `/radar` command with `status`, `list`, `show <id>`, `threshold <pct>`, `manifest <on|off>`, `clear`, and `help` subcommands plus argument completions.
