import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_DIAGNOSIS_BLINDSPOTS,
  MIN_GAMES_FOR_DIAGNOSIS,
  SERVER_CURATED_THEMES,
  diagnoseInGameWeaknesses,
  type DiagnosisAnalyzedGameInput,
  type DiagnosisPlyEvalInput,
  type DiagnosisUserPuzzleInput
} from "../src/index.ts";

function analyzedGame(
  id: string,
  overrides: Partial<DiagnosisAnalyzedGameInput> = {}
): DiagnosisAnalyzedGameInput {
  return {
    id,
    timeClass: "blitz",
    userColor: "w",
    whiteAccuracy: 82,
    blackAccuracy: 78,
    analysisStatus: "complete",
    ...overrides
  };
}

function userPuzzle(
  gameId: string,
  overrides: Partial<DiagnosisUserPuzzleInput> = {}
): DiagnosisUserPuzzleInput {
  return {
    gameId,
    momentKind: "own_blunder_punished",
    puzzleKind: "arrow_duel",
    themes: ["fork", "middlegame"],
    timeClass: "blitz",
    caliberScore: 80,
    ...overrides
  };
}

test("hides diagnosis and returns insufficient_data when fewer than MIN_GAMES_FOR_DIAGNOSIS are analyzed", () => {
  assert.equal(MIN_GAMES_FOR_DIAGNOSIS, 3);

  const result = diagnoseInGameWeaknesses({
    games: [
      analyzedGame("g1", { analysisStatus: "complete", whiteAccuracy: 85 }),
      analyzedGame("g2", { analysisStatus: "pass1_done", whiteAccuracy: 79 }),
      analyzedGame("g3", { analysisStatus: "partial", whiteAccuracy: 70 }),
      analyzedGame("g4", { analysisStatus: "none" })
    ],
    puzzles: [
      userPuzzle("g1", { themes: ["fork"], momentKind: "own_blunder_punished" }),
      userPuzzle("g2", { themes: ["fork"], momentKind: "own_blunder_punished" }),
      userPuzzle("g3", { themes: ["fork"], momentKind: "own_blunder_punished" })
    ]
  });

  assert.equal(result.sufficientData, false);
  assert.equal(result.minGamesRequired, 3);
  assert.equal(result.analyzedGameCount, 2);
  assert.equal(result.totalPuzzlesAnalyzed, 2);
  assert.deepEqual(result.topBlindspots, []);
  assert.equal(result.headlineKind, "insufficient_data");
  assert.equal(result.headlineStats.analyzedGameCount, 2);
  assert.equal(result.headlineStats.gamesRemaining, 1);
  assert.equal(result.overallAccuracy, 82);
});

test("computes per-time-class summaries with userColor accuracy and mistake/opportunity rates", () => {
  const result = diagnoseInGameWeaknesses({
    games: [
      analyzedGame("r1", { timeClass: "rapid", userColor: "w", whiteAccuracy: 88, blackAccuracy: 60 }),
      analyzedGame("b1", { timeClass: "bullet", userColor: "b", whiteAccuracy: 90, blackAccuracy: 70 }),
      analyzedGame("b2", { timeClass: "bullet", userColor: "w", whiteAccuracy: 74, blackAccuracy: 92 }),
      analyzedGame("c1", { timeClass: "classical", userColor: "b", whiteAccuracy: 80, blackAccuracy: 91 }),
      analyzedGame("d1", { timeClass: "daily", userColor: "w", whiteAccuracy: 85 }),
      analyzedGame("u1", { timeClass: "unknown", userColor: "w", whiteAccuracy: 50 }),
      analyzedGame("z1", { timeClass: "blitz", userColor: "w", analysisStatus: "none", whiteAccuracy: 10 })
    ],
    puzzles: [
      userPuzzle("b1", { timeClass: "bullet", momentKind: "own_blunder_punished" }),
      userPuzzle("b1", { timeClass: "bullet", momentKind: "own_mistake_escaped" }),
      userPuzzle("b2", { timeClass: "bullet", momentKind: "opponent_mistake_missed", puzzleKind: "line" }),
      userPuzzle("r1", { timeClass: "rapid", momentKind: "opponent_blunder_missed" }),
      userPuzzle("r1", { timeClass: "rapid", momentKind: "own_blunder_punished", archived: true }),
      // Opponent caught moments must never count as mistakes or missed opportunities
      userPuzzle("r1", { timeClass: "rapid", momentKind: "opponent_blunder_caught" })
    ]
  });

  assert.equal(result.sufficientData, true);
  assert.equal(result.analyzedGameCount, 6);
  assert.deepEqual(
    result.timeClassSummaries.map((summary) => summary.timeClass),
    ["bullet", "rapid", "classical", "daily"]
  );

  const bullet = result.timeClassSummaries[0]!;
  assert.equal(bullet.gameCount, 2);
  assert.equal(bullet.averageAccuracy, 72);
  assert.equal(bullet.ownMistakeCount, 2);
  assert.equal(bullet.missedOpportunityCount, 1);
  assert.equal(bullet.ownMistakesPerGame, 1);
  assert.equal(bullet.missedOpportunitiesPerGame, 0.5);

  const rapid = result.timeClassSummaries[1]!;
  assert.equal(rapid.gameCount, 1);
  assert.equal(rapid.averageAccuracy, 88);
  assert.equal(rapid.ownMistakeCount, 0);
  assert.equal(rapid.missedOpportunityCount, 1);
  assert.equal(rapid.missedOpportunitiesPerGame, 1);

  const classical = result.timeClassSummaries[2]!;
  assert.equal(classical.averageAccuracy, 91);
});

