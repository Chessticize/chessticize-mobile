import assert from "node:assert/strict";
import test from "node:test";
import type {
  ExtractedGamePuzzle,
  ImportedGameDraft,
  Puzzle,
  TacticalProfileCalibrationArtifact
} from "../../core/src/index.ts";
import { MemoryStore } from "../src/memory-store.ts";
import { PracticeService } from "../src/practice-service.ts";
import { MemoryTacticalProfileRepository } from "../src/tactical-profile-repository.ts";
import { TacticalProfileService } from "../src/tactical-profile-service.ts";

function makeCalibration(): TacticalProfileCalibrationArtifact {
  return {
    schemaVersion: 1,
    modelVersion: "test-v1",
    calibrationId: "cal-775-test",
    packFeatureHash: "pack-775",
    createdAt: "2026-11-28T00:00:00.000Z",
    provenance: {
      inputSchemaVersion: 1,
      policyId: "policy-test",
      policyHash: `sha256:${"a".repeat(64)}`,
      corpusHash: `sha256:${"b".repeat(64)}`,
      reportHash: `sha256:${"c".repeat(64)}`,
      decisionEvidenceId: "evidence-775",
      representativeOwnerApproved: true,
      familyReadiness: {
        line: { ready: true, reasons: [] },
        arrow_duel: { ready: true, reasons: [] }
      }
    },
    recencyHalfLifeDays: 28,
    evidence: {
      watchProbability: 0.75,
      recommendationExitProbability: 0.85,
      recommendationProbability: 0.9,
      strongProbability: 0.97,
      minDistinctPuzzles: 10,
      minDistinctSessions: 3
    },
    opportunity: {
      minimumWeight: 0.25,
      exponent: 0.5
    },
    focusedRun: {
      runSize: 10,
      recentPuzzleDays: 14,
      ratingBandHalfWidths: [200, 400]
    },
    families: {
      line: {
        status: "calibrated",
        solve: {
          intercept: 0.1,
          ratingGapSlope: 0.85,
          timeoutLogCoefficient: 0.1,
          timeoutReferenceSeconds: 60,
          themePriorSdRating: 100,
          practicalDeficitRating: 45,
          minExpectedFailuresPer100: 4
        }
      },
      arrow_duel: {
        status: "calibrated",
        solve: {
          intercept: 0.1,
          ratingGapSlope: 0.85,
          timeoutLogCoefficient: 0.1,
          timeoutReferenceSeconds: 60,
          themePriorSdRating: 100,
          practicalDeficitRating: 45,
          minExpectedFailuresPer100: 4
        }
      }
    }
  };
}

function uniqueFenForIndex(index: number): string {
  const optionalPawnFiles = new Set(
    ["a", "b", "c", "f", "g", "h"].filter((_, bit) => (index & (1 << bit)) !== 0)
  );
  const rank = ["a", "b", "c", "d", "e", "f", "g", "h"]
    .map((file) => (file === "d" || file === "e" || optionalPawnFiles.has(file) ? "P" : "1"))
    .join("")
    .replace(/1+/g, (m) => String(m.length));
  return `4k3/pppppppp/8/8/8/8/${rank}/4K3 w - - 0 1`;
}

function makePackPuzzles(): Puzzle[] {
  const puzzles: Puzzle[] = [];
  for (let i = 0; i < 20; i += 1) {
    puzzles.push({
      id: `pack-pin-${i}`,
      initialFen: uniqueFenForIndex(i),
      solutionMoves: ["d2d4"],
      rating: 1480 + (i % 5) * 20,
      ratingDeviation: 75,
      arrowDuelRating: 1490 + (i % 5) * 20,
      themes: ["pin", "middlegame"],
      source: "synthetic",
      stockfishBestMove: "e2e4",
      stockfishEval: -50,
      stockfishEvalAfterFirstMove: -300
    });
  }
  for (let i = 0; i < 20; i += 1) {
    puzzles.push({
      id: `pack-mixed-${i}`,
      initialFen: uniqueFenForIndex(20 + i),
      solutionMoves: ["d2d4"],
      rating: 1480 + (i % 5) * 20,
      ratingDeviation: 75,
      arrowDuelRating: 1490 + (i % 5) * 20,
      themes: ["deflection", "middlegame"],
      source: "synthetic",
      stockfishBestMove: "e2e4",
      stockfishEval: -40,
      stockfishEvalAfterFirstMove: -300
    });
  }
  return puzzles;
}

function makeImportedGame(index: number, daysAgo: number): ImportedGameDraft {
  return {
    id: `https://lichess.org/game/g775_${index}`,
    platform: "lichess",
    username: "player",
    pgn: "1. e4 e5 2. Nf3 Nc6 1-0",
    white: { username: "player", rating: 1520, isAi: false },
    black: { username: `opp_${index}`, rating: 1510, isAi: false },
    userColor: "w",
    winner: "w",
    rated: true,
    termination: "mate",
    timeClass: "rapid",
    timeControl: "600+0",
    playedAt: new Date(Date.UTC(2026, 10, 28) - daysAgo * 86_400_000).toISOString()
  };
}

function makeExtractedPuzzle(gameId: string, idx: number, theme: string): ExtractedGamePuzzle {
  return {
    idSeed: `${gameId}:${idx}:${theme}`,
    ply: 16 + idx * 2,
    moveNumber: 8 + idx,
    puzzleKind: "arrow_duel",
    momentKind: "own_blunder_punished",
    userColor: "w",
    puzzleColor: "w",
    initialFen: "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
    solutionMoves: ["f3g5"],
    prevCp: 30,
    cp: -350,
    winChanceSwing: 0.55,
    caliberScore: 84,
    estimatedRating: 1510,
    ratingSource: "maia2_sf_v2",
    themes: [theme, "middlegame"],
    lengthTag: "oneMove",
    phaseTag: "middlegame",
    clockRemainingSec: 260,
    timeSpentSec: 15,
    arrowDuel: {
      decisionFen: "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
      bestMove: "d2d3",
      blunderMove: "f3g5",
      bestEvalWhite: 30,
      blunderEvalWhite: -350,
      punishmentLine: ["d8g5"]
    }
  };
}

