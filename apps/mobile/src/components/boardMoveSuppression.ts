import { isPromiseLike } from "./promiseLike.ts";

export type UciBoardMove = {
  from: string;
  to: string;
  promotion?: string;
};

export type SuppressedMoveExecutor<TResult> = () => TResult | PromiseLike<TResult>;

export function boardMoveToUci(move: UciBoardMove): string {
  return `${move.from}${move.to}${move.promotion ?? ""}`.toLowerCase();
}

export function consumeSuppressedBoardMove(
  move: string,
  suppressedMoves: string[]
): boolean {
  const normalizedMove = move.toLowerCase();
  const index = suppressedMoves.findIndex(
    (suppressedMove) => suppressedMove.toLowerCase() === normalizedMove
  );
  if (index === -1) {
    return false;
  }
  suppressedMoves.splice(index, 1);
  return true;
}

/**
 * Registers a programmatic board move in the current suppression array before
 * invoking `executeMove`, capturing the array reference so late rejections,
 * falsy results, or superseded continuations can only clean up the exact array
 * that registered the move (never a replacement run's fresh array).
 */
export function runSuppressedBoardMove<TResult>(
  move: UciBoardMove,
  suppressedMovesRef: { current: string[] },
  executeMove: SuppressedMoveExecutor<TResult>,
  options?: {
    shouldContinue?: () => boolean;
  }
): TResult | PromiseLike<TResult> {
  const suppressedMove = boardMoveToUci(move);
  const suppressedMoves = suppressedMovesRef.current;
  suppressedMoves.push(suppressedMove);

  let result: TResult | PromiseLike<TResult>;
  try {
    result = executeMove();
  } catch (caught) {
    consumeSuppressedBoardMove(suppressedMove, suppressedMoves);
    throw caught;
  }

  if (isPromiseLike(result)) {
    return result.then(
      (resolved) => {
        if ((options?.shouldContinue && !options.shouldContinue()) || !resolved) {
          consumeSuppressedBoardMove(suppressedMove, suppressedMoves);
        }
        return resolved;
      },
      (caught) => {
        consumeSuppressedBoardMove(suppressedMove, suppressedMoves);
        throw caught;
      }
    );
  }

  if ((options?.shouldContinue && !options.shouldContinue()) || !result) {
    consumeSuppressedBoardMove(suppressedMove, suppressedMoves);
  }
  return result;
}