test("classifies clock timing breakdown from puzzles using classifyClockBucket thresholds", () => {
  const result = diagnoseInGameWeaknesses({
    games: [
      analyzedGame("g1", { timeClass: "bullet" }),
      analyzedGame("g2", { timeClass: "blitz" }),
      analyzedGame("g3", { timeClass: "rapid" })
    ],
    puzzles: [
      // Bullet: 9s remaining -> time_trouble (threshold <= 10s)
      userPuzzle("g1", {
        timeClass: "bullet",
        momentKind: "own_blunder_punished",
        clockRemainingSec: 9,
        timeSpentSec: 1
      }),
      // Blitz: 12s remaining -> time_trouble (threshold <= 15s)
      userPuzzle("g2", {
        timeClass: "blitz",
        momentKind: "own_mistake_punished",
        clockRemainingSec: 12,
        timeSpentSec: 4
      }),
      // Rapid: 240s remaining, 1.5s spent -> impulsive
      userPuzzle("g3", {
        timeClass: "rapid",
        momentKind: "own_blunder_escaped",
        clockRemainingSec: 240,
        timeSpentSec: 1.5
      }),
      // Rapid: 200s remaining, 18s spent -> deliberate
      userPuzzle("g3", {
        timeClass: "rapid",
        momentKind: "own_mistake_escaped",
        clockRemainingSec: 200,
        timeSpentSec: 18
      }),
      // Missing clock -> unknown
      userPuzzle("g2", {
        timeClass: "blitz",
        momentKind: "own_blunder_punished"
      }),
      // Opponent missed moment must NOT enter own-mistake clock breakdown
      userPuzzle("g3", {
        timeClass: "rapid",
        momentKind: "opponent_mistake_missed",
        puzzleKind: "line",
        clockRemainingSec: 5,
        timeSpentSec: 1
      })
    ]
  });

  const breakdown = result.clockTimingBreakdown;
  assert.equal(breakdown.source, "puzzles");
  assert.equal(breakdown.totalOwnMistakes, 5);
  assert.equal(breakdown.knownClockOwnMistakes, 4);
  assert.deepEqual(breakdown.counts, {
    time_trouble: 2,
    impulsive: 1,
    deliberate: 1,
    unknown: 1
  });
  assert.equal(breakdown.shares.time_trouble, 0.4);
  assert.equal(breakdown.knownShares.time_trouble, 0.5);
  assert.equal(breakdown.knownShares.impulsive, 0.25);
  assert.equal(breakdown.knownShares.deliberate, 0.25);
  assert.equal(result.headlineKind, "time_trouble");
  assert.equal(result.headlineStats.dominantClockBucket, "time_trouble");
  assert.equal(result.headlineStats.dominantClockCount, 2);
});

