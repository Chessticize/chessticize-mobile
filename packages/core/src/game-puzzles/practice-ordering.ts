export interface OrderableUserPuzzle {
  id: string;
  gameId: string;
  gamePly: number;
}

export interface OrderUserPuzzlesForPracticeOptions {
  puzzleIds?: readonly string[];
  gameOrderIds?: readonly string[];
}

/**
 * Orders stored user-game puzzles for a My Game Puzzles practice session.
 *
 * When explicit `puzzleIds` are supplied, returns the matching puzzles in the
 * caller's exact order (skipping unknown IDs). Otherwise orders by the
 * caller-provided imported-game order (unknown games last), then ascending
 * `gamePly`, with `id.localeCompare` breaking ties deterministically.
 */
export function orderUserPuzzlesForPractice<T extends OrderableUserPuzzle>(
  puzzles: readonly T[],
  options: OrderUserPuzzlesForPracticeOptions = {}
): T[] {
  if (options.puzzleIds && options.puzzleIds.length > 0) {
    const byId = new Map(puzzles.map((puzzle) => [puzzle.id, puzzle]));
    return options.puzzleIds
      .map((id) => byId.get(id))
      .filter((item): item is T => item !== undefined);
  }
  const gameOrder = new Map<string, number>();
  options.gameOrderIds?.forEach((gameId, idx) => gameOrder.set(gameId, idx));
  return [...puzzles].sort((left, right) => {
    const lOrder = gameOrder.get(left.gameId) ?? Number.MAX_SAFE_INTEGER;
    const rOrder = gameOrder.get(right.gameId) ?? Number.MAX_SAFE_INTEGER;
    if (lOrder !== rOrder) {
      return lOrder - rOrder;
    }
    return left.gamePly - right.gamePly || left.id.localeCompare(right.id);
  });
}
