import { Chess } from "chess.js";
import {
  buildRepertoireBreadcrumbs,
  normalizeRepertoireFenKey,
  USER_GAME_PUZZLE_ID_PREFIX,
  type OpeningRepertoireTree,
  type Puzzle,
  type RepertoireColor,
  type RepertoireEngineLine,
  type RepertoireFinding,
  type RepertoireNodeEvalInput,
  type RepertoireNodeMaiaInput
} from "../../core/src/index.ts";
import {
  storedUserPuzzleToPuzzle,
  type StoredUserPuzzle
} from "./game-review-store.ts";

export type OpeningPuzzleKind = StoredUserPuzzle["puzzleKind"];

/**
 * Device-local cached evaluation for a single normalized opening FEN node
 * (Stockfish MultiPV lines + optional rating-band Maia2 move probabilities).
 * Excluded from CloudKit ProgressV2 / GamesV1 sync because it is deterministically
 * recomputable on-device from local Stockfish + bundled Maia2.
 */
export interface StoredOpeningNodeEval {
  fenKey: string;
  depth: number;
  lines: readonly RepertoireEngineLine[];
  maiaRatingBand?: number;
  maiaMoveProbabilities?: Readonly<Record<string, number>>;
  updatedAt: string;
}

/**
 * Durable device-local opening reinforcement puzzle (Contrastive Arrow Duel or
 * Short-Line Drill). Owned by the opening repertoire rather than a single
 * `imported_games` row so re-analyzing or deleting one game never wipes it and
 * SQLite foreign keys are never violated.
 */
export interface StoredOpeningPuzzle {
  id: string;
  fenKey: string;
  color: RepertoireColor;
  ply: number;
  moveNumber: number;
  puzzleKind: OpeningPuzzleKind;
  initialFen: string;
  solutionMoves: readonly string[];
  stockfishEval?: number;
  stockfishBestMove?: string;
  stockfishEvalAfterFirstMove?: number;
  punishmentLine?: readonly string[];
  themes: readonly string[];
  rating: number;
  caliberScore?: number;
  canonicalLine?: string;
  sampleGameId?: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
}

export interface OpeningPuzzleFilter {
  includeArchived?: boolean;
  puzzleKind?: OpeningPuzzleKind;
  fenKey?: string;
  themes?: readonly string[];
}

export const OPENING_PUZZLE_ID_PREFIX = `${USER_GAME_PUZZLE_ID_PREFIX}op_`;