test("uses optional plyEvaluations for clock buckets when supplied and ignores opponent or good moves", () => {
  const games = [
    analyzedGame("g1", { timeClass: "rapid", userColor: "w" }),
    analyzedGame("g2", { timeClass: "rapid", userColor: "b" }),
    analyzedGame("g3", { timeClass: "rapid", userColor: "w" })
  ];

  const plyEvaluations: DiagnosisPlyEvalInput[] = [
    // g1: user (white) impulsive blunder + best move + opponent blunder (ignored)
    { gameId: "g1", ply: 11, color: "w", classification: "blunder", clockBucket: "impulsive" },
    { gameId: "g1", ply: 12, color: "b", classification: "blunder", clockBucket: "time_trouble" },
    { gameId: "g1", ply: 13, color: "w", classification: "best", clockBucket: "impulsive" },
    // g2: user (black) impulsive mistake derived from clockRemainingSec/timeSpentSec
    {
      gameId: "g2",
      ply: 14,
      color: "b",
      classification: "mistake",
      clockRemainingSec: 420,
      timeSpentSec: 1.2
    },
    // g3: user (white) missed_win while deliberate + impulsive blunder
    { gameId: "g3", ply: 19, color: "w", classification: "missed_win", clockBucket: "deliberate" },
    { gameId: "g3", ply: 23, color: "w", classification: "blunder", clockBucket: "impulsive" }
  ];

  const result = diagnoseInGameWeaknesses({
    games,
    puzzles: [
      userPuzzle("g1", { momentKind: "own_blunder_punished", clockRemainingSec: 5, timeSpentSec: 1 })
    ],
    plyEvaluations
  });

  assert.equal(result.clockTimingBreakdown.source, "ply_evaluations");
  assert.equal(result.clockTimingBreakdown.totalOwnMistakes, 4);
  assert.equal(result.clockTimingBreakdown.counts.impulsive, 3);
  assert.equal(result.clockTimingBreakdown.counts.deliberate, 1);
  assert.equal(result.clockTimingBreakdown.counts.time_trouble, 0);
  assert.equal(result.headlineKind, "impulsive");
  assert.equal(result.headlineStats.dominantClockBucket, "impulsive");
  assert.equal(result.headlineStats.dominantClockShare, 0.75);
});

