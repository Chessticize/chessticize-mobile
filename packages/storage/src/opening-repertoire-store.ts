import type {
  RepertoireEngineLine,
  RepertoireNodeEvalInput,
  RepertoireNodeMaiaInput
} from "../../core/src/index.ts";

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

export interface OpeningRepertoireStore {
  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined;
  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[];
  upsertOpeningNodeEval(record: StoredOpeningNodeEval): void;
  deleteOpeningNodeEvals(): void;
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
