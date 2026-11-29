import { isPromiseLike } from "./promiseLike.ts";

export type UciBoardMove = {
  from: string;
  to: string;
  promotion?: string;
};

export type SuppressedMoveExecutor<TResult> = () => TResult | PromiseLike<TResult>;

export interface RegisteredSuppressedBoardMove {
  readonly uci: string;
  release: () => void;
}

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
 * Registers a programmatic move in the current suppression array and returns an
 * idempotent `release` handle bound to that exact array instance.
 */
export function registerSuppressedBoardMove(
  move: UciBoardMove,
  suppressedMovesRef: { current: string[] }
): RegisteredSuppressedBoardMove {
  const uci = boardMoveToUci(move);
  const suppressedMoves = suppressedMovesRef.current;
  suppressedMoves.push(uci);
  let released = false;
  return {
    uci,
    release(): void {
      if (released) {
        return;
      }
      released = true;
      consumeSuppressedBoardMove(uci, suppressedMoves);
    }
  };
}

/**
 * Registers a programmatic board move in the current suppression array before
 * invoking `executeMove`, capturing the array reference so late rejections or
 * falsy results can only clean up the exact array that registered the move
 * (never a replacement run's fresh array).
 */
export function runSuppressedBoardMove<TResult>(
  move: UciBoardMove,
  suppressedMovesRef: { current: string[] },
  executeMove: SuppressedMoveExecutor<TResult>
): TResult | PromiseLike<TResult> {
  const registration = registerSuppressedBoardMove(move, suppressedMovesRef);

  let result: TResult | PromiseLike<TResult>;
  try {
    result = executeMove();
  } catch (caught) {
    registration.release();
    throw caught;
  }

  if (isPromiseLike(result)) {
    return result.then(
      (resolved) => {
        if (!resolved) {
          registration.release();
        }
        return resolved;
      },
      (caught) => {
        registration.release();
        throw caught;
      }
    );
  }

  if (!result) {
    registration.release();
  }
  return result;
}

/**
 * Async variant returning an idempotent `release` handle bound to the
 * registration array so callers with post-`await` ownership checks can release
 * suppression atomically at the exact cancellation decision point.
 */
export async function runCancelableSuppressedBoardMove<TResult>(
  move: UciBoardMove,
  suppressedMovesRef: { current: string[] },
  executeMove: SuppressedMoveExecutor<TResult>
): Promise<{ played: TResult; release: () => void; uci: string }> {
  const registration = registerSuppressedBoardMove(move, suppressedMovesRef);
  try {
    const played = await executeMove();
    if (!played) {
      registration.release();
    }
    return { played, release: registration.release, uci: registration.uci };
  } catch (caught) {
    registration.release();
    throw caught;
  }
}