test("ranks top blindspots with calibrated Beta-Binomial excess test, curated-theme filtering, and confidence levels", () => {
  const games = Array.from({ length: 12 }, (_, idx) =>
    analyzedGame(`g${idx + 1}`, {
      playedAt: new Date(Date.UTC(2026, 10, 20 - idx)).toISOString()
    })
  );

  // Build 30 deliberate puzzles across 12 games at 1500 Elo:
  // - 11 pins across 9 games (~36.7% vs ~7.9% baseline -> strongly significant!)
  // - 3 forks across 3 games (~10% vs ~14.4% baseline -> NOT a false-positive blindspot!)
  // - 1 high-caliber smotheredMate fluke -> emerging only, must rank below genuine blindspot
  // - Remaining puzzles spread across varied motifs
  const puzzles: DiagnosisUserPuzzleInput[] = [];
  for (let i = 0; i < 9; i += 1) {
    puzzles.push(
      userPuzzle(`g${i + 1}`, {
        momentKind: i % 2 === 0 ? "own_blunder_punished" : "opponent_mistake_missed",
        puzzleKind: i % 2 === 0 ? "arrow_duel" : "line",
        themes: ["pin", "pin", "middlegame", "crushing"],
        clockRemainingSec: 180,
        timeSpentSec: 12,
        caliberScore: 80
      })
    );
  }
  puzzles.push(
    userPuzzle("g1", { momentKind: "own_mistake_escaped", themes: ["pin"], clockRemainingSec: 160, timeSpentSec: 14, caliberScore: 76 }),
    userPuzzle("g2", { momentKind: "own_blunder_punished", themes: ["pin"], clockRemainingSec: 150, timeSpentSec: 11, caliberScore: 78 })
  );
  // 3 forks across 3 games: previously falsely marked "established" under uniform prior;
  // under calibrated Beta-Binomial excess test, 3/30 = 10% is BELOW baseline and must stay emerging.
  for (let i = 0; i < 3; i += 1) {
    puzzles.push(
      userPuzzle(`g${i + 1}`, {
        momentKind: "own_mistake_punished",
        themes: ["fork", "short"],
        clockRemainingSec: 200,
        timeSpentSec: 15,
        caliberScore: 72
      })
    );
  }
  // 1-sample high-caliber smotheredMate fluke
  puzzles.push(
    userPuzzle("g4", {
      momentKind: "opponent_mistake_missed",
      puzzleKind: "line",
      themes: ["smotheredMate"],
      clockRemainingSec: 180,
      timeSpentSec: 18,
      caliberScore: 165
    })
  );
  // Fill remaining 15 puzzles with varied non-pin themes
  const fillerThemes = [
    "sacrifice",
    "advancedPawn",
    "discoveredAttack",
    "deflection",
    "attraction",
    "hangingPiece",
    "skewer",
    "promotion",
    "backRankMate",
    "trappedPiece",
    "intermezzo",
    "mateIn2",
    "mateIn3",
    "pawnEndgame",
    "capturingDefender"
  ];
  for (let i = 0; i < fillerThemes.length; i += 1) {
    puzzles.push(
      userPuzzle(`g${(i % 12) + 1}`, {
        momentKind: "own_mistake_punished",
        themes: [fillerThemes[i]!],
        clockRemainingSec: 190,
        timeSpentSec: 14,
        caliberScore: 74
      })
    );
  }

  const result = diagnoseInGameWeaknesses({
    games,
    puzzles,
    userRating: 1500
  });

  assert.equal(result.sufficientData, true);
  assert.equal(result.ratingBand, "1400_1799");
  assert.equal(result.topBlindspots.length, MAX_DIAGNOSIS_BLINDSPOTS);
  for (const spot of result.topBlindspots) {
    assert.ok(SERVER_CURATED_THEMES.includes(spot.theme), `non-curated theme leaked: ${spot.theme}`);
  }

  // #1 must be pin (11 hits across 9 games, statistically significant)
  const top = result.topBlindspots[0]!;
  assert.equal(top.theme, "pin");
  assert.equal(top.totalCount, 11);
  assert.equal(top.gameCount, 9);
  assert.equal(top.confidence, "established");
  assert.equal(top.statisticallySignificant, true);
  assert.ok(top.posteriorExcessConfidence >= 0.9);
  assert.ok(top.expectedExcessPer100 >= 2.0);
  assert.ok(top.smoothedRate < top.rawRate, "Beta posterior should shrink raw rate toward baseline");

  // Common fork at 3/30 must NOT be falsely flagged as significant
  assert.equal(
    result.significantBlindspots.some((spot) => spot.theme === "fork"),
    false
  );
  // 1-sample smotheredMate must NOT be significant and must rank below pin
  assert.equal(
    result.significantBlindspots.some((spot) => spot.theme === "smotheredMate"),
    false
  );

  assert.equal(result.headlineKind, "tactical_blindspot");
  assert.equal(result.headlineStats.primaryBlindspotTheme, "pin");
  assert.equal(result.headlineStats.primaryBlindspotConfidence, "established");
});

test("excludes time_trouble, impulsive, and stretch (>userRating+300) noise from blindspots while preserving clock breakdown", () => {
  const games = Array.from({ length: 8 }, (_, idx) =>
    analyzedGame(`g${idx + 1}`, { timeClass: "rapid" })
  );

  // 8 pin mistakes that are all time_trouble, impulsive, or calibrated stretch (filterRating > 1800 for a 1500 player)
  const puzzles: DiagnosisUserPuzzleInput[] = [
    userPuzzle("g1", { themes: ["pin"], timeClass: "rapid", clockRemainingSec: 10, timeSpentSec: 5 }),
    userPuzzle("g2", { themes: ["pin"], timeClass: "rapid", clockRemainingSec: 8, timeSpentSec: 4 }),
    userPuzzle("g3", { themes: ["pin"], timeClass: "rapid", clockRemainingSec: 300, timeSpentSec: 1.5 }),
    userPuzzle("g4", { themes: ["pin"], timeClass: "rapid", clockRemainingSec: 280, timeSpentSec: 1.0 }),
    userPuzzle("g5", { themes: ["pin"], timeClass: "rapid", clockRemainingSec: 250, timeSpentSec: 15, estimatedRating: 2250, ratingSource: "maia2_sf_v2" }),
    userPuzzle("g6", { themes: ["pin"], timeClass: "rapid", clockRemainingSec: 240, timeSpentSec: 18, rating: 2350, ratingSource: "sf_heuristic_v2" }),
    // Only 2 clean deliberate at-level puzzles (including a 1950 maia2_sf_v2 puzzle whose calibrated filterRating <= 1800)
    userPuzzle("g7", { themes: ["fork"], timeClass: "rapid", clockRemainingSec: 200, timeSpentSec: 14, rating: 1950, ratingSource: "maia2_sf_v2" }),
    userPuzzle("g8", { themes: ["skewer"], timeClass: "rapid", clockRemainingSec: 190, timeSpentSec: 16, rating: 1480, ratingSource: "maia2_sf_v2" })
  ];

  const result = diagnoseInGameWeaknesses({
    games,
    puzzles,
    userRating: 1500
  });

  // Raw summary & clock breakdown retain ALL 8 puzzles
  assert.equal(result.totalPuzzlesAnalyzed, 8);
  assert.equal(result.clockTimingBreakdown.counts.time_trouble, 2);
  assert.equal(result.clockTimingBreakdown.counts.impulsive, 2);
  assert.equal(result.clockTimingBreakdown.counts.deliberate, 4);

  // Blindspot motif filter keeps ONLY the 2 clean deliberate at-level puzzles
  assert.equal(result.diagnosticPuzzleCount, 2);
  assert.equal(result.topBlindspots.some((spot) => spot.theme === "pin"), false);
  assert.deepEqual(result.significantBlindspots, []);
});