function fnv1a64Hex(input: string, seed: bigint): string {
  let hash = seed;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Deterministic, collision-free puzzle ID computed from the FULL normalized FEN
 * and graded move identity (never truncating FENs).
 */
export function openingPuzzleIdFor(params: {
  color: RepertoireColor;
  fenKey: string;
  playedUci?: string;
  bestUci?: string;
  puzzleKind: OpeningPuzzleKind;
}): string {
  const input = `${params.color}|${params.puzzleKind}|${params.fenKey}|${params.playedUci ?? ""}|${params.bestUci ?? ""}`;
  const high = fnv1a64Hex(input, 0xcbf29ce484222325n);
  const low = fnv1a64Hex(`op2|${input}`, 0x84222325cbf29ce4n);
  return `${OPENING_PUZZLE_ID_PREFIX}${high}${low.slice(0, 8)}`;
}

export function isOpeningPuzzleId(puzzleId: string): boolean {
  return puzzleId.startsWith(OPENING_PUZZLE_ID_PREFIX);
}

/**
 * Self-heal legacy Round-2 opening puzzles that stored Arrow Duel moves as `[bestMove, wrongMove]`
 * instead of `[wrongMove, ...punishmentLine]`. Preserves puzzle ID and Review enrollment.
 */
export function normalizeStoredOpeningPuzzle(stored: StoredOpeningPuzzle): StoredOpeningPuzzle {
  if (
    stored.puzzleKind === "arrow_duel" &&
    stored.stockfishBestMove &&
    stored.solutionMoves.length >= 2 &&
    stored.solutionMoves[0]?.trim().toLowerCase() === stored.stockfishBestMove.trim().toLowerCase()
  ) {
    const wrongMove = stored.solutionMoves[1]!;
    if (wrongMove.trim().toLowerCase() === stored.stockfishBestMove.trim().toLowerCase()) {
      return stored;
    }
    const punishment = stored.punishmentLine && stored.punishmentLine.length > 0
      ? [...stored.punishmentLine]
      : [];
    return {
      ...stored,
      solutionMoves: [wrongMove, ...punishment]
    };
  }
  return stored;
}

export function storedOpeningPuzzleToUserPuzzle(
  rawStored: StoredOpeningPuzzle
): StoredUserPuzzle {
  const stored = normalizeStoredOpeningPuzzle(rawStored);
  const themes = stored.themes.includes("opening")
    ? [...stored.themes]
    : ["opening", ...stored.themes];
  return {
    id: stored.id,
    gameId: stored.sampleGameId ?? stored.id,
    gamePly: stored.ply,
    gameMoveNumber: stored.moveNumber,
    puzzleKind: stored.puzzleKind,
    momentKind: "own_mistake_punished",
    initialFen: stored.initialFen,
    solutionMoves: [...stored.solutionMoves],
    ...(stored.stockfishEval !== undefined ? { stockfishEval: stored.stockfishEval } : {}),
    ...(stored.stockfishBestMove !== undefined
      ? { stockfishBestMove: stored.stockfishBestMove }
      : {}),
    ...(stored.stockfishEvalAfterFirstMove !== undefined
      ? { stockfishEvalAfterFirstMove: stored.stockfishEvalAfterFirstMove }
      : {}),
    ...(stored.punishmentLine !== undefined
      ? { punishmentLine: [...stored.punishmentLine] }
      : {}),
    themes,
    rating: stored.rating,
    ratingSource: "game_anchor",
    ...(stored.canonicalLine !== undefined ? { opponentName: stored.canonicalLine } : {}),
    playedAt: stored.updatedAt,
    timeClass: "opening",
    ...(stored.caliberScore !== undefined ? { caliberScore: stored.caliberScore } : {}),
    createdAt: stored.createdAt,
    archived: stored.archived
  };
}

export function storedOpeningPuzzleToPuzzle(stored: StoredOpeningPuzzle): Puzzle {
  return storedUserPuzzleToPuzzle(storedOpeningPuzzleToUserPuzzle(stored));
}

function tryPlayUciOnChess(chess: Chess, uci: string | undefined): boolean {
  if (!uci || uci.length < 4) return false;
  try {
    const mv = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci[4] ? { promotion: uci[4] } : {})
    });
    return Boolean(mv);
  } catch {
    return false;
  }
}

/**
 * Canonical production builder turning an opening `RepertoireFinding` into a playable
 * `StoredOpeningPuzzle` that satisfies `puzzle-session.ts`'s exact trainer contracts:
 *
 * - **Arrow Duel (`active_leak`)**: `initialFen` is the decision position (`finding.fullFen`),
 *   `solutionMoves[0]` is the **habitual wrong move** (`finding.playedUci`) followed by the
 *   refutation PV, and `stockfishBestMove` is the **recommended best move** (`finding.bestUci`).
 * - **Standard Line (`practical_blind_spot`)**: `initialFen` is the position **before** the
 *   opponent's setup move (`prevStep.fullFen`), `solutionMoves[0]` is the opponent's auto-played
 *   setup move, `solutionMoves[1]` is `finding.bestUci`, optionally followed by `[oppReply, userFollowUp]`
 *   from `bestPvUci` (always even length >= 2 so the player always has at least one move to solve).
 */
