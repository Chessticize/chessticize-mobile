import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { ImportedGameDraft } from "../../core/src/index.ts";
import { PracticeService } from "../src/practice-service.ts";
import type { PracticeStore } from "../src/practice-store.ts";

export const HIKARU_MAGNUS_1000_BASE_NOW_MS = Date.parse("2026-11-28T12:00:00.000Z");
export const HIKARU_MAGNUS_1000_SYNCED_AT = new Date(HIKARU_MAGNUS_1000_BASE_NOW_MS).toISOString();

const FIXTURE_RELATIVE_PATH = "fixtures/game-review/hikaru-magnus-1000.json.gz";

let cachedGames: readonly ImportedGameDraft[] | null = null;

function resolveFixturePath(): string {
  let dir = process.cwd();
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.resolve(dir, FIXTURE_RELATIVE_PATH);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error(
    `Could not locate ${FIXTURE_RELATIVE_PATH} walking upward from ${process.cwd()}`
  );
}

/**
 * Loads the 1,000 distinct real GM games (533 Hikaru Chess.com + 467 Magnus Carlsen Lichess)
 * captured via the production importers, cached in-memory across tests in the same process.
 */
export function loadHikaruMagnus1000Games(): readonly ImportedGameDraft[] {
  if (cachedGames) {
    return cachedGames;
  }
  const gz = fs.readFileSync(resolveFixturePath());
  const parsed = JSON.parse(zlib.gunzipSync(gz).toString("utf8")) as ImportedGameDraft[];
  if (parsed.length !== 1000) {
    throw new Error(`Expected 1,000 real games in fixture, got ${parsed.length}`);
  }
  cachedGames = parsed;
  return cachedGames;
}

export interface SeedReal1000CorpusOptions {
  /** Number of games to mark analyzed with realistic ply evaluations & puzzles (default: 700). */
  analyzedGameCount?: number;
  /** Number of ply evaluations stored per analyzed game (default: 60). */
  pliesPerAnalyzedGame?: number;
  /** Number of real opening tree nodes to populate with Stockfish + Maia evals (default: 1500). */
  openingEvalCount?: number;
  /** Number of saved opening puzzles to seed (default: 40). */
  openingPuzzleCount?: number;
  /** Whether to prime opening_game_moves + opening_repertoire_cache (default: true). */
  primeOpeningCache?: boolean;
}

export interface SeedReal1000CorpusStats {
  totalGames: number;
  uniquePgns: number;
  uniqueOpenings: number;
  analyzedGames: number;
  plyEvalRows: number;
  userPuzzleRows: number;
  openingPuzzleRows: number;
  openingEvalRows: number;
  whiteTreeNodes: number;
  blackTreeNodes: number;
}

const PUZZLE_THEMES = [
  ["fork", "middlegame"],
  ["pin", "opening"],
  ["hangingPiece", "middlegame"],
  ["mateIn2", "endgame"],
  ["discoveredAttack", "tactics"]
] as const;