test("auto-clears resolved blindspots via recency decay and honors hysteresis hold", () => {
  // 50 games ordered newest-first (g0 is newest, g49 is oldest):
  // Old games g30..g49 had a strong pin blindspot; recent 30 games g0..g29 have zero pins.
  const games = Array.from({ length: 50 }, (_, idx) =>
    analyzedGame(`g${idx}`, {
      playedAt: new Date(Date.UTC(2026, 10, 28) - idx * 86_400_000).toISOString()
    })
  );

  const oldBlindspotPuzzles: DiagnosisUserPuzzleInput[] = [];
  for (let g = 30; g < 50; g += 1) {
    oldBlindspotPuzzles.push(
      userPuzzle(`g${g}`, { themes: ["pin"], clockRemainingSec: 180, timeSpentSec: 12 }),
      userPuzzle(`g${g}`, { themes: ["fork"], clockRemainingSec: 180, timeSpentSec: 12 })
    );
  }

  // First verify that when those 20 games ARE the player's only (recent) games, pin is significant
  const activeResult = diagnoseInGameWeaknesses({
    games: games.slice(30),
    puzzles: oldBlindspotPuzzles,
    userRating: 1500
  });
  assert.equal(activeResult.significantBlindspots[0]?.theme, "pin");

  // Now add 30 clean recent games with zero pins (2 non-pin puzzles each)
  const cleanRecentPuzzles: DiagnosisUserPuzzleInput[] = [];
  for (let g = 0; g < 30; g += 1) {
    cleanRecentPuzzles.push(
      userPuzzle(`g${g}`, { themes: ["fork"], clockRemainingSec: 180, timeSpentSec: 12 }),
      userPuzzle(`g${g}`, { themes: ["discoveredAttack"], clockRemainingSec: 180, timeSpentSec: 12 })
    );
  }

  const recoveredResult = diagnoseInGameWeaknesses({
    games,
    puzzles: [...cleanRecentPuzzles, ...oldBlindspotPuzzles],
    userRating: 1500,
    previousSignificantThemes: ["pin"]
  });
  assert.equal(
    recoveredResult.significantBlindspots.some((spot) => spot.theme === "pin"),
    false,
    "Pin blindspot must auto-clear after 30 clean recent games via recency decay + hysteresis"
  );

  // Verify hysteresis hold: when a previously significant blindspot sits between
  // exit (P >= 0.65, excess >= 1.0) and fresh promotion (P >= 0.90), it holds ONLY
  // when passed in previousSignificantThemes.
  const holdGames = Array.from({ length: 15 }, (_, idx) => analyzedGame(`h${idx}`));
  const holdPuzzles: DiagnosisUserPuzzleInput[] = [];
  for (let i = 0; i < 36; i += 1) {
    holdPuzzles.push(
      userPuzzle(`h${i % 15}`, {
        themes: [i < 6 ? "pin" : "fork"],
        clockRemainingSec: 180,
        timeSpentSec: 12
      })
    );
  }
  const withoutPrev = diagnoseInGameWeaknesses({
    games: holdGames,
    puzzles: holdPuzzles,
    userRating: 1500
  });
  const withPrev = diagnoseInGameWeaknesses({
    games: holdGames,
    puzzles: holdPuzzles,
    userRating: 1500,
    previousSignificantThemes: ["pin"]
  });
  const spotWithout = withoutPrev.topBlindspots.find((s) => s.theme === "pin");
  const spotWith = withPrev.topBlindspots.find((s) => s.theme === "pin");
  assert.ok(spotWithout && spotWith);
  assert.ok(
    spotWithout.posteriorExcessConfidence >= 0.65 && spotWithout.posteriorExcessConfidence < 0.9,
    `Expected hysteresis band confidence [0.65, 0.90), got ${spotWithout.posteriorExcessConfidence}`
  );
  assert.equal(spotWithout.statisticallySignificant, false);
  assert.equal(spotWith.statisticallySignificant, true);
});

