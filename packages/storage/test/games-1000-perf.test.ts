import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { diagnoseInGameWeaknesses } from "../../core/src/index.ts";
import { PracticeService } from "../src/practice-service.ts";
import { SQLiteStore } from "../src/sqlite-store.ts";

const GM_OPENING_LINES: readonly { name: string; moves: string }[] = [
  {
    name: "Caro-Kann Defense: Classical",
    moves:
      "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Nxf6+ exf6 6. c3 Bd6 7. Bd3 O-O 8. Qc2 Re8+ 9. Ne2 h5 10. Be3 Nd7 11. O-O-O Nf8 12. h3 Be6"
  },
  {
    name: "Grunfeld Defense: Exchange",
    moves:
      "1. d4 Nf6 2. c4 g6 3. Nc3 d5 4. cxd5 Nxd5 5. e4 Nxc3 6. bxc3 Bg7 7. Nf3 c5 8. Rb1 O-O 9. Be2 cxd4 10. cxd4 Qa5+ 11. Bd2 Qxa2 12. O-O Bg4"
  },
  {
    name: "Ruy Lopez: Berlin Defense",
    moves:
      "1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O Nxe4 5. d4 Nd6 6. Bxc6 dxc6 7. dxe5 Nf5 8. Qxd8+ Kxd8 9. h3 Ke8 10. Nc3 h5 11. Bf4 Be7 12. Rad1 Be6"
  },
  {
    name: "Sicilian Defense: Najdorf",
    moves:
      "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 h5 9. Qd2 Nbd7 10. Nd5 Bxd5 11. exd5 g6 12. Be2 Bg7"
  },
  {
    name: "English Opening: Reversed Sicilian",
    moves:
      "1. c4 e5 2. Nc3 Nf6 3. Nf3 Nc6 4. g3 d5 5. cxd5 Nxd5 6. Bg2 Nb6 7. O-O Be7 8. a3 O-O 9. b4 Be6 10. d3 f6 11. Ne4 a5 12. b5 Nd4"
  },
  {
    name: "Queen's Gambit Declined",
    moves:
      "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. cxd5 exd5 5. Bg5 c6 6. e3 Be7 7. Bd3 Nbd7 8. Qc2 O-O 9. Nge2 Re8 10. O-O Nf8 11. f3 Be6 12. Rae1 Rc8"
  },
  {
    name: "London System",
    moves:
      "1. d4 d5 2. Bf4 Nf6 3. e3 c5 4. c3 Nc6 5. Nd2 e6 6. Ngf3 Bd6 7. Bg3 O-O 8. Bd3 b6 9. Ne5 Bb7 10. f4 Ne7 11. Qf3 Nf5 12. Bf2 Be7"
  },
  {
    name: "King's Indian Defense",
    moves:
      "1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2 e5 7. O-O Nc6 8. d5 Ne7 9. Ne1 Nd7 10. Be3 f5 11. f3 f4 12. Bf2 g5"
  },
  {
    name: "French Defense: Advance",
    moves:
      "1. e4 e6 2. d4 d5 3. e5 c5 4. c3 Nc6 5. Nf3 Qb6 6. a3 c4 7. Nbd2 Na5 8. Be2 Bd7 9. O-O Ne7 10. Rb1 Qc7 11. Re1 h6 12. Nf1 O-O-O"
  },
  {
    name: "Italian Game: Giuoco Pianissimo",
    moves:
      "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O a6 7. a4 Ba7 8. Re1 O-O 9. h3 h6 10. Nbd2 Re8 11. Nf1 Be6 12. Bxe6 Rxe6"
  }
];

