# Changelog

## Unreleased

- Preview scoped rollbacks and optionally bind an apply or rollback to a reviewed plan ID.

- Refuse native writes into selected or recorded Skill source trees, including scoped publication and recovery.
- Check target overlap against existing and pending ownership, including scoped operations and portable case/Unicode aliases; protect manager-state aliases.
- Build each native config plan from one snapshot so concurrent edit/revert cannot create an internally inconsistent pending transaction.
- Reject Windows drive and backslash UNC client path overrides on POSIX hosts before writing settings or ownership receipts.
- Preflight every recovery target before resuming writes; retain per-write concurrency checks.
- Reject ownership changes without corresponding operations, invalid existing-entry changes and no-op ownership claims.
- Reject client/resource filters for whole-transaction recovery instead of silently ignoring them.
- Allow an explicit apply to restore a removed managed MCP entry without stranding a pending transaction; leave unselected entries alone.
- Keep trial test receipts and client settings in a synthetic home; document recovery failures and non-atomic manual upgrades.
- Add an isolated `trial` command that exercises the real publisher, conflict refusal, rollback and recovery without touching a client home or invoking models.
- Add bilingual first-trial guidance and a shareable report with no paths or configuration content.
- Separate file checks from actual client discovery in compatibility feedback.

## 0.1.0 — 2026-10-18

Initial public release.

- One local manifest selects Skills and MCP servers per client.
- `init`, `select`, `plan`, `apply`, `doctor`, `rollback`, `recover`, `clients`, `resources`, and `--version` commands.
- Copy-based Skill publication without symlink or administrator requirements.
- Key-level JSON/JSONC edits, marked TOML/YAML blocks, conflict refusal, and unrelated-setting preservation.
- Transaction receipts, backups, concurrency checks, and explicit recovery.
- Eleven adapters: Claude Code, Codex, Qoder / Qoder CN, Gemini, WorkBuddy, MiniMax, Trae CN, Antigravity, DSH, and ZCode.
- Claude Code uses user scope only: `~/.claude.json` and `~/.claude/skills`; project-level settings are untouched.
- `rollback --resource <name>` removes one resource across clients; `rollback --client` keeps the per-client form.
- Four reviewed third-party Skills with licenses, provenance, and content hashes.
- Seven optional MCP definitions with per-user official authentication.
- English-first README, Chinese README, a three-client quickstart, and a design comparison.
- Terminal demo and social-preview assets.
- Issue forms for bugs, client compatibility reports, and feature requests; pull-request checklist.
- CI on macOS, Windows, and Linux with Node.js 22 and 24.
