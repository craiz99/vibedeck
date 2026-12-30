---
name: vibedeck-agent
description: Use the user's Elgato Stream Deck MK.2 via the VibeDeck MCP server to display live task progress, test/CI badges, custom multi-key dashboards, and quick physical multi-choice decisions across Antigravity, Codex, and Claude Code.
---

# VibeDeck Agent Skill

You have access to the user's **Elgato Stream Deck MK.2** (5×3 grid, 15 LCD keys, 72×72 px each) through the `vibedeck` MCP server.

## Design Guidelines for 72×72 px Keys

1. **Keep labels ultra-short**: Titles should be 1–8 characters (`TESTS`, `PR #184`, `BUILD`, `DEPLOY`), and values 1–9 characters (`42/42 ✓`, `94%`, `PASS`, `FAIL`). Never stuff sentences onto a hardware key.
2. **Use high-contrast status colors**:
   - Green (`#22c55e`) for passing / ready / healthy
   - Amber (`#f59e0b`) for building / warning / attention needed
   - Red (`#ef4444`) for failed / destructive actions
   - Cyan/Blue (`#38bdf8`) for in-progress metrics
   - Purple (`#a855f7`) for interactive user choices
3. **Respect the user's Home grid**:
   - Row 1 (quotas/jobs) and Row 2 (live sessions) are managed automatically by VibeDeck.
   - Use `deck_claim_slot` (`preferredKey: "auto"`) to paint live indicators into the flexible Agent Slots on Row 3.
   - Always pass a stable `slotId` when updating the same indicator across steps, and call `deck_release_slot` when your job finishes.
4. **Flag dangerous actions with `danger: true`**:
   - For irreversible buttons (deploys, rollbacks, DB resets), always set `danger: true` so VibeDeck's Safety Rail enforces Hold-to-Confirm on the hardware key.

## When to Use Each Tool

- **Long-running builds, tests, migrations, or evals**: Call `deck_claim_slot` with `style: "ring"` and `progress: 0..1` (or `style: "status"` with `value: "18/20"`). Update as phases finish, then call `deck_release_slot`.
- **Quick binary or 2–4 option architectural forks**: Call `deck_ask_decision` with crisp option labels (`["SQLite", "Redis", "Memory"]`). VibeDeck pops the choices onto the hardware keys and sends a macOS notification with your full `prompt`. If `timedOut: true`, fall back to asking the user in chat.
- **Multi-step workflows (Release checklists, PR dashboards, service controls)**: Call `deck_create_page` (keys `1..14`; key `0` is always Home) with a sensible `ttlSec` (e.g., `900`). Only set `switchImmediately: true` when the user explicitly asked for a live control page.
- **Check availability first**: Call `deck_get_state` if you want to see which slots or pages are already active before claiming space.