test("Monte Carlo verification: null FWER <= 8% across all 4 bands and strong sensitivity on true blindspots", () => {
  // Deterministic PRNG (Mulberry32)
  function makeRng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const bandSamples: ReadonlyArray<{ rating: number; label: string }> = [
    { rating: 850, label: "lt1000" },
    { rating: 1200, label: "1000_1399" },
    { rating: 1550, label: "1400_1799" },
    { rating: 1950, label: "1800_plus" }
  ];

  // Import baselines via a probe diagnosis call on each band? Even cleaner: use exact
  // baselineRate returned by diagnosis or run directly with EXTRACTOR_THEME_BASELINES.
  const trialsPerBand = 250;
  for (let bIdx = 0; bIdx < bandSamples.length; bIdx += 1) {
    const band = bandSamples[bIdx]!;
    const rng = makeRng(77500 + bIdx * 101);
    // Probe baseline rate for every curated theme in this band
    const probeGames = [analyzedGame("p1"), analyzedGame("p2"), analyzedGame("p3")];
    const ratesByTheme = new Map<string, number>();
    for (const theme of SERVER_CURATED_THEMES) {
      const probe = diagnoseInGameWeaknesses({
        games: probeGames,
        puzzles: [userPuzzle("p1", { themes: [theme] })],
        userRating: band.rating
      });
      ratesByTheme.set(theme, probe.topBlindspots[0]!.baselineRate);
    }

    let falsePositiveTrials = 0;
    for (let trial = 0; trial < trialsPerBand; trial += 1) {
      const numGames = trial % 3 === 0 ? 15 : trial % 3 === 1 ? 30 : 50;
      const games = Array.from({ length: numGames }, (_, g) => analyzedGame(`g${g}`));
      const puzzles: DiagnosisUserPuzzleInput[] = [];
      for (let g = 0; g < numGames; g += 1) {
        // 2-3 puzzles per game (mean 2.5)
        const count = rng() < 0.5 ? 2 : 3;
        for (let p = 0; p < count; p += 1) {
          const themes: string[] = [];
          for (const theme of SERVER_CURATED_THEMES) {
            if (rng() < (ratesByTheme.get(theme) ?? 0)) {
              themes.push(theme);
            }
          }
          puzzles.push(userPuzzle(`g${g}`, { themes }));
        }
      }
      const res = diagnoseInGameWeaknesses({ games, puzzles, userRating: band.rating });
      if (res.significantBlindspots.length > 0) {
        falsePositiveTrials += 1;
      }
    }
    const fwer = falsePositiveTrials / trialsPerBand;
    assert.ok(
      fwer <= 0.08,
      `Null FWER exceeded 8% in band ${band.label}: ${(fwer * 100).toFixed(1)}% (${falsePositiveTrials}/${trialsPerBand})`
    );
  }

  // Sensitivity check in 1400-1799 with injected 2.5x pin blindspot:
  // verify both unweighted 40-game sensitivity (>= 70%) and sequential <= 60-game
  // detection under H=20 recency decay (>= 80%).
  const rngSens = makeRng(99775);
  const probeGames = [analyzedGame("p1"), analyzedGame("p2"), analyzedGame("p3")];
  const rates1550 = new Map<string, number>();
  for (const theme of SERVER_CURATED_THEMES) {
    const probe = diagnoseInGameWeaknesses({
      games: probeGames,
      puzzles: [userPuzzle("p1", { themes: [theme] })],
      userRating: 1550
    });
    rates1550.set(theme, probe.topBlindspots[0]!.baselineRate);
  }

  const sensTrials = 120;
  let detectedSequential = 0;
  let detectedAt40Unweighted = 0;
  for (let trial = 0; trial < sensTrials; trial += 1) {
    const games: DiagnosisAnalyzedGameInput[] = [];
    const puzzles: DiagnosisUserPuzzleInput[] = [];
    let foundSequential = false;
    for (let g = 0; g < 60; g += 1) {
      games.unshift(analyzedGame(`g${g}`));
      const count = rngSens() < 0.5 ? 2 : 3;
      for (let p = 0; p < count; p += 1) {
        const themes: string[] = [];
        for (const theme of SERVER_CURATED_THEMES) {
          const p0 = rates1550.get(theme) ?? 0;
          const rate = theme === "pin" ? Math.min(0.95, p0 * 2.5) : p0;
          if (rngSens() < rate) {
            themes.push(theme);
          }
        }
        puzzles.push(userPuzzle(`g${g}`, { themes }));
      }
      if (!foundSequential && (g + 1) >= 10 && (g + 1) % 5 === 0) {
        const res = diagnoseInGameWeaknesses({ games, puzzles, userRating: 1550 });
        if (res.significantBlindspots.some((s) => s.theme === "pin")) {
          foundSequential = true;
        }
      }
      if (g + 1 === 40) {
        const res40 = diagnoseInGameWeaknesses({
          games,
          puzzles,
          userRating: 1550,
          recencyHalfLifeGames: 10_000
        });
        if (res40.significantBlindspots.some((s) => s.theme === "pin")) {
          detectedAt40Unweighted += 1;
        }
      }
    }
    if (foundSequential) {
      detectedSequential += 1;
    }
  }
  const tprSequential = detectedSequential / sensTrials;
  const tpr40 = detectedAt40Unweighted / sensTrials;
  assert.ok(
    tprSequential >= 0.8,
    `Expected >= 80% sequential detection <= 60g on 2.5x pin blindspot, got ${(tprSequential * 100).toFixed(1)}%`
  );
  assert.ok(
    tpr40 >= 0.7,
    `Expected >= 70% sensitivity at 40 games (100 puzzles) on 2.5x pin blindspot, got ${(tpr40 * 100).toFixed(1)}%`
  );
});