export function buildOpeningPuzzleFromFinding(params: {
  finding: RepertoireFinding;
  tree: OpeningRepertoireTree;
  estimatedRating: number;
  nowIso: string;
  existingCreatedAt?: string;
  expectedOpponentReplies?: readonly { uci: string }[];
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
}): StoredOpeningPuzzle | null {
  const {
    finding,
    tree,
    estimatedRating,
    nowIso,
    existingCreatedAt,
    expectedOpponentReplies,
    evalByFen
  } = params;
  if (!finding.bestUci) {
    return null;
  }

  const isDuel = Boolean(
    finding.quadrant === "active_leak" &&
      finding.playedUci &&
      finding.playedUci !== finding.bestUci
  );
  const puzzleKind: OpeningPuzzleKind = isDuel ? "arrow_duel" : "line";

  const bestEvalWhite =
    finding.evalBeforeUserCp !== undefined
      ? finding.color === "w"
        ? finding.evalBeforeUserCp
        : -finding.evalBeforeUserCp
      : 0;
  const blunderEvalWhite =
    finding.evalAfterUserCp !== undefined
      ? finding.color === "w"
        ? finding.evalAfterUserCp
        : -finding.evalAfterUserCp
      : bestEvalWhite;

  const id = openingPuzzleIdFor({
    color: finding.color,
    fenKey: finding.fenKey,
    ...(finding.playedUci ? { playedUci: finding.playedUci } : {}),
    bestUci: finding.bestUci,
    puzzleKind
  });

  if (isDuel) {
    const playedUci = finding.playedUci!;
    const chess = new Chess(finding.fullFen);
    if (!tryPlayUciOnChess(chess, playedUci)) {
      return null;
    }
    const validRefutation: string[] = [];
    for (const uci of finding.refutationPvUci ?? []) {
      if (!tryPlayUciOnChess(chess, uci)) break;
      validRefutation.push(uci);
    }
    const bestCheck = new Chess(finding.fullFen);
    if (!tryPlayUciOnChess(bestCheck, finding.bestUci)) {
      return null;
    }

    return {
      id,
      fenKey: finding.fenKey,
      color: finding.color,
      ply: finding.ply,
      moveNumber: Math.max(1, Math.floor(finding.ply / 2) + 1),
      puzzleKind: "arrow_duel",
      initialFen: finding.fullFen,
      // Arrow Duel convention (`puzzle-session.ts:86`): solutionMoves[0] is the wrong move,
      // stockfishBestMove is the correct move!
      solutionMoves: [playedUci, ...validRefutation],
      stockfishEval: bestEvalWhite,
      stockfishBestMove: finding.bestUci,
      stockfishEvalAfterFirstMove: blunderEvalWhite,
      ...(validRefutation.length > 0 ? { punishmentLine: validRefutation } : {}),
      themes: ["opening"],
      rating: Math.round(estimatedRating),
      caliberScore: Math.round(finding.priorityScore),
      canonicalLine: finding.canonicalLine,
      ...(finding.sampleGameIds[0] ? { sampleGameId: finding.sampleGameIds[0] } : {}),
      createdAt: existingCreatedAt ?? nowIso,
      updatedAt: nowIso,
      archived: false
    };
  }

  // Standard line puzzle: must start from parent FEN with opponent setup move at index 0
  // so `beginLinePuzzle` auto-plays index 0 and expects the user to play `finding.bestUci` at index 1.
  const crumbs = buildRepertoireBreadcrumbs(tree, finding.fenKey, finding.canonicalLine);
  if (crumbs.length < 2) {
    return null;
  }
  const lastStep = crumbs[crumbs.length - 1];
  const prevStep = crumbs[crumbs.length - 2];
  if (!lastStep?.moveUci || !prevStep?.fullFen) {
    return null;
  }

  const chess = new Chess(prevStep.fullFen);
  if (!tryPlayUciOnChess(chess, lastStep.moveUci)) {
    return null;
  }
  if (normalizeRepertoireFenKey(chess.fen()) !== finding.fenKey) {
    return null;
  }
  if (!tryPlayUciOnChess(chess, finding.bestUci)) {
    return null;
  }

  const solutionMoves: string[] = [lastStep.moveUci, finding.bestUci];
  // Prefer the top Maia/observed human reply when a legal engine follow-up is known;
  // otherwise fall back to Stockfish's principal variation [oppReply, userFollowUp].
  const afterBestKey = normalizeRepertoireFenKey(chess.fen());
  const rankedReplies: string[] = [];
  if (expectedOpponentReplies && expectedOpponentReplies.length > 0) {
    for (const r of expectedOpponentReplies) rankedReplies.push(r.uci);
  } else {
    const afterBestMaia = evalByFen?.get(afterBestKey)?.maiaMoveProbabilities;
    if (afterBestMaia) {
      const sortedMaia = Object.entries(afterBestMaia).sort((a, b) => b[1] - a[1]);
      for (const [uci] of sortedMaia) rankedReplies.push(uci);
    }
  }
  let extended = false;
  for (const replyUci of rankedReplies) {
    const branch = new Chess(chess.fen());
    if (!tryPlayUciOnChess(branch, replyUci)) continue;
    let userFollowUp: string | undefined;
    if (
      finding.bestPvUci &&
      finding.bestPvUci.length >= 3 &&
      finding.bestPvUci[1]?.toLowerCase() === replyUci.toLowerCase()
    ) {
      userFollowUp = finding.bestPvUci[2];
    } else {
      const afterReplyKey = normalizeRepertoireFenKey(branch.fen());
      userFollowUp = evalByFen?.get(afterReplyKey)?.lines[0]?.move;
    }
    if (userFollowUp && tryPlayUciOnChess(branch, userFollowUp)) {
      solutionMoves.push(replyUci, userFollowUp);
      extended = true;
      break;
    }
  }
  if (!extended && finding.bestPvUci && finding.bestPvUci.length >= 3) {
    const oppReply = finding.bestPvUci[1];
    const userFollowUp = finding.bestPvUci[2];
    if (tryPlayUciOnChess(chess, oppReply) && tryPlayUciOnChess(chess, userFollowUp)) {
      solutionMoves.push(oppReply!, userFollowUp!);
    }
  }

  return {
    id,
    fenKey: finding.fenKey,
    color: finding.color,
    ply: finding.ply,
    moveNumber: Math.max(1, Math.floor(finding.ply / 2) + 1),
    puzzleKind: "line",
    initialFen: prevStep.fullFen,
    solutionMoves,
    stockfishEval: bestEvalWhite,
    stockfishBestMove: finding.bestUci,
    themes: ["opening"],
    rating: Math.round(estimatedRating),
    caliberScore: Math.round(finding.priorityScore),
    canonicalLine: finding.canonicalLine,
    ...(finding.sampleGameIds[0] ? { sampleGameId: finding.sampleGameIds[0] } : {}),
    createdAt: existingCreatedAt ?? nowIso,
    updatedAt: nowIso,
    archived: false
  };
}

