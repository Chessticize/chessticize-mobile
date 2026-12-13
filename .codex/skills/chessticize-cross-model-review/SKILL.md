---
name: chessticize-cross-model-review
description: Run an independent, read-only adversarial PR review using a different model family via Paseo (e.g., Codex GPT-6.3-Astra reviewing work authored by Gemini/Claude, or vice versa) with structured two-round closure and durable PR review checkpoints before merging.
---

# Chessticize Cross-Model Independent Review

An author model naturally rationalizes its own shortcuts, approximation scripts, and edge-case omissions. Running a **read-only adversarial review from a different model family** before merging catches real statistical, compatibility, and test-coverage defects that self-review misses.

This skill operationalizes the review checkpoint contract in [PR workflow](../../../docs/agents/pr-workflow.md) using the Paseo advisor workflow.

## When To Run

Run before merging when a PR:
- Changes chess domain algorithms, difficulty/calibration logic, or empirical evaluation reports (paired with [chessticize-chess-domain-eval](../chessticize-chess-domain-eval/SKILL.md)).
- Modifies sync/storage schemas, native engine bridges, supply-chain/dependency overrides, or security alert dismissals.
- Is explicitly requested by the user for a second opinion (e.g., "let Astra 6.3 review this").

**Skip** for trivial typo/copy tweaks or mechanical formatting PRs with zero semantic risk.

## Core Rules

1. **Contrast model families**: Pick an available reviewer from a different model family than the author. Discover exact provider/model IDs via Paseo (`list_profiles` → `list_providers` / `list_models` → `inspect_provider`); never guess model IDs.
   - Example: when authored by Gemini/Claude, prefer `codex/gpt-6.3-astra` with `thinkingOptionId: "high"` (and `modeId: "auto"`).
2. **Strict read-only isolation**: Every review prompt MUST end with:
   ```text
   This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code. Do NOT switch git branches or run destructive git commands.
   ```
3. **Primary-source briefing (no hand-waving)**: Give the reviewer zero-ambiguity pointers so it verifies primary artifacts directly rather than trusting the author's summary:
   - Exact 40-character `base..head` commit SHAs (`git diff <base>..<head>`).
   - PR number (`gh pr view <num>`) and modified file paths.
   - Paths to raw benchmark/evidence files (e.g., `/tmp/<task>/ab-report.json`, scripts) while they still exist on disk.
   - Explicit list of risk areas to probe (API surface compatibility of overridden deps, exact boundary values, fallback source parity, missing regression paths).
   - Explicit ask: return `Verdict: pass` or `Verdict: changes_requested` with prioritized findings (P1/P2) and concrete reasoning.

## Workflow (Two-Round Closure)

```text
1. Push PR branch & confirm local checks / CI are running or green
2. Launch independent Paseo reviewer (`[Advisor] Review PR #<num> (<topic>)`) with exact base..head SHAs
3. Approve safe read-only permission prompts (e.g., `gh api`, `gh pr view`) if Codex sandbox asks
4. Receive verdict:
   - If `changes_requested`:
       a. Address every valid P1/P2 finding with real code/data/test fixes (never paper over)
       b. Push follow-up commit and update PR body/evidence
       c. Prompt the SAME reviewer via `send_agent_prompt` to verify the follow-up (`old_head..new_head`)
          against the full PR change set (`merge_base..new_head`) — note that a `changes_requested` head
          is NOT a passing checkpoint, so the first passing verdict still establishes a `Review-Mode: full`
          baseline anchored at the PR merge base
   - If `pass`:
       a. Post durable review checkpoint comment on the PR per docs/agents/pr-workflow.md
       b. Archive the advisor agent (`archive_agent`) so Paseo stays tidy
       c. Proceed with merge once required CI checks are green
```

## Required PR Checkpoint Format

After receiving `pass`, record a durable comment on the PR (using full 40-character commit SHAs per [PR workflow](../../../docs/agents/pr-workflow.md)):

```markdown
Independent review completed by <Reviewer Model> (`<provider/model>`).

- `Review-Mode: full` (first accepted baseline on the PR, including after a `changes_requested` fix round; use `incremental` only for bounded follow-ups on top of an already-passing ancestor `Reviewed-Through` SHA when no full-review trigger in `docs/agents/pr-workflow.md` applies)
- `Review-Baseline: <40-char PR merge-base SHA for full, or prior passing Reviewed-Through SHA for incremental>`
- `Reviewed-Through: <40-char current head SHA>`
- `Review-Result: pass`
- `UI-Design-Review: skipped-no-ui-delta` (or `pass` + `UI-Review-Coverage` for UI PRs)

Non-blocking caveats recorded: <concise summary of any acknowledged caveats or accepted risks>.
```

## Hygiene

- Always archive finished advisor agents via `archive_agent` once their verdict is recorded.
- Never delete `/tmp/<task>/` raw benchmark evidence until *after* the reviewer finishes inspecting it.