test("TacticalProfileService fuses significant in-game blindspot (Q2) into Arrow Duel 50/50 focused run and auto-clears after clean games", () => {
  const store = new MemoryStore();
  store.seedPuzzles(makePackPuzzles());

  // Seed 12 analyzed rapid games with 12 deliberate pin mistakes across 10 games + 12 varied motifs
  const games = Array.from({ length: 12 }, (_, i) => makeImportedGame(i, i));
  store.upsertImportedGames(games);
  const fillerThemes = ["fork", "skewer", "deflection", "sacrifice", "attraction", "hangingPiece"];
  for (let i = 0; i < 12; i += 1) {
    const gameId = games[i]!.id;
    store.saveGamePlyEvaluations(gameId, [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 40,
      whiteAccuracy: 78,
      blackAccuracy: 81
    });
    const extracted: ExtractedGamePuzzle[] = [];
    if (i < 10) {
      extracted.push(makeExtractedPuzzle(gameId, 0, "pin"));
    }
    if (i < 2) {
      extracted.push(makeExtractedPuzzle(gameId, 1, "pin"));
    }
    extracted.push(makeExtractedPuzzle(gameId, 2, fillerThemes[i % fillerThemes.length]!));
    store.replaceGameUserPuzzles(gameId, extracted, {
      opponentName: `opp_${i}`,
      timeClass: "rapid"
    });
  }

  const repository = new MemoryTacticalProfileRepository();
  const calibration = makeCalibration();
  const profile = new TacticalProfileService({
    progressStore: store,
    puzzleSource: store,
    repository,
    calibration,
    naturalFrequency: { line: { pin: 0.08 }, arrow_duel: { pin: 0.08 } },
    focusedRunPolicy: calibration.focusedRun!
  });
  const service = new PracticeService(store, profile);

  // Snapshot promotes Q2 unprompted pin blindspot to arrow_duel with provenance "games"
  const snap = service.getTacticalProfileSnapshot("2026-11-28T12:00:00.000Z");
  assert.ok(snap);
  assert.equal(snap.phase, "ready");
  assert.equal(snap.evaluation.rankedFocuses.length, 1);
  assert.equal(snap.evaluation.rankedFocuses[0]?.theme, "pin");
  assert.equal(snap.evaluation.rankedFocuses[0]?.taskFamily, "arrow_duel");
  assert.equal(snap.evaluation.rankedFocuses[0]?.provenance, "games");
  assert.equal(snap.evaluation.rankedFocuses[0]?.preferRecognitionMix, true);

  // Preflight & prepareFocusedRun succeed without requiring a prior mixed Arrow Duel sprint,
  // and allocate 50% pin + 50% mixed distractors (5 + 5)
  assert.equal(service.preflightFocusedRun("arrow_duel", snap).status, "available");
  const prepared = service.prepareFocusedRun("arrow_duel", "2026-11-28T12:05:00.000Z", "seed-775");
  assert.equal(prepared.status, "ready");
  if (prepared.status === "ready") {
    assert.equal(prepared.prepared.plan.taskFamily, "arrow_duel");
    assert.equal(prepared.prepared.plan.reasons[0]?.theme, "pin");
    assert.equal(prepared.prepared.plan.reasons[0]?.count, 5);
    assert.equal(prepared.prepared.plan.mixedControlCount, 5);
    assert.equal(prepared.prepared.puzzles.length, 10);
  }

  // Direct Games -> Insights blindspot CTA helper also prepares a 50/50 Arrow Duel run
  const direct = service.prepareBlindspotFocusedRun(
    { theme: "pin", taskFamily: "arrow_duel", preferRecognitionMix: true },
    "2026-11-28T12:06:00.000Z",
    "seed-direct"
  );
  assert.equal(direct.status, "ready");
  if (direct.status === "ready") {
    assert.equal(direct.prepared.plan.reasons[0]?.count, 5);
    assert.equal(direct.prepared.plan.mixedControlCount, 5);
  }

  // Add 30 newer clean games (zero pins) -> recency decay + hysteresis auto-clears pin!
  const newerCleanGames = Array.from({ length: 30 }, (_, i) => ({
    ...makeImportedGame(100 + i, -(i + 1)),
    playedAt: new Date(Date.UTC(2026, 10, 29) + i * 86_400_000).toISOString()
  }));
  store.upsertImportedGames(newerCleanGames);
  for (let i = 0; i < newerCleanGames.length; i += 1) {
    const gameId = newerCleanGames[i]!.id;
    store.saveGamePlyEvaluations(gameId, [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 40,
      whiteAccuracy: 86,
      blackAccuracy: 82
    });
    store.replaceGameUserPuzzles(
      gameId,
      [
        makeExtractedPuzzle(gameId, 0, fillerThemes[i % fillerThemes.length]!),
        makeExtractedPuzzle(gameId, 1, fillerThemes[(i + 2) % fillerThemes.length]!)
      ],
      { opponentName: `opp_clean_${i}`, timeClass: "rapid" }
    );
  }

  const clearedSnap = service.getTacticalProfileSnapshot("2026-12-30T00:00:00.000Z");
  assert.ok(clearedSnap);
  assert.equal(
    clearedSnap.evaluation.rankedFocuses.some((focus) => focus.theme === "pin"),
    false,
    "Resolved in-game pin blindspot should auto-clear without manual reset"
  );
});