test("computes ownMistakeSplit and selects escaped_blunders headline when opponent repeatedly misses refutations", () => {
  const result = diagnoseInGameWeaknesses({
    games: [
      analyzedGame("g1"),
      analyzedGame("g2"),
      analyzedGame("g3")
    ],
    puzzles: [
      userPuzzle("g1", { momentKind: "own_blunder_escaped", themes: ["fork"] }),
      userPuzzle("g2", { momentKind: "own_mistake_escaped", themes: ["pin"] }),
      userPuzzle("g3", { momentKind: "own_blunder_escaped", themes: ["hangingPiece"] }),
      userPuzzle("g3", { momentKind: "own_blunder_punished", themes: ["skewer"] })
    ]
  });

  assert.deepEqual(result.ownMistakeSplit, {
    own_mistake_punished: 0,
    own_mistake_escaped: 1,
    own_blunder_punished: 1,
    own_blunder_escaped: 2,
    totalOwnMistakes: 4,
    totalPunished: 1,
    totalEscaped: 3,
    escapedRatio: 0.75,
    escapedPercent: 75
  });

  assert.equal(result.headlineKind, "escaped_blunders");
  assert.equal(result.headlineStats.escapedCount, 3);
  assert.equal(result.headlineStats.totalOwnMistakes, 4);
  assert.equal(result.headlineStats.escapedPercent, 75);
});

test("selects balanced headline when games are analyzed without dominant clock, blindspot, or escaped-blunder spikes", () => {
  const result = diagnoseInGameWeaknesses({
    games: [
      analyzedGame("g1", { whiteAccuracy: 90 }),
      analyzedGame("g2", { whiteAccuracy: 88 }),
      analyzedGame("g3", { whiteAccuracy: 92 })
    ],
    puzzles: [
      userPuzzle("g1", {
        momentKind: "own_mistake_punished",
        themes: ["fork"],
        clockRemainingSec: 180,
        timeSpentSec: 15
      }),
      userPuzzle("g2", {
        momentKind: "opponent_mistake_missed",
        puzzleKind: "line",
        themes: ["pin"]
      })
    ]
  });

  assert.equal(result.sufficientData, true);
  assert.equal(result.headlineKind, "balanced");
  assert.equal(result.overallAccuracy, 90);
  assert.equal(result.headlineStats.overallAccuracy, 90);
});