function lineScoreWhiteCp(line: RepertoireEngineLine | undefined): number | undefined {
  if (!line) return undefined;
  const s = line.score;
  if (s.kind === "cp") return s.whiteCentipawns;
  return s.whiteMate > 0 ? 10_000 : -10_000;
}

/**
 * Builds the companion Arrow Duel for a verified Negative-Transfer Sibling position:
 * on `sibling.fullFen`, `sibling.sharedMoveUci` IS the sound move, contrasted against
 * `finding.bestUci` (or a secondary non-best move on the sibling position) so the player
 * practices BOTH halves of the contrastive pair.
 */
export function buildContrastiveSiblingDuelFromFinding(params: {
  finding: RepertoireFinding;
  tree: OpeningRepertoireTree;
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
  estimatedRating: number;
  nowIso: string;
  existingCreatedAt?: string;
}): StoredOpeningPuzzle | null {
  const { finding, tree, evalByFen, estimatedRating, nowIso, existingCreatedAt } = params;
  const sibling = finding.negativeTransferSibling;
  if (
    finding.quadrant !== "active_leak" ||
    !sibling ||
    !sibling.engineVerified ||
    !finding.bestUci
  ) {
    return null;
  }

  const correctUci = sibling.sharedMoveUci.trim().toLowerCase();
  const checkCorrect = new Chess(sibling.fullFen);
  if (!tryPlayUciOnChess(checkCorrect, correctUci)) {
    return null;
  }

  const siblingEval = evalByFen?.get(sibling.fenKey);
  const sign = finding.color === "w" ? 1 : -1;
  const bestLine = siblingEval?.lines[0];
  const correctLine = siblingEval?.lines.find((l) => l.move.toLowerCase() === correctUci);
  const correctWhiteCp = lineScoreWhiteCp(correctLine ?? bestLine) ?? 0;
  const correctUserCp = correctWhiteCp * sign;

  const isAcceptableDistractor = (candidate: string | undefined): candidate is string => {
    if (!candidate) return false;
    const norm = candidate.trim().toLowerCase();
    if (norm === correctUci) return false;
    const probe = new Chess(sibling.fullFen);
    if (!tryPlayUciOnChess(probe, norm)) return false;
    if (siblingEval && siblingEval.lines.length > 0) {
      const topMove = siblingEval.lines[0]?.move.toLowerCase();
      if (topMove === norm && topMove !== correctUci) {
        return false;
      }
      const candLine = siblingEval.lines.find((l) => l.move.toLowerCase() === norm);
      const candWhiteCp = lineScoreWhiteCp(candLine);
      if (candWhiteCp !== undefined && candWhiteCp * sign > correctUserCp + 15) {
        return false;
      }
    }
    return true;
  };

  const candidates: string[] = [finding.bestUci];
  if (siblingEval) {
    for (const line of siblingEval.lines.slice(1)) {
      candidates.push(line.move);
    }
  }
  const siblingNode = tree.nodes[sibling.fenKey];
  if (siblingNode) {
    for (const edge of siblingNode.moves) {
      candidates.push(edge.uci);
    }
  }

  const distractorUci = candidates.find(isAcceptableDistractor)?.trim().toLowerCase();
  if (!distractorUci) {
    return null;
  }

  const afterDistractor = new Chess(sibling.fullFen);
  tryPlayUciOnChess(afterDistractor, distractorUci);
  const afterDistractorKey = normalizeRepertoireFenKey(afterDistractor.fen());
  const afterDistractorEval = evalByFen?.get(afterDistractorKey);
  const validRefutation: string[] = [];
  for (const uci of afterDistractorEval?.lines[0]?.pv ?? []) {
    if (!tryPlayUciOnChess(afterDistractor, uci)) break;
    validRefutation.push(uci);
  }
  const blunderWhiteCp = lineScoreWhiteCp(afterDistractorEval?.lines[0]) ?? correctWhiteCp;

  const id = openingPuzzleIdFor({
    color: finding.color,
    fenKey: sibling.fenKey,
    playedUci: distractorUci,
    bestUci: correctUci,
    puzzleKind: "arrow_duel"
  });

  const ply = siblingNode?.minPly ?? finding.ply;
  return {
    id,
    fenKey: sibling.fenKey,
    color: finding.color,
    ply,
    moveNumber: Math.max(1, Math.floor(ply / 2) + 1),
    puzzleKind: "arrow_duel",
    initialFen: sibling.fullFen,
    solutionMoves: [distractorUci, ...validRefutation],
    stockfishEval: correctWhiteCp,
    stockfishBestMove: correctUci,
    stockfishEvalAfterFirstMove: blunderWhiteCp,
    ...(validRefutation.length > 0 ? { punishmentLine: validRefutation } : {}),
    themes: ["opening", "contrastive_pair"],
    rating: Math.round(estimatedRating),
    caliberScore: Math.round(finding.priorityScore),
    canonicalLine: sibling.canonicalLine,
    createdAt: existingCreatedAt ?? nowIso,
    updatedAt: nowIso,
    archived: false
  };
}

export interface OpeningRepertoireStore {
  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined;
  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[];
  upsertOpeningNodeEval(record: StoredOpeningNodeEval): void;
  deleteOpeningNodeEvals(): void;
  upsertOpeningPuzzle(record: StoredOpeningPuzzle): StoredOpeningPuzzle;
  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined;
  listOpeningPuzzles(filter?: OpeningPuzzleFilter): StoredOpeningPuzzle[];
  archiveOpeningPuzzle(puzzleId: string, archived?: boolean): void;
}

export function toRepertoireNodeEvalInput(
  record: StoredOpeningNodeEval
): RepertoireNodeEvalInput {
  return {
    fenKey: record.fenKey,
    lines: record.lines
  };
}

export function toRepertoireNodeMaiaInput(
  record: StoredOpeningNodeEval
): RepertoireNodeMaiaInput | undefined {
  if (!record.maiaMoveProbabilities) {
    return undefined;
  }
  return {
    fenKey: record.fenKey,
    ...(record.maiaRatingBand !== undefined ? { ratingBand: record.maiaRatingBand } : {}),
    moveProbabilities: record.maiaMoveProbabilities
  };
}
