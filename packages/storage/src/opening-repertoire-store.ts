import { Chess } from "chess.js";
import {
  ALREADY_WINNING_CP,
  ARROW_DUEL_DECISIVE_LOSING_BLUNDER_CP,
  ARROW_DUEL_DECISIVE_WIN_CHANCE_SWING,
  ARROW_DUEL_LARGE_SWING_CP,
  ARROW_DUEL_MATE_SCORE,
  ARROW_DUEL_MAX_STILL_WINNING_BLUNDER_CP,
  ARROW_DUEL_MIN_BEST_CP,
  ARROW_DUEL_MIN_CP_SWING,
  ARROW_DUEL_MIN_WIN_CHANCE_SWING,
  ARROW_DUEL_THROWN_WIN_BEST_CP,
  ARROW_DUEL_THROWN_WIN_MAX_BLUNDER_CP,
  MIN_OPPORTUNITY_SCORE_CP,
  WIN_CHANCE_SWING_THRESHOLD,
  buildRepertoireBreadcrumbs,
  cpScore,
  normalizeRepertoireFenKey,
  relativeScoreToCp,
  relativeWinChances,
  scoreForPov,
  shouldUpgradeOpeningChildMultiPv,
  USER_GAME_PUZZLE_ID_PREFIX,
  winPercent,
  type OpeningRepertoireTree,
  type OpeningTreeNode,
  type OpeningTriageDecision,
  type OpeningTriageStatus,
  type Puzzle,
  type RepertoireColor,
  type RepertoireEngineLine,
  type RepertoireEvalTarget,
  type RepertoireFinding,
  type RepertoireGameInput,
  type RepertoireGameOutcome,
  type RepertoireMoveInput,
  type RepertoireNodeEvalInput,
  type RepertoireNodeMaiaInput
} from "../../core/src/index.ts";
import {
  puzzleDecisionPositionKey,
  storedUserPuzzleToPuzzle,
  type StoredUserPuzzle
} from "./game-review-store.ts";

export type OpeningPuzzleKind = StoredUserPuzzle["puzzleKind"];

/**
 * Cached evaluation for a single normalized opening FEN node
 * (Stockfish MultiPV lines + optional rating-band Maia2 move probabilities).
 * Synced incrementally across devices in CloudKit `GamesV1` via deterministic
 * `opening_eval_shard` buckets so multi-device opening analysis converges monotonically.
 */
export interface StoredOpeningNodeEval {
  fenKey: string;
  depth: number;
  /** Requested Stockfish MultiPV width (legacy pre-v38 rows omit this and are treated as 3). */
  requestedMultiPv?: number;
  lines: readonly RepertoireEngineLine[];
  maiaRatingBand?: number;
  maiaMoveProbabilities?: Readonly<Record<string, number>>;
  /** True when `maiaMoveProbabilities` stores the full legal-move distribution rather than a candidate subset. */
  maiaFullLegal?: boolean;
  /** Independent timestamp of the last Maia-lane write (decoupled from Stockfish-only updates). */
  maiaUpdatedAt?: string;
  updatedAt: string;
}

export interface OpeningNodeEvalPatch {
  fenKey: string;
  stockfish?: {
    depth: number;
    requestedMultiPv: number;
    lines: readonly RepertoireEngineLine[];
  };
  maia?: {
    ratingBand: number;
    moveProbabilities: Readonly<Record<string, number>>;
    fullLegal?: boolean;
    /** Optional independent Maia write timestamp when coalesced with a later Stockfish patch. */
    updatedAt?: string;
  };
  updatedAt: string;
}

/**
 * Durable opening reinforcement puzzle (Contrastive Arrow Duel or Short-Line Drill).
 * Owned by the opening repertoire rather than a single `imported_games` row so
 * re-analyzing or deleting one game never wipes it and SQLite foreign keys are
 * never violated. Synced across devices via CloudKit `GamesV1` (`opening_puzzle`).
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
export const OPENING_COMPANION_THEME_PREFIX = "opening_companion:";

/** Extract durable companion puzzle IDs recorded on a primary opening puzzle at Review enrollment. */
export function extractCompanionOpeningPuzzleIds(themes: readonly string[]): string[] {
  const ids: string[] = [];
  for (const theme of themes) {
    if (theme.startsWith(OPENING_COMPANION_THEME_PREFIX)) {
      const id = theme.slice(OPENING_COMPANION_THEME_PREFIX.length).trim();
      if (id.length > 0 && !ids.includes(id)) {
        ids.push(id);
      }
    }
  }
  return ids;
}

/** Replace recorded companion puzzle IDs on an opening puzzle's theme list without duplicating tags. */
export function withCompanionOpeningPuzzleIds(
  themes: readonly string[],
  companionIds: readonly string[]
): string[] {
  const base = themes.filter((t) => !t.startsWith(OPENING_COMPANION_THEME_PREFIX));
  const uniqueIds = Array.from(new Set(companionIds.map((id) => id.trim()).filter((id) => id.length > 0)));
  return [...base, ...uniqueIds.map((id) => `${OPENING_COMPANION_THEME_PREFIX}${id}`)];
}