export function seedHikaruMagnus1000Corpus(
  store: PracticeStore,
  service: PracticeService,
  options: SeedReal1000CorpusOptions = {}
): SeedReal1000CorpusStats {
  const analyzedGameCount = options.analyzedGameCount ?? 700;
  const pliesPerAnalyzedGame = options.pliesPerAnalyzedGame ?? 60;
  const openingEvalCount = options.openingEvalCount ?? 1500;
  const openingPuzzleCount = options.openingPuzzleCount ?? 40;
  const primeOpeningCache = options.primeOpeningCache ?? true;

  const games = loadHikaruMagnus1000Games();
  const syncedAt = HIKARU_MAGNUS_1000_SYNCED_AT;
  const createdAt = new Date(HIKARU_MAGNUS_1000_BASE_NOW_MS - 86_400_000).toISOString();

  service.upsertLinkedAccount({
    platform: "chess_com",
    username: "Hikaru",
    lastSyncedAt: syncedAt,
    createdAt
  });
  service.upsertLinkedAccount({
    platform: "lichess",
    username: "DrNykterstein",
    lastSyncedAt: syncedAt,
    createdAt
  });
  service.upsertImportedGames(games, syncedAt);

  let plyEvalRows = 0;
  let userPuzzleRows = 0;
  for (let i = 0; i < analyzedGameCount; i += 1) {
    const game = games[i]!;
    const plies = [];
    for (let plyIdx = 0; plyIdx < pliesPerAnalyzedGame; plyIdx += 1) {
      plies.push({
        gameId: game.id,
        ply: plyIdx + 1,
        moveNumber: Math.floor(plyIdx / 2) + 1,
        color: plyIdx % 2 === 0 ? ("w" as const) : ("b" as const),
        uci: "e2e4",
        san: "e4",
        fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        fenAfter: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        evalKind: "cp" as const,
        whiteScore: 20,
        sideToMoveScore: 20,
        whiteWinPercent: 52,
        moverWinPercentBefore: 52,
        moverWinPercentAfter: 51,
        winPercentLoss: 1,
        bestMove: "e2e4",
        classification: "good" as const,
        clockBucket: "deliberate" as const,
        isKeyMomentCandidate: false,
        fromPreExistingEval: false,
        deepVerified: true
      });
    }
    store.saveGamePlyEvaluations(game.id, plies, {
      analysisStatus: "complete",
      analysisCheckpointPly: pliesPerAnalyzedGame,
      whiteAccuracy: 91,
      blackAccuracy: 89
    });
    plyEvalRows += plies.length;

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
          themes: [...PUZZLE_THEMES[i % PUZZLE_THEMES.length]!],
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
          themes: [...PUZZLE_THEMES[(i + 1) % PUZZLE_THEMES.length]!],
          lengthTag: "oneMove",
          phaseTag: "middlegame",
          estimatedRating: 1600 + (i % 400),
          ratingSource: "sf_heuristic_v2",
          caliberScore: 0.72
        }
      ],
      { timeClass: game.timeClass, playedAt: game.playedAt, nowIso: syncedAt }
    );
    userPuzzleRows += 2;
  }

  let whiteTreeNodes = 0;
  let blackTreeNodes = 0;
  let openingEvalRows = 0;
  let openingPuzzleRows = 0;

  if (primeOpeningCache) {
    const initialSnap = service.getOpeningRepertoireSnapshot({ excludeBotGames: true });
    const whiteKeys = Object.keys(initialSnap.trees.white.nodes);
    const blackKeys = Object.keys(initialSnap.trees.black.nodes);
    const half = Math.ceil(openingEvalCount / 2);
    const realFenKeys = new Set<string>([
      ...whiteKeys.slice(0, half),
      ...blackKeys.slice(0, half)
    ]);
    for (const fenKey of realFenKeys) {
      const treeNode =
        initialSnap.trees.white.nodes[fenKey] ?? initialSnap.trees.black.nodes[fenKey];
      const turn = treeNode?.turn ?? (fenKey.includes(" w ") ? "w" : "b");
      const firstMove = treeNode?.moves[0]?.uci ?? (turn === "w" ? "e2e4" : "e7e5");
      const secondMove =
        treeNode?.moves[1]?.uci ??
        (firstMove === (turn === "w" ? "e2e4" : "e7e5")
          ? turn === "w"
            ? "d2d4"
            : "c7c5"
          : turn === "w"
            ? "e2e4"
            : "e7e5");
      const sideCp = turn === "w" ? 20 : -20;
      service.saveOpeningNodeEval({
        fenKey,
        depth: 13,
        lines: [
          {
            move: firstMove,
            score: { kind: "cp", whiteCentipawns: 20, sideToMoveCentipawns: sideCp },
            pv: [firstMove]
          },
          {
            move: secondMove,
            score: { kind: "cp", whiteCentipawns: 15, sideToMoveCentipawns: turn === "w" ? 15 : -15 },
            pv: [secondMove]
          }
        ],
        maiaRatingBand: 1600,
        maiaMoveProbabilities: { [firstMove]: 0.35, [secondMove]: 0.3 },
        updatedAt: syncedAt
      });
      openingEvalRows += 1;
    }

    const primed = service.getOpeningRepertoireSnapshot({ excludeBotGames: true });
    whiteTreeNodes = Object.keys(primed.trees.white.nodes).length;
    blackTreeNodes = Object.keys(primed.trees.black.nodes).length;

    const fenKeyList = [...realFenKeys];
    for (let i = 0; i < Math.min(openingPuzzleCount, fenKeyList.length); i += 1) {
      const fenKey = fenKeyList[i]!;
      const node =
        primed.trees.white.nodes[fenKey] ?? primed.trees.black.nodes[fenKey];
      const fullFen =
        node?.fullFen ??
        "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 8";
      service.upsertOpeningPuzzle({
        id: `op_bench_${i}`,
        fenKey,
        color: i % 2 === 0 ? "w" : "b",
        ply: node?.minPly ?? 8,
        moveNumber: Math.max(1, Math.floor((node?.minPly ?? 8) / 2) + 1),
        puzzleKind: i % 2 === 0 ? "arrow_duel" : "line",
        initialFen: fullFen,
        solutionMoves: ["e2e4", "e7e5"],
        themes: ["opening"],
        rating: 1750,
        caliberScore: 0.8,
        canonicalLine: node?.canonicalLine ?? "1. e4 e5",
        ...(games[i]?.id ? { sampleGameId: games[i]!.id } : {}),
        createdAt: syncedAt,
        updatedAt: syncedAt,
        archived: false
      });
      openingPuzzleRows += 1;
    }
  }

  return {
    totalGames: games.length,
    uniquePgns: new Set(games.map((g) => g.pgn)).size,
    uniqueOpenings: new Set(games.map((g) => g.opening ?? g.eco ?? "unknown")).size,
    analyzedGames: analyzedGameCount,
    plyEvalRows,
    userPuzzleRows,
    openingPuzzleRows,
    openingEvalRows,
    whiteTreeNodes,
    blackTreeNodes
  };
}
