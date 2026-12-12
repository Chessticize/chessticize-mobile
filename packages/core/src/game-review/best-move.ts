import { isLegalUci, normalizeUci } from "../game-puzzles/score.ts";
import type { ParsedGame } from "./pgn-parser.ts";
import {
  normalizeEvalFenKey,
  repetitionHistory,
  REVIEW_VERIFICATION_LIMIT,
  type FenEvalCache,
  type GamePlyEvaluation,
  type GameReviewEngine
} from "./evaluator.ts";

const LOOKUP = { depth: 16, nodes: 250_000, multiPv: 1 };

/** Only a repeated first choice from a separate, larger search can clear a negative verdict. */
export async function resolveReviewBestMove(
  ply: GamePlyEvaluation,
  engine: GameReviewEngine,
  cache: FenEvalCache,
  signal: AbortSignal,
  game?: ParsedGame | null
): Promise<{ move: string; correction?: GamePlyEvaluation } | undefined> {
  if (signal.aborted) return undefined;
  const fen = ply.fenBefore;
  const key = normalizeEvalFenKey(fen);
  const history = game && ply.ply === game.plies.length ? repetitionHistory(game) : undefined;
  const cached = history ? undefined : cache.get(key);
  const reuse = cached && (cached.depth ?? 0) >= LOOKUP.depth;
  const search = (limit: typeof LOOKUP) =>
    engine.analyze({ fen, ...limit, ...(history ? { history } : {}), priority: "interactive", signal });
  const lines = reuse ? cached.lines : await search(LOOKUP);
  let move = normalizeUci(lines[0]?.move ?? "");
  if (signal.aborted || !isLegalUci(fen, move)) return undefined;

  if (move === normalizeUci(ply.uci)) {
    const verified = await search(REVIEW_VERIFICATION_LIMIT);
    move = normalizeUci(verified[0]?.move ?? "");
    if (signal.aborted || !isLegalUci(fen, move)) return undefined;
    if (move === normalizeUci(ply.uci)) {
      // Preserve the imported position scores and the transitions on neighboring moves.
      return {
        move,
        correction: { ...ply, classification: "best", bestMove: move, isKeyMomentCandidate: false }
      };
    }
    if (!history && (!cached || (cached.multiPv ?? cached.lines.length) <= REVIEW_VERIFICATION_LIMIT.multiPv)) {
      cache.set(key, { lines: verified, ...REVIEW_VERIFICATION_LIMIT });
    }
  } else if (!history && !reuse && (!cached || cached.multiPv === 1)) {
    cache.set(key, { lines, ...LOOKUP });
  }
  return { move };
}
