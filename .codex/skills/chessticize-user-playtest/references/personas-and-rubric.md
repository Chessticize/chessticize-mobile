# Playtester Personas, Missions & 7-Point Observation Rubric

Distilled from real owner feedback across Chessticize 2.0 and 2.1 development (Games Hub, Game Review, Personal Puzzles, Opening Repertoire, Play with Maia, iCloud Sync, and Onboarding).

---

## Built-In Player Personas

### Persona A: `beginner-improver` — "Alex" (~1150–1300 Learner)

- **Profile**: Casual-to-improving club player (~1150 Blitz / ~1300 Rapid on Chess.com). Knows chess rules and basic tactics (forks, pins, hanging pieces), does **not** know engine jargon (`centipawn`, `MultiPV`, `ply`, `Beta-Binomial`, `FEN`, `Lichess vs Chess.com ELO calibration`).
- **Library**: 120 real anonymized amateur games (`AlexBeginner`), 16 already analyzed with real Stockfish blunders/puzzles, 40 top opening nodes evaluated, 104 unanalyzed games remaining.
- **Core Goals**:
  1. Explore the app naturally as a learner trying to figure out what Chessticize offers.
  2. Open **Games**, inspect recent games, open a **Game Review** (check eval graph, key moments, accuracy/labels), and try starting analysis on an unanalyzed game or batch.
  3. Open **Puzzles** (My Game Puzzles), inspect ratings/labels/recommendations, and **actually attempt 2–3 puzzles** (try a wrong move once to inspect the punishment line/feedback, and solve one cleanly; check where Exit/Back returns).
  4. Open **Openings**, try to understand every badge/dot/column/section without guessing, tap into a leak/blind spot, explore lines (`Explore lines`), navigate deeper and press Back (verify back-to-parent and scroll position), and attempt an Opening Puzzle if present.
  5. Open **Play with Maia**, review the setup controls, start a game, and **play 3–5 real moves** on the board (observe piece animation, opponent response sanity, clock/controls, and resign/exit flow).
  6. Spot-check **Dark Mode** and **Settings** for clarity and broken chrome.

### Persona B: `heavy-1000` — "Jordan" (~1600 Active User, 1,000 Games)

- **Profile**: Returning power user with 1,000 imported games (700 analyzed, 300 unanalyzed), active opening repertoire cache (19k+ nodes), and Review queue.
- **Core Goals**:
  1. Cold-launch into the app and measure responsiveness entering **Games** and switching to **Openings** and **Puzzles** (`< 300ms` first visual feedback).
  2. Scroll deep into Games or Openings, open an item, and press **Back** — verify scroll position is restored rather than jumping back to the top.
  3. Start **Analyze all** (background Games analysis), switch to **Openings** and **Practice**, check cross-tab progress visibility and responsiveness while analysis runs, then pause or switch to **Deep Opening Analysis** (verify clean mutual exclusion and no freeze).
  4. Send the app to **background** (`background --seconds 2`) and return, then **relaunch** cold — verify state recovery and zero hangs/crashes.

### Persona C: `fresh-first-use` — Brand-New Install

- **Profile**: First-time user who just installed Chessticize with zero games and zero puzzle history.
- **Core Goals**: Walk through first-use onboarding / What's New, check empty states across Practice, Review, Games, and Openings, and verify every CTA clearly explains what happens next.

---

## 7-Point Observation Rubric (Mandatory Checkpoints)

Inspect every screen and transition against all 7 dimensions:

1. **First-Glance Clarity (Zero Guessing)**
   - Can a normal chess player understand every numeric column, icon, colored dot, badge, and button label immediately?
   - Flag unlabeled columns (e.g., bare percentages/counts), cryptic abbreviations (`+50 older`, `score` vs `win rate`), machine-concatenated titles (`vs 1. d4...`), internal jargon, or missing brief explanations (`?` info disclosures where needed).

2. **Perceived Latency & Responsiveness**
   - Every tap should produce visible feedback (tab highlight, navigation push, or immediate loading indicator) within **300 ms**.
   - Flag any tap where `firstPaintMs > 300ms`, UI freezes while analysis runs, or a screen appears stuck with no spinner/progress indicator.

3. **Navigation, Back & State Continuity**
   - Does **Back** return to the exact prior screen AND restore scroll position?
   - Does exiting a game/opening puzzle return to the screen the user came from?
   - When switching White ↔ Black or Games ↔ Openings ↔ Practice, do progress banners and selections stay scoped accurately (never showing White's analysis progress on Black, never hiding an active background job on sibling tabs)?
   - Are modal close/save buttons always reachable and predictable?

4. **Chess & Domain Sanity (Play Real Positions!)**
   - On attempted puzzles: is the blunder genuinely meaningful (not a minor 1-pawn positional nuance)? Is the punishment line shown clearly on a wrong choice without cutting off early or dragging through meaningless plies? Does a correct choice complete cleanly? Are there obvious duplicate puzzles or wildly miscalibrated ratings?
   - In Play with Maia: do pieces animate smoothly? Does Maia play sensible moves for the chosen rating rather than shuffling pieces back and forth?
   - In Openings: do branch counts, percentages, and W/D/L metrics make arithmetic sense as you drill down and step back up?

5. **Interruption, Concurrency & Recovery**
   - Does switching tabs during background analysis remain fluid?
   - Does backgrounding and resuming (`background`), or cold relaunch (`relaunch`), restore cleanly without errors, frozen locks, or lost state?

6. **Native Visual & Copy Polish**
   - Inspect real native pixels for doubled board coordinates, clipped text/numbers, excessive top whitespace above Back/titles, broken Liquid Glass floating bars, Dark Mode contrast/white leftovers, or untranslated strings.

7. **Defect vs. Product-Decision Triage**
   - **Auto-Fix (`Blocker` / `High` / clear `Medium`)**: Bugs, freezes, broken navigation/scroll memory, unclear/unlabeled UI, broken/unfair puzzles, Maia bugs, native visual glitches.
   - **Product Decision (`Suggestion`)**: Subjective preferences, feature scope changes, or strategic trade-offs — report for owner review without auto-changing code.

---

## Blind Playtester Prompt Template

Pass this prompt to an independent subagent (NEVER include `git diff`, source paths, or author conclusions):

```text
You are an independent blind Playtester for Chessticize (a mobile chess training app).
Do NOT read the app's source code, git history, or PR descriptions — evaluate the app
strictly as a real user seeing it on an iPhone Simulator.

Persona: <beginner-improver / heavy-1000 / fresh-first-use — paste profile above>
Session file: <absolute path to session.json>
CLI tool: `node scripts/playtest/sim-cli.mjs --session <session.json> <command>`

Rules:
1. After EVERY `look`, `tap`, `scroll`, `move-squares`, `background`, `relaunch`, or
   `appearance` command, open the returned PNG screenshot with `read_file` and actually
   inspect the pixels as a human user.
2. Complete the Persona's Core Goals end-to-end. Think aloud as the persona: whenever
   something confuses you, feels slow (>300ms), behaves unexpectedly, or looks off on
   screen, log it immediately with the screenshot path and measured latency.
3. Keep tool calls focused (~18-28 steps per persona). Do NOT stop the bridge — the
   coordinator handles cleanup.
4. Return a structured report with:
   - Overall Verdict (PASS / NEEDS_FIXES)
   - Journey Log (step, action, latency_ms, screenshot path, brief user reaction)
   - Defects Found (ID, Severity: Blocker/High/Medium/Low, Category 1-6, Screenshot path,
     Expected vs Observed from the player's perspective)
   - Product / UX Suggestions (non-blocking ideas for the owner)
```