test("sorts non-significant observing blindspot themes by observed count so a 1-off skewer never outranks 8 hanging pieces", () => {
  const games = Array.from({ length: 12 }, (_, idx) => analyzedGame(`g-${idx}`, { whiteAccuracy: 82 }));
  const puzzles = [
    ...Array.from({ length: 8 }, (_, idx) =>
      userPuzzle(`g-${idx % 12}`, { themes: ["hangingPiece"] })
    ),
    ...Array.from({ length: 3 }, (_, idx) =>
      userPuzzle(`g-${(idx + 2) % 12}`, { themes: ["fork"] })
    ),
    ...Array.from({ length: 3 }, (_, idx) =>
      userPuzzle(`g-${(idx + 5) % 12}`, { themes: ["pawnEndgame"] })
    ),
    userPuzzle("g-0", { themes: ["skewer"] }),
    // Pad total puzzles so none cross statistical significance
    ...Array.from({ length: 15 }, (_, idx) =>
      userPuzzle(`g-${idx % 12}`, { themes: ["pin"] })
    )
  ];

  const result = diagnoseInGameWeaknesses({ games, puzzles, userRating: 1400 });
  const observing = result.topBlindspots.filter((spot) => !spot.statisticallySignificant);
  const hangingIdx = observing.findIndex((spot) => spot.theme === "hangingPiece");
  const skewerIdx = observing.findIndex((spot) => spot.theme === "skewer");
  assert.ok(hangingIdx >= 0, "expected hangingPiece among observing themes");
  if (skewerIdx >= 0) {
    assert.ok(
      hangingIdx < skewerIdx,
      "hangingPiece (8) must rank ahead of skewer (1) when both are non-significant"
    );
  }
  for (let i = 1; i < observing.length; i += 1) {
    assert.ok(
      observing[i - 1]!.totalCount >= observing[i]!.totalCount,
      "observing themes must be ordered descending by totalCount"
    );
  }
});

test("uses clockTimingAggregates from all-ply SQL summaries to eliminate puzzle-selection clock bias (#873)", () => {
  const games = [
    analyzedGame("g1", { timeClass: "blitz" }),
    analyzedGame("g2", { timeClass: "blitz" }),
    analyzedGame("g3", { timeClass: "blitz" })
  ];

  // Extracted puzzles are biased toward deliberate mistakes (caliberScore penalizes time_trouble by -50),
  // whereas the all-ply SQL aggregates capture true time_trouble errors across g1/g2 and 0 errors in g3.
  const puzzles: DiagnosisUserPuzzleInput[] = [
    userPuzzle("g1", { themes: ["fork"], clockRemainingSec: 150, timeSpentSec: 14 }),
    userPuzzle("g2", { themes: ["pin"], clockRemainingSec: 140, timeSpentSec: 15 }),
    userPuzzle("g3", { themes: ["skewer"], clockRemainingSec: 130, timeSpentSec: 12 })
  ];

  const biasedResult = diagnoseInGameWeaknesses({ games, puzzles });
  assert.equal(biasedResult.clockTimingBreakdown.source, "puzzles");
  assert.equal(biasedResult.clockTimingBreakdown.counts.deliberate, 3);
  assert.equal(biasedResult.clockTimingBreakdown.counts.time_trouble, 0);

  const unbiasedResult = diagnoseInGameWeaknesses({
    games,
    puzzles,
    clockTimingAggregates: [
      { gameId: "g1", counts: { time_trouble: 4, impulsive: 1, deliberate: 1, unknown: 0 } },
      { gameId: "g2", counts: { time_trouble: 3, impulsive: 0, deliberate: 1, unknown: 0 } },
      // Zero-mistake aggregate for g3 must still prevent puzzle fallback for g3:
      { gameId: "g3", counts: { time_trouble: 0, impulsive: 0, deliberate: 0, unknown: 0 } }
    ]
  });

  assert.equal(unbiasedResult.clockTimingBreakdown.source, "ply_evaluations");
  assert.equal(unbiasedResult.clockTimingBreakdown.counts.time_trouble, 7);
  assert.equal(unbiasedResult.clockTimingBreakdown.counts.impulsive, 1);
  assert.equal(unbiasedResult.clockTimingBreakdown.counts.deliberate, 2);
  assert.equal(unbiasedResult.clockTimingBreakdown.totalOwnMistakes, 10);
  assert.equal(unbiasedResult.headlineKind, "time_trouble");
});