test("1,000-game Hikaru + Magnus SQLite fixture keeps cold Games and Openings queries within strict latency budgets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chessticize-gm-1000-"));
  const dbPath = path.join(dir, "hikaru-magnus-1000.sqlite");

  try {
    const baseMs = Date.parse("2026-11-28T12:00:00.000Z");
    const store = new SQLiteStore(dbPath);
    store.migrate();
    const service = new PracticeService(store);

    const drafts = [];
    for (let i = 0; i < 1000; i += 1) {
      const isHikaru = i < 600;
      const platform = isHikaru ? ("chess_com" as const) : ("lichess" as const);
      const username = isHikaru ? "Hikaru" : "DrNykterstein";
      const userColor = i % 2 === 0 ? ("w" as const) : ("b" as const);
      const winner =
        i % 5 === 0
          ? ("none" as const)
          : i % 3 === 0
            ? userColor === "w"
              ? ("b" as const)
              : ("w" as const)
            : userColor;
      const result = winner === "none" ? "1/2-1/2" : winner === "w" ? "1-0" : "0-1";
      const opening = GM_OPENING_LINES[i % GM_OPENING_LINES.length]!;
      const opponent = isHikaru ? `Magnus_Sim_${i % 50}` : `Hikaru_Sim_${i % 50}`;
      drafts.push({
        id: `${platform}:${username}:g${i}`,
        platform,
        username,
        userColor,
        white: { username: userColor === "w" ? username : opponent, rating: 3180 + (i % 90), isAi: false },
        black: { username: userColor === "b" ? username : opponent, rating: 3150 + (i % 90), isAi: false },
        timeControl: i % 3 === 0 ? "180+0" : "600+0",
        timeClass: i % 3 === 0 ? ("blitz" as const) : ("rapid" as const),
        rated: true,
        winner,
        termination: "resign" as const,
        playedAt: new Date(baseMs - i * 3_600_000).toISOString(),
        pgn: `[Event "Titled Tuesday"]\n[Result "${result}"]\n\n${opening.moves} ${result}\n`,
        openingName: opening.name
      });
    }

    const syncedAt = new Date(baseMs).toISOString();
    service.upsertLinkedAccount({
      platform: "chess_com",
      username: "Hikaru",
      lastSyncedAt: syncedAt,
      createdAt: new Date(baseMs - 86_400_000).toISOString()
    });
    service.upsertLinkedAccount({
      platform: "lichess",
      username: "DrNykterstein",
      lastSyncedAt: syncedAt,
      createdAt: new Date(baseMs - 86_400_000).toISOString()
    });
    service.upsertImportedGames(drafts, syncedAt);

    const puzzleThemes = [
      ["fork", "middlegame"],
      ["pin", "opening"],
      ["hangingPiece", "middlegame"],
      ["mateIn2", "endgame"],
      ["discoveredAttack", "tactics"]
    ];
    for (let i = 0; i < 700; i += 1) {
      const game = drafts[i]!;
      store.saveGamePlyEvaluations(
        game.id,
        [
          {
            gameId: game.id,
            ply: 10,
            moveNumber: 5,
            color: "w",
            uci: "c2c3",
            san: "c3",
            fenBefore: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            fenAfter: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            evalKind: "cp",
            whiteScore: 20,
            sideToMoveScore: 20,
            whiteWinPercent: 52,
            moverWinPercentBefore: 52,
            moverWinPercentAfter: 51,
            winPercentLoss: 1,
            bestMove: "c2c3",
            classification: "good",
            clockBucket: "deliberate",
            isKeyMomentCandidate: false,
            fromPreExistingEval: false,
            deepVerified: true
          }
        ],
        {
          analysisStatus: "complete",
          analysisCheckpointPly: 24,
          whiteAccuracy: 91,
          blackAccuracy: 89
        }
      );
      store.replaceGameUserPuzzles(
        game.id,
        [
          {
            idSeed: `line_${i}`,
            ply: 14,
            moveNumber: 7,
            puzzleKind: "line",
            momentKind: "own_blunder_punished",
            userColor: game.userColor,
            puzzleColor: "w",
            initialFen: "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 8",
            solutionMoves: ["c3d5", "e6d5", "d3h7"],
            prevCp: 20,
            cp: 280,
            winChanceSwing: 18,
            themes: puzzleThemes[i % puzzleThemes.length]!,
            lengthTag: "short",
            phaseTag: "middlegame",
            estimatedRating: 1700 + (i % 400),
            ratingSource: "sf_heuristic_v2",
            caliberScore: 0.85
          },
          {
            idSeed: `duel_${i}`,
            ply: 20,
            moveNumber: 10,
            puzzleKind: "arrow_duel",
            momentKind: "own_mistake_punished",
            userColor: game.userColor,
            puzzleColor: "w",
            initialFen: "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 8",
            solutionMoves: ["c3d5", "a2a3"],
            prevCp: 10,
            cp: 180,
            winChanceSwing: 12,
            themes: puzzleThemes[(i + 1) % puzzleThemes.length]!,
            lengthTag: "oneMove",
            phaseTag: "middlegame",
            estimatedRating: 1600 + (i % 400),
            ratingSource: "sf_heuristic_v2",
            caliberScore: 0.72
          }
        ],
        { timeClass: game.timeClass, playedAt: game.playedAt, nowIso: syncedAt }
      );
    }

    for (let i = 0; i < 1200; i += 1) {
      service.saveOpeningNodeEval({
        fenKey: `rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - #${i}`,
        depth: 13,
        lines: [
          {
            move: "e7e5",
            score: { kind: "cp", whiteCentipawns: 20, sideToMoveCentipawns: -20 },
            pv: ["e7e5", "g1f3", "b8c6"]
          },
          {
            move: "c7c5",
            score: { kind: "cp", whiteCentipawns: 25, sideToMoveCentipawns: -25 },
            pv: ["c7c5", "g1f3", "d7d6"]
          }
        ],
        maiaRatingBand: 1600,
        maiaMoveProbabilities: { e7e5: 0.35, c7c5: 0.3 },
        updatedAt: syncedAt
      });
    }

    // Prime persistent opening_game_moves + opening_repertoire_cache
    const initialSnapshot = service.getOpeningRepertoireSnapshot({ excludeBotGames: true });
    assert.equal(initialSnapshot.analysis.totalGames, 1000);
    store.close();

    // Cold reopen simulating a fresh app launch
    const coldStore = new SQLiteStore(dbPath);
    coldStore.migrate();
    const coldService = new PracticeService(coldStore);

    const tSummary0 = performance.now();
    const summary = coldService.getImportedGamesSummary();
    const summaryMs = performance.now() - tSummary0;

    const tPage0 = performance.now();
    const firstPage = coldService.listImportedGames({ omitPgn: true, limit: 20 });
    const firstPageMs = performance.now() - tPage0;

    const tCount0 = performance.now();
    const puzzleCount = coldService.countUserPuzzles();
    const puzzleCountMs = performance.now() - tCount0;

    const tSnapCold0 = performance.now();
    const coldSnap = coldService.peekCachedOpeningRepertoireSnapshot({ excludeBotGames: true });
    const snapColdMs = performance.now() - tSnapCold0;

    const tEvalsCold0 = performance.now();
    const evalsMap = coldService.getOpeningNodeEvalsMap();
    const evalsColdMs = performance.now() - tEvalsCold0;

    const tSnapWarm0 = performance.now();
    const warmSnap = coldService.peekCachedOpeningRepertoireSnapshot({ excludeBotGames: true });
    const snapWarmMs = performance.now() - tSnapWarm0;

    const tEvalsWarm0 = performance.now();
    const warmEvals = coldService.getOpeningNodeEvalsMap();
    const evalsWarmMs = performance.now() - tEvalsWarm0;

    const analyzed = coldService.listImportedGames({ analysisStatus: "analyzed", omitPgn: true });
    const allPuzzles = coldService.listUserPuzzles();
    const tDiag0 = performance.now();
    const diagnosis = diagnoseInGameWeaknesses({ games: analyzed, puzzles: allPuzzles });
    const diagMs = performance.now() - tDiag0;

    assert.equal(summary.totalCount, 1000);
    assert.equal(summary.distinctAccounts.length, 2);
    assert.equal(firstPage.length, 20);
    assert.equal(puzzleCount, 1400);
    assert.ok(coldSnap !== null);
    assert.equal(coldSnap, warmSnap);
    assert.equal(evalsMap.size, 1200);
    assert.equal(evalsMap, warmEvals);
    assert.ok(diagnosis.analyzedGameCount === 700);

    // Generous CI budgets that still catch any accidental full-table PGN scan or uncached rebuild
    assert.ok(summaryMs < 50, `getImportedGamesSummary took ${summaryMs.toFixed(1)}ms (expected < 50ms)`);
    assert.ok(firstPageMs < 50, `listImportedGames(limit:20) took ${firstPageMs.toFixed(1)}ms (expected < 50ms)`);
    assert.ok(puzzleCountMs < 30, `countUserPuzzles took ${puzzleCountMs.toFixed(1)}ms (expected < 30ms)`);
    assert.ok(snapColdMs < 200, `cold opening snapshot hit took ${snapColdMs.toFixed(1)}ms (expected < 200ms)`);
    assert.ok(evalsColdMs < 150, `cold opening eval map load took ${evalsColdMs.toFixed(1)}ms (expected < 150ms)`);
    assert.ok(snapWarmMs < 10, `warm opening snapshot hit took ${snapWarmMs.toFixed(1)}ms (expected < 10ms)`);
    assert.ok(evalsWarmMs < 5, `warm opening eval map hit took ${evalsWarmMs.toFixed(1)}ms (expected < 5ms)`);
    assert.ok(diagMs < 150, `diagnoseInGameWeaknesses(700g, 1400p) took ${diagMs.toFixed(1)}ms (expected < 150ms)`);

    // Verify linked account lastSyncedAt persisted across cold reopen for 10-minute cooldown
    const linked = coldService.listLinkedAccounts();
    assert.equal(linked.length, 2);
    assert.ok(linked.every((acc) => acc.lastSyncedAt === syncedAt));

    coldStore.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