/**
 * Returns companion puzzle IDs owned by `removedPrimaryId` that are NOT still referenced
 * by any other currently-enrolled opening puzzle, so unenrolling one leak never strips
 * a shared sibling companion out from under another enrolled leak.
 */
export function removableCompanionOpeningPuzzleIds(params: {
  removedPrimaryId: string;
  allOpeningPuzzles: readonly StoredOpeningPuzzle[];
  isEnrolled: (puzzleId: string, puzzleKind: OpeningPuzzleKind) => boolean;
}): string[] {
  const { removedPrimaryId, allOpeningPuzzles, isEnrolled } = params;
  const removed = allOpeningPuzzles.find((p) => p.id === removedPrimaryId);
  if (!removed) return [];
  const candidateIds = extractCompanionOpeningPuzzleIds(removed.themes);
  if (candidateIds.length === 0) return [];

  const stillReferenced = new Set<string>();
  for (const other of allOpeningPuzzles) {
    if (other.id === removedPrimaryId || other.archived) continue;
    if (!isEnrolled(other.id, other.puzzleKind)) continue;
    for (const compId of extractCompanionOpeningPuzzleIds(other.themes)) {
      stillReferenced.add(compId);
    }
  }
  return candidateIds.filter((id) => !stillReferenced.has(id));
}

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
  const visibleThemes = stored.themes.filter(
    (theme) => !theme.startsWith(OPENING_COMPANION_THEME_PREFIX)
  );
  const themes = visibleThemes.includes("opening")
    ? [...visibleThemes]
    : ["opening", ...visibleThemes];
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
  if (
    !finding.bestUci ||
    finding.keptAsWeapon ||
    finding.dismissedFromQuadrant !== undefined ||
    finding.alreadyPlaysBestMove
  ) {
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

const MIN_CONTRASTIVE_SIBLING_WIN_GAP_PCT = 6.0;
const MIN_CONTRASTIVE_SIBLING_CP_GAP = 60;
const MAX_CONTRASTIVE_CORRECT_LOSS_PCT = 2.5;

/**
 * Builds the companion Arrow Duel for a verified Negative-Transfer Sibling position:
 * on `sibling.fullFen`, `sibling.sharedMoveUci` IS an objectively sound top move,
 * contrasted ONLY against a candidate distractor with cached Stockfish evidence that it is
 * meaningfully worse (>= 6 win% and >= 60cp worse from the user's perspective).
 * Returns `null` when no distractor meets this evidence bar so callers fall back safely
 * to the primary leak duel alone.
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
    !finding.bestUci ||
    !evalByFen
  ) {
    return null;
  }

  const siblingEval = evalByFen.get(sibling.fenKey);
  const bestLine = siblingEval?.lines[0];
  if (!siblingEval || !bestLine) {
    return null;
  }

  const correctUci = sibling.sharedMoveUci.trim().toLowerCase();
  const afterCorrect = new Chess(sibling.fullFen);
  if (!tryPlayUciOnChess(afterCorrect, correctUci)) {
    return null;
  }

  const pov = finding.color === "w" ? "white" : "black";
  const sign = finding.color === "w" ? 1 : -1;
  const correctLine = siblingEval.lines.find((l) => l.move.toLowerCase() === correctUci);
  const afterCorrectEval = evalByFen.get(normalizeRepertoireFenKey(afterCorrect.fen()))?.lines[0];
  const correctEvalLine = correctLine ?? afterCorrectEval;
  if (!correctEvalLine) {
    return null;
  }

  const bestWinPct = winPercent(bestLine.score, pov);
  const correctWinPct = winPercent(correctEvalLine.score, pov);
  if (bestWinPct - correctWinPct > MAX_CONTRASTIVE_CORRECT_LOSS_PCT) {
    return null;
  }
  const correctWhiteCp = lineScoreWhiteCp(correctEvalLine) ?? 0;

  const candidateList: string[] = [finding.bestUci];
  for (const line of siblingEval.lines.slice(1)) {
    candidateList.push(line.move);
  }
  const siblingNode = tree.nodes[sibling.fenKey];
  if (siblingNode) {
    for (const edge of siblingNode.moves) {
      candidateList.push(edge.uci);
    }
  }

  const seenCandidates = new Set<string>();
  let chosen:
    | {
        uci: string;
        whiteCp: number;
        refutation: string[];
      }
    | undefined;

  const bestTopMove = bestLine.move.trim().toLowerCase();
  for (const rawCandidate of candidateList) {
    const norm = rawCandidate.trim().toLowerCase();
    // Never grade the correct move or the sibling board's top engine move as wrong!
    if (!norm || norm === correctUci || norm === bestTopMove || seenCandidates.has(norm)) continue;
    seenCandidates.add(norm);

    const afterDistractor = new Chess(sibling.fullFen);
    if (!tryPlayUciOnChess(afterDistractor, norm)) continue;

    const afterDistractorKey = normalizeRepertoireFenKey(afterDistractor.fen());
    const afterDistractorLine = evalByFen.get(afterDistractorKey)?.lines[0];
    const multiPvLine = siblingEval.lines.find((l) => l.move.toLowerCase() === norm);
    const evalLinesToVerify = [afterDistractorLine, multiPvLine].filter(
      (line): line is RepertoireEngineLine => line !== undefined
    );
    // Never grade an unscored move as wrong, and require BOTH parent MultiPV and child eval
    // (whenever both are cached) to agree that the gap clears the mistake threshold!
    if (evalLinesToVerify.length === 0) continue;

    let allAgree = true;
    for (const evalLine of evalLinesToVerify) {
      const candWinPct = winPercent(evalLine.score, pov);
      const candWhiteCp = lineScoreWhiteCp(evalLine);
      if (candWhiteCp === undefined) {
        allAgree = false;
        break;
      }
      const winGapPct = correctWinPct - candWinPct;
      const cpGap = (correctWhiteCp - candWhiteCp) * sign;
      if (winGapPct < MIN_CONTRASTIVE_SIBLING_WIN_GAP_PCT || cpGap < MIN_CONTRASTIVE_SIBLING_CP_GAP) {
        allAgree = false;
        break;
      }
    }
    if (!allAgree) continue;

    const primaryCandLine = afterDistractorLine ?? multiPvLine!;
    const candWhiteCp = lineScoreWhiteCp(primaryCandLine);
    if (candWhiteCp === undefined) continue;

    const validRefutation: string[] = [];
    const rawPv = afterDistractorLine?.pv ?? (multiPvLine?.pv ? multiPvLine.pv.slice(1) : []);
    for (const uci of rawPv) {
      if (!tryPlayUciOnChess(afterDistractor, uci)) break;
      validRefutation.push(uci);
    }

    chosen = {
      uci: norm,
      whiteCp: candWhiteCp,
      refutation: validRefutation
    };
    break;
  }

  if (!chosen) {
    return null;
  }

  const id = openingPuzzleIdFor({
    color: finding.color,
    fenKey: sibling.fenKey,
    playedUci: chosen.uci,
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
    solutionMoves: [chosen.uci, ...chosen.refutation],
    stockfishEval: correctWhiteCp,
    stockfishBestMove: correctUci,
    stockfishEvalAfterFirstMove: chosen.whiteCp,
    ...(chosen.refutation.length > 0 ? { punishmentLine: chosen.refutation } : {}),
    themes: ["opening", "contrastive_pair"],
    rating: Math.round(estimatedRating),
    caliberScore: Math.round(finding.priorityScore),
    canonicalLine: sibling.canonicalLine,
    createdAt: existingCreatedAt ?? nowIso,
    updatedAt: nowIso,
    archived: false
  };
}

/**
 * Incrementally persisted pre-parsed opening moves (first 26 plies) for one imported game.
 * Avoids running `chess.js` PGN parsing on cold app launches while staying 100% accurate
 * across cohort filters, 180-day recency windows, game imports, and cascading deletes.
 */
export interface StoredOpeningGameMoves {
  gameId: string;
  pgnSignature: string;
  userColor: RepertoireColor;
  playedAtMs: number;
  outcome: RepertoireGameOutcome;
  timeClass?: string;
  userRating?: number;
  eco?: string;
  openingName?: string;
  /** Empty array when the game is intentionally excluded from the repertoire (e.g. [SetUp "1"]). */
  moves: readonly RepertoireMoveInput[];
  updatedAt: string;
}

/**
 * Persistent serialized snapshot cache for fast (<50ms) cold Openings launches.
 * Validated against `getOpeningRepertoireFingerprint()` and invalidated automatically
 * on any game import/delete or manual Rebuild Opening Index.
 */
export interface StoredOpeningRepertoireCache {
  cacheKey: string;
  fingerprint: string;
  snapshotJson: string;
  updatedAt: string;
}

export const OPENING_REPERTOIRE_CACHE_VERSION = "v8";

export interface StoredOpeningTriageDecision extends OpeningTriageDecision {
  decisionKey: string;
}

/**
 * Canonical digest of all persisted opening triage decisions so any local or remote change
 * (including updates to non-latest entries or equal-timestamp tie-break flips) invalidates
 * persistent repertoire snapshot caches deterministically across restarts.
 */
export function openingTriageDigestFor(
  decisions: readonly StoredOpeningTriageDecision[]
): string {
  if (decisions.length === 0) {
    return "0";
  }
  const canonical = [...decisions]
    .sort((a, b) => a.decisionKey.localeCompare(b.decisionKey))
    .map((d) => `${d.decisionKey}\u001f${d.status}\u001f${d.updatedAt}`)
    .join("\n");
  return `${decisions.length}:${fnv1a64Hex(canonical, 0xcbf29ce484222325n)}`;
}
export const OPENING_PGN_PARSER_SIGNATURE_PREFIX = "p2:";
export const DEFAULT_OPENING_EVAL_MULTIPV = 3;
export const DEFAULT_OPENING_MAIA_BAND_TOLERANCE = 100;

/** Fast deterministic signature for detecting whether a game's PGN or color/outcome changed. */
export function openingPgnSignatureFor(game: {
  pgn: string;
  userColor: RepertoireColor;
  winner: string;
  playedAt: string;
  timeClass?: string;
  userRating?: number;
  eco?: string;
  opening?: string;
}): string {
  const pgn = game.pgn;
  let hash = 0x811c9dc5;
  for (let i = 0; i < pgn.length; i++) {
    hash ^= pgn.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${OPENING_PGN_PARSER_SIGNATURE_PREFIX}${pgn.length}:${(hash >>> 0).toString(36)}:${game.userColor}:${game.winner}:${game.playedAt}:${game.timeClass ?? ""}:${game.userRating ?? ""}:${game.eco ?? ""}:${game.opening ?? ""}`;
}

/** Encode RepertoireMoveInput[] as compact `[san, uci, fenAfter]` tuples (halving JSON size). */
export function encodeCompactOpeningMoves(moves: readonly RepertoireMoveInput[]): string {
  return JSON.stringify(moves.map((m) => [m.san, m.uci, m.fenAfter]));
}

const OPENING_STANDARD_START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Decode compact `[san, uci, fenAfter]` tuples back into full RepertoireMoveInput[]. */
export function decodeCompactOpeningMoves(json: string): RepertoireMoveInput[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: RepertoireMoveInput[] = [];
    let fenBefore = OPENING_STANDARD_START_FEN;
    for (const item of parsed) {
      if (
        Array.isArray(item) &&
        typeof item[0] === "string" &&
        typeof item[1] === "string" &&
        typeof item[2] === "string"
      ) {
        const fenAfter = item[2];
        out.push({ san: item[0], uci: item[1], fenBefore, fenAfter });
        fenBefore = fenAfter;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function storedOpeningGameMovesToRepertoireInput(
  record: StoredOpeningGameMoves
): RepertoireGameInput | undefined {
  if (record.moves.length === 0) {
    return undefined;
  }
  return {
    id: record.gameId,
    userColor: record.userColor,
    outcome: record.outcome,
    playedAtMs: record.playedAtMs,
    ...(record.timeClass ? { timeClass: record.timeClass } : {}),
    ...(record.userRating !== undefined ? { userRating: record.userRating } : {}),
    ...(record.eco ? { eco: record.eco } : {}),
    ...(record.openingName ? { openingName: record.openingName } : {}),
    moves: record.moves
  };
}

/** Strip analysis-only `gameIds` and redundant `toFullFen` from a tree before persisting JSON. */
export function stripOpeningTreeForCache(tree: OpeningRepertoireTree): unknown {
  const nodes: Record<string, unknown> = {};
  for (const [fenKey, node] of Object.entries(tree.nodes)) {
    const { gameIds: _ignoredNodeIds, moves, ...restNode } = node;
    void _ignoredNodeIds;
    nodes[fenKey] = {
      ...restNode,
      moves: moves.map((edge) => {
        const { gameIds: _ignoredEdgeIds, toFullFen: _ignoredToFen, ...restEdge } = edge;
        void _ignoredEdgeIds;
        void _ignoredToFen;
        return restEdge;
      })
    };
  }
  return {
    ...tree,
    nodes
  };
}

/**
 * Compact tree summary for persistent Openings Hub cache: retains only tree metadata and the
 * root node (used for the Overall W/D/L bar), shrinking 1,000-game cache blobs from ~20 MB to ~190 KB.
 * Full tree nodes are lazily built from indexed `opening_game_moves` only when opening the tree browser.
 */
export function stripOpeningTreeSummaryForCache(tree: OpeningRepertoireTree): unknown {
  const root = tree.nodes[tree.startFenKey];
  const nodes: Record<string, unknown> = {};
  if (root) {
    const { gameIds: _ignoredNodeIds, moves: _ignoredMoves, ...restNode } = root;
    void _ignoredNodeIds;
    void _ignoredMoves;
    nodes[tree.startFenKey] = {
      ...restNode,
      moves: []
    };
  }
  return {
    ...tree,
    nodes
  };
}

/** Rehydrate a cached OpeningRepertoireTree (restoring `edge.toFullFen` and empty `gameIds`). */
export function hydrateOpeningTreeFromCache(raw: unknown): OpeningRepertoireTree {
  const tree = raw as OpeningRepertoireTree & {
    nodes: Record<string, Omit<OpeningTreeNode, "gameIds"> & { gameIds?: readonly string[] }>;
  };
  const hydratedNodes: Record<string, OpeningTreeNode> = {};
  for (const [fenKey, rawNode] of Object.entries(tree.nodes)) {
    hydratedNodes[fenKey] = {
      ...rawNode,
      gameIds: rawNode.gameIds ?? [],
      moves: rawNode.moves.map((edge) => ({
        ...edge,
        toFullFen: edge.toFullFen || tree.nodes[edge.toFenKey]?.fullFen || "",
        gameIds: edge.gameIds ?? []
      }))
    };
  }
  return {
    ...tree,
    nodes: hydratedNodes
  };
}

export interface OpeningRepertoireStore {
  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined;
  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[];
  upsertOpeningNodeEval(record: StoredOpeningNodeEval): void;
  upsertOpeningNodeEvals(records: readonly StoredOpeningNodeEval[]): void;
  deleteOpeningNodeEvals(): void;
  upsertOpeningPuzzle(record: StoredOpeningPuzzle): StoredOpeningPuzzle;
  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined;
  listOpeningPuzzles(filter?: OpeningPuzzleFilter): StoredOpeningPuzzle[];
  countOpeningPuzzles(filter?: OpeningPuzzleFilter): number;
  archiveOpeningPuzzle(puzzleId: string, archived?: boolean): void;
  listOpeningGameMoves(gameIds?: readonly string[]): StoredOpeningGameMoves[];
  upsertOpeningGameMoves(records: readonly StoredOpeningGameMoves[]): void;
  deleteOpeningGameMoves(gameId?: string): void;
  getOpeningRepertoireCache(cacheKey: string): StoredOpeningRepertoireCache | undefined;
  upsertOpeningRepertoireCache(record: StoredOpeningRepertoireCache): void;
  deleteOpeningRepertoireCache(): void;
  getOpeningRepertoireFingerprint(): string;
  getOpeningTriageDecision(decisionKey: string): StoredOpeningTriageDecision | undefined;
  listOpeningTriageDecisions(): StoredOpeningTriageDecision[];
  upsertOpeningTriageDecision(record: StoredOpeningTriageDecision): void;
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

export function effectiveStoredOpeningEvalMultiPv(
  cached: StoredOpeningNodeEval | undefined
): number {
  if (!cached) return 0;
  if (cached.requestedMultiPv !== undefined && cached.requestedMultiPv > 0) {
    return cached.requestedMultiPv;
  }
  return cached.lines.length > 0 ? DEFAULT_OPENING_EVAL_MULTIPV : 0;
}

export interface OpeningTargetOpponentCheck {
  color: RepertoireColor;
  parentFenKeys?: readonly string[];
}

export interface OpeningTargetReadinessTarget
  extends Pick<
    RepertoireEvalTarget,
    "fenKey" | "fullFen" | "color" | "isUserTurn" | "needsMultiPv2" | "parentFenKeys"
  > {
  /** Per-color opponent guard-band checks preserved when White and Black share a FEN. */
  opponentChecks?: readonly OpeningTargetOpponentCheck[];
}

export interface OpeningTargetReadinessResult {
  hasDepthFreshSf: boolean;
  needsStockfish: boolean;
  needsMultiPv2Upgrade: boolean;
  needsOpponentMultiPvUpgrade: boolean;
  missingParentEval: boolean;
  requiredMultiPv: number;
  needsMaia: boolean;
}

/**
 * Single source of truth for opening node evaluation readiness shared by:
 * - `PracticeService` snapshot `evalCoverage` (both budgeted and all-candidate counts),
 * - `PracticeService.listUncoveredDeepOpeningTargets`,
 * - `useOpeningNodeAnalysis.start()` queue admission, and
 * - `useOpeningNodeAnalysis` worker + transposition sweep execution.
 */
export function evaluateOpeningTargetReadiness(params: {
  target: OpeningTargetReadinessTarget;
  getEval: (fenKey: string) => StoredOpeningNodeEval | undefined;
  minDepth: number;
  multiPv?: number;
  targetMaiaBand?: number;
  maiaBandTolerance?: number;
  isTerminal?: boolean;
}): OpeningTargetReadinessResult {
  const {
    target,
    getEval,
    minDepth,
    multiPv = DEFAULT_OPENING_EVAL_MULTIPV,
    targetMaiaBand,
    maiaBandTolerance = DEFAULT_OPENING_MAIA_BAND_TOLERANCE,
    isTerminal = false
  } = params;

  const cached = getEval(target.fenKey);
  const cachedWidth = effectiveStoredOpeningEvalMultiPv(cached);
  const hasDepthFreshSf = Boolean(
    cached && cached.depth >= minDepth && (cached.lines.length > 0 || isTerminal)
  );

  const opponentChecks: readonly OpeningTargetOpponentCheck[] =
    target.opponentChecks !== undefined
      ? target.opponentChecks
      : !target.isUserTurn
        ? [{ color: target.color, ...(target.parentFenKeys ? { parentFenKeys: target.parentFenKeys } : {}) }]
        : [];

  const needsMultiPv2Upgrade = Boolean(
    !isTerminal && target.needsMultiPv2 && multiPv >= 2 && cachedWidth < 2
  );

  let needsOpponentMultiPvUpgrade = false;
  let missingParentEval = false;
  if (!isTerminal && multiPv > 1 && cachedWidth < multiPv && opponentChecks.length > 0) {
    const cachedEvalInput = cached && cached.lines.length > 0 ? toRepertoireNodeEvalInput(cached) : undefined;
    for (const check of opponentChecks) {
      if (!check.parentFenKeys || check.parentFenKeys.length === 0) {
        needsOpponentMultiPvUpgrade = true;
        break;
      }
      const parentEvals: RepertoireNodeEvalInput[] = [];
      for (const pk of check.parentFenKeys) {
        const parentRecord = getEval(pk);
        if (parentRecord && parentRecord.lines.length > 0) {
          parentEvals.push(toRepertoireNodeEvalInput(parentRecord));
        } else {
          missingParentEval = true;
        }
      }
      if (
        hasDepthFreshSf &&
        cachedEvalInput &&
        shouldUpgradeOpeningChildMultiPv(parentEvals, cachedEvalInput, check.color)
      ) {
        needsOpponentMultiPvUpgrade = true;
        break;
      }
    }
  }

  const needsStockfish = !hasDepthFreshSf || needsMultiPv2Upgrade || needsOpponentMultiPvUpgrade;

  let requiredMultiPv = cachedWidth;
  if (needsOpponentMultiPvUpgrade) {
    requiredMultiPv = multiPv;
  } else if (needsMultiPv2Upgrade) {
    requiredMultiPv = Math.min(multiPv, 2);
  } else if (!hasDepthFreshSf) {
    if (multiPv <= 1 || isTerminal) {
      requiredMultiPv = 1;
    } else if (opponentChecks.some((c) => !c.parentFenKeys || c.parentFenKeys.length === 0)) {
      requiredMultiPv = multiPv;
    } else if (target.needsMultiPv2) {
      requiredMultiPv = Math.min(multiPv, 2);
    } else {
      requiredMultiPv = 1;
    }
  }

  const hasFreshMaia = Boolean(
    cached?.maiaMoveProbabilities &&
      Object.keys(cached.maiaMoveProbabilities).length > 0 &&
      cached.maiaRatingBand !== undefined &&
      targetMaiaBand !== undefined &&
      Math.abs(cached.maiaRatingBand - targetMaiaBand) <= maiaBandTolerance
  );
  const needsMaia = Boolean(
    opponentChecks.length > 0 && !isTerminal && targetMaiaBand !== undefined && !hasFreshMaia
  );

  return {
    hasDepthFreshSf,
    needsStockfish,
    needsMultiPv2Upgrade,
    needsOpponentMultiPvUpgrade,
    missingParentEval,
    requiredMultiPv,
    needsMaia
  };
}

/**
 * Returns true when a depth-fresh width-1 opponent child currently cannot evaluate its
 * mistake guard band (`missingParentEval`) AND at least one of those missing parents is
 * present in the same candidate batch (`batchFenKeys`), so the batch selector and queue
 * admission keep the child attached for reassessment once its parent completes.
 */
export function hasPendingOpeningParentInBatch(params: {
  target: OpeningTargetReadinessTarget;
  readiness: Pick<OpeningTargetReadinessResult, "missingParentEval">;
  getEval: (fenKey: string) => StoredOpeningNodeEval | undefined;
  batchFenKeys: ReadonlySet<string>;
}): boolean {
  const { target, readiness, getEval, batchFenKeys } = params;
  if (!readiness.missingParentEval) return false;
  const opponentChecks: readonly OpeningTargetOpponentCheck[] =
    target.opponentChecks !== undefined
      ? target.opponentChecks
      : !target.isUserTurn
        ? [{ color: target.color, ...(target.parentFenKeys ? { parentFenKeys: target.parentFenKeys } : {}) }]
        : [];
  return opponentChecks.some((check) =>
    (check.parentFenKeys ?? []).some((pk) => {
      if (!batchFenKeys.has(pk)) return false;
      const parentEval = getEval(pk);
      return !parentEval || parentEval.lines.length === 0;
    })
  );
}

/**
 * Value equality check for `StoredOpeningNodeEval` ignoring `updatedAt`, used to skip
 * true no-op writes in `mergeOpeningNodeEvalPatches` (preventing cache/outbox churn).
 */
export function storedOpeningNodeEvalContentEqual(
  a: StoredOpeningNodeEval | undefined,
  b: StoredOpeningNodeEval
): boolean {
  if (!a) return false;
  if (
    a.fenKey !== b.fenKey ||
    a.depth !== b.depth ||
    a.requestedMultiPv !== b.requestedMultiPv ||
    a.maiaRatingBand !== b.maiaRatingBand ||
    Boolean(a.maiaFullLegal) !== Boolean(b.maiaFullLegal) ||
    a.lines.length !== b.lines.length
  ) {
    return false;
  }
  for (let i = 0; i < a.lines.length; i += 1) {
    const la = a.lines[i]!;
    const lb = b.lines[i]!;
    if (la.move !== lb.move || la.score.kind !== lb.score.kind) return false;
    if (la.score.kind === "cp" && lb.score.kind === "cp") {
      if (
        la.score.whiteCentipawns !== lb.score.whiteCentipawns ||
        la.score.sideToMoveCentipawns !== lb.score.sideToMoveCentipawns
      ) {
        return false;
      }
    } else if (la.score.kind === "mate" && lb.score.kind === "mate") {
      if (
        la.score.whiteMate !== lb.score.whiteMate ||
        la.score.sideToMoveMate !== lb.score.sideToMoveMate
      ) {
        return false;
      }
    }
    const pva = la.pv ?? [];
    const pvb = lb.pv ?? [];
    if (pva.length !== pvb.length) return false;
    for (let j = 0; j < pva.length; j += 1) {
      if (pva[j] !== pvb[j]) return false;
    }
  }
  const ma = a.maiaMoveProbabilities;
  const mb = b.maiaMoveProbabilities;
  if (!ma && !mb) return true;
  if (!ma || !mb) return false;
  const keysA = Object.keys(ma);
  const keysB = Object.keys(mb);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (ma[key] !== mb[key]) return false;
  }
  return true;
}

export interface OpeningPuzzlesColorSummary {
  puzzleIds: string[];
  arrowDuelCount: number;
  lineCount: number;
}

export interface OpeningPuzzlesSyncResult {
  upserted: number;
  pruned: number;
  white: OpeningPuzzlesColorSummary;
  black: OpeningPuzzlesColorSummary;
}

/**
 * Exact Arrow Duel caliber gate matching `packages/core/src/game-puzzles/arrow-duel.ts`:
 * requires at least a 200 cp & 35% win-chance swing (not a ~1-pawn inaccuracy), a playable
 * best move (>= -150 cp), a genuinely damaged blunder (< +200 cp), and a decisive outcome.
 */
export function passesOpeningArrowDuelQualityBar(
  bestUserCp: number,
  blunderUserCp: number
): boolean {
  if (bestUserCp < ARROW_DUEL_MIN_BEST_CP) return false;
  if (blunderUserCp >= ARROW_DUEL_MAX_STILL_WINNING_BLUNDER_CP) return false;
  if (bestUserCp - blunderUserCp < ARROW_DUEL_MIN_CP_SWING) return false;
  const wcGap =
    relativeWinChances(cpScore(bestUserCp)) - relativeWinChances(cpScore(blunderUserCp));
  if (wcGap < ARROW_DUEL_MIN_WIN_CHANCE_SWING) return false;
  const strictOutcome =
    blunderUserCp <= ARROW_DUEL_DECISIVE_LOSING_BLUNDER_CP ||
    (bestUserCp >= ARROW_DUEL_THROWN_WIN_BEST_CP &&
      blunderUserCp <= ARROW_DUEL_THROWN_WIN_MAX_BLUNDER_CP) ||
    bestUserCp - blunderUserCp >= ARROW_DUEL_LARGE_SWING_CP;
  return strictOutcome || wcGap >= ARROW_DUEL_DECISIVE_WIN_CHANCE_SWING;
}

/**
 * Enforces the same tactical/blunder quality bar as ordinary game puzzles (`arrow-duel.ts` &
 * `extractor.ts`) so quiet multi-option opening positions (like `1. d4 f5 2. g3 Nf6`) and
 * minor ~1-pawn inaccuracies stay in `Openings` diagnostics / Maia Sparring instead of
 * polluting the puzzle bank.
 */
export function meetsOpeningPuzzleQualityBar(params: {
  finding: RepertoireFinding;
  evalByFen: ReadonlyMap<string, StoredOpeningNodeEval>;
}): boolean {
  const { finding, evalByFen } = params;
  if (!finding.bestUci) {
    return false;
  }
  const isDuel = Boolean(
    finding.quadrant === "active_leak" &&
      finding.playedUci &&
      finding.playedUci !== finding.bestUci
  );
  if (isDuel) {
    if (finding.evalBeforeUserCp === undefined || finding.evalAfterUserCp === undefined) {
      return false;
    }
    return passesOpeningArrowDuelQualityBar(finding.evalBeforeUserCp, finding.evalAfterUserCp);
  }
  // Standard Line puzzle (practical_blind_spot): MUST verify uniqueness against MultiPV line #2!
  const nodeEval = evalByFen.get(finding.fenKey);
  if (!nodeEval || nodeEval.lines.length < 2) {
    return false;
  }
  const bestLine = nodeEval.lines[0]!;
  const secondLine = nodeEval.lines[1]!;
  const bestScore = scoreForPov(bestLine.score, finding.color);
  const secondScore = scoreForPov(secondLine.score, finding.color);
  const bestCp = relativeScoreToCp(bestScore, ARROW_DUEL_MATE_SCORE);
  const secondCp = relativeScoreToCp(secondScore, ARROW_DUEL_MATE_SCORE);
  if (bestCp < MIN_OPPORTUNITY_SCORE_CP) {
    return false;
  }
  if (secondCp >= ALREADY_WINNING_CP) {
    return false;
  }
  const wcGap = relativeWinChances(bestScore) - relativeWinChances(secondScore);
  return wcGap >= WIN_CHANCE_SWING_THRESHOLD;
}

/**
 * Checks whether an existing `StoredOpeningPuzzle` already carries identical graded
 * content and metadata so idempotent syncs avoid redundant SQLite writes.
 */
export function openingPuzzleSignatureMatches(
  existing: StoredOpeningPuzzle,
  candidate: StoredOpeningPuzzle
): boolean {
  if (
    existing.puzzleKind !== candidate.puzzleKind ||
    existing.initialFen !== candidate.initialFen ||
    existing.stockfishBestMove !== candidate.stockfishBestMove ||
    existing.stockfishEval !== candidate.stockfishEval ||
    existing.stockfishEvalAfterFirstMove !== candidate.stockfishEvalAfterFirstMove ||
    existing.rating !== candidate.rating ||
    existing.caliberScore !== candidate.caliberScore ||
    existing.canonicalLine !== candidate.canonicalLine ||
    existing.sampleGameId !== candidate.sampleGameId ||
    existing.archived !== candidate.archived
  ) {
    return false;
  }
  if (existing.solutionMoves.length !== candidate.solutionMoves.length) {
    return false;
  }
  for (let i = 0; i < existing.solutionMoves.length; i += 1) {
    if (existing.solutionMoves[i] !== candidate.solutionMoves[i]) {
      return false;
    }
  }
  const existingPunish = existing.punishmentLine ?? [];
  const candidatePunish = candidate.punishmentLine ?? [];
  if (existingPunish.length !== candidatePunish.length) {
    return false;
  }
  for (let i = 0; i < existingPunish.length; i += 1) {
    if (existingPunish[i] !== candidatePunish[i]) {
      return false;
    }
  }
  if (existing.themes.length !== candidate.themes.length) {
    return false;
  }
  for (let i = 0; i < existing.themes.length; i += 1) {
    if (existing.themes[i] !== candidate.themes[i]) {
      return false;
    }
  }
  return true;
}

function compareDedupeCandidatePriority(
  candidate: StoredUserPuzzle,
  incumbent: StoredUserPuzzle,
  isEnrolled?: (puzzle: StoredUserPuzzle) => boolean
): number {
  const candidateEnrolled = isEnrolled ? isEnrolled(candidate) : false;
  const incumbentEnrolled = isEnrolled ? isEnrolled(incumbent) : false;
  if (candidateEnrolled !== incumbentEnrolled) {
    return candidateEnrolled ? 1 : -1;
  }
  const candidateOpening = isOpeningPuzzleId(candidate.id);
  const incumbentOpening = isOpeningPuzzleId(incumbent.id);
  if (candidateOpening !== incumbentOpening) {
    return candidateOpening ? -1 : 1;
  }
  const candidateCaliber = candidate.caliberScore ?? -1;
  const incumbentCaliber = incumbent.caliberScore ?? -1;
  if (candidateCaliber !== incumbentCaliber) {
    return candidateCaliber > incumbentCaliber ? 1 : -1;
  }
  const candidatePlayed = candidate.playedAt ?? "";
  const incumbentPlayed = incumbent.playedAt ?? "";
  if (candidatePlayed !== incumbentPlayed) {
    return candidatePlayed > incumbentPlayed ? 1 : -1;
  }
  return candidate.id < incumbent.id ? 1 : -1;
}

/**
 * Deduplicate merged `user_puzzles` and `opening_puzzles` by canonical decision position
 * (`"<solverColor>|<4-field FEN>"`), preventing the same opening mistake from appearing
 * multiple times across games or across both `Games` and `Openings`.
 *
 * Winner precedence for colliding decision positions:
 * 1. Currently enrolled in Review (preserves active SRS status in UI).
 * 2. Ordinary game-extracted puzzle (`ug_*`) over legacy synthetic opening puzzle (`ug_op_*`).
 * 3. Higher `caliberScore`, then newer `playedAt`, then deterministic `id`.
 */
export function dedupePuzzlesByDecisionPosition(params: {
  userPuzzles: readonly StoredUserPuzzle[];
  openingPuzzles: readonly StoredUserPuzzle[];
  isEnrolled?: (puzzle: StoredUserPuzzle) => boolean;
}): StoredUserPuzzle[] {
  const { userPuzzles, openingPuzzles, isEnrolled } = params;
  const winners = new Map<string, StoredUserPuzzle>();
  const keyOrder: string[] = [];

  const consider = (puzzle: StoredUserPuzzle): void => {
    const key = puzzleDecisionPositionKey(puzzle);
    const existing = winners.get(key);
    if (!existing) {
      winners.set(key, puzzle);
      keyOrder.push(key);
      return;
    }
    if (compareDedupeCandidatePriority(puzzle, existing, isEnrolled) > 0) {
      winners.set(key, puzzle);
    }
  };

  for (const puzzle of openingPuzzles) {
    consider(puzzle);
  }
  for (const puzzle of userPuzzles) {
    consider(puzzle);
  }

  return keyOrder.map((key) => winners.get(key)!);
}
