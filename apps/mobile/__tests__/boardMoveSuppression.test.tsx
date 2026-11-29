import {
  boardMoveToUci,
  consumeSuppressedBoardMove,
  runCancelableSuppressedBoardMove,
  runSuppressedBoardMove
} from "../src/components/boardMoveSuppression.ts";

describe("boardMoveSuppression", () => {
  it("normalizes UCI case when converting and consuming suppressed moves", () => {
    const queue = [boardMoveToUci({ from: "E7", to: "E8", promotion: "Q" })];
    expect(queue).toEqual(["e7e8q"]);
    expect(consumeSuppressedBoardMove("E7E8Q", queue)).toBe(true);
    expect(queue).toEqual([]);
    expect(consumeSuppressedBoardMove("e7e8q", queue)).toBe(false);
  });

  it("keeps the suppression entry for successful sync and async moves until consumed by echo", async () => {
    const ref = { current: [] as string[] };
    const syncResult = runSuppressedBoardMove({ from: "e2", to: "e4" }, ref, () => ({ ok: true }));
    expect(syncResult).toEqual({ ok: true });
    expect(ref.current).toEqual(["e2e4"]);
    expect(consumeSuppressedBoardMove("e2e4", ref.current)).toBe(true);

    const asyncResult = await runSuppressedBoardMove(
      { from: "d7", to: "d5" },
      ref,
      () => Promise.resolve({ ok: true })
    );
    expect(asyncResult).toEqual({ ok: true });
    expect(ref.current).toEqual(["d7d5"]);
  });

  it("cleans up on falsy sync/async results, synchronous throws, and async rejections", async () => {
    const ref = { current: [] as string[] };

    expect(runSuppressedBoardMove({ from: "e2", to: "e4" }, ref, () => null)).toBeNull();
    expect(ref.current).toEqual([]);

    expect(() =>
      runSuppressedBoardMove({ from: "e2", to: "e4" }, ref, () => {
        throw new Error("sync boom");
      })
    ).toThrow("sync boom");
    expect(ref.current).toEqual([]);

    expect(
      await runSuppressedBoardMove({ from: "e2", to: "e4" }, ref, () => Promise.resolve(undefined))
    ).toBeUndefined();
    expect(ref.current).toEqual([]);

    await expect(
      runSuppressedBoardMove({ from: "e2", to: "e4" }, ref, () => Promise.reject(new Error("async boom")))
    ).rejects.toThrow("async boom");
    expect(ref.current).toEqual([]);
  });

  it("captures the suppression array reference so stale rejections or cancellations never mutate a replacement run", async () => {
    const ref = { current: [] as string[] };
    let rejectRunA: ((error: Error) => void) | null = null;
    let resolveRunB: ((value: unknown) => void) | null = null;

    const runAPromise = runSuppressedBoardMove(
      { from: "e7", to: "e5" },
      ref,
      () => new Promise((_resolve, reject) => {
        rejectRunA = reject;
      })
    );
    const runAArray = ref.current;
    expect(runAArray).toEqual(["e7e5"]);

    // Replacement run resets the ref to a fresh array and registers the identical UCI move.
    ref.current = [];
    const runBPromise = runSuppressedBoardMove(
      { from: "e7", to: "e5" },
      ref,
      () => new Promise((resolve) => {
        resolveRunB = resolve;
      })
    );
    expect(ref.current).toEqual(["e7e5"]);

    // Late rejection from run A must only clean up run A's array, leaving run B's entry intact.
    rejectRunA!(new Error("stale failure"));
    await expect(runAPromise).rejects.toThrow("stale failure");
    expect(runAArray).toEqual([]);
    expect(ref.current).toEqual(["e7e5"]);

    resolveRunB!({ ok: true });
    await runBPromise;
    expect(consumeSuppressedBoardMove("e7e5", ref.current)).toBe(true);
    expect(ref.current).toEqual([]);
  });

  it("releases suppression atomically if ownership changes between move settlement and caller resumption", async () => {
    const ref = { current: [] as string[] };
    let owned = true;
    let resolveMove: ((value: unknown) => void) | null = null;

    const callerWork = (async () => {
      const { played, release } = await runCancelableSuppressedBoardMove(
        { from: "g1", to: "f3" },
        ref,
        () => new Promise((resolve) => {
          resolveMove = resolve;
        })
      );
      if (!owned) {
        release();
        // Calling release a second time must be a no-op and never remove another identical entry.
        release();
        return "aborted";
      }
      return played;
    })();

    expect(ref.current).toEqual(["g1f3"]);
    // Simulate a second identical suppression entry already queued in the same array.
    ref.current.push("g1f3");

    // Resolve the board move and immediately queue a microtask that revokes ownership
    // between settlement and caller resumption.
    resolveMove!({ ok: true });
    queueMicrotask(() => {
      owned = false;
    });

    await expect(callerWork).resolves.toBe("aborted");
    // Only the aborted move's own entry was removed once; the second entry remains intact.
    expect(ref.current).toEqual(["g1f3"]);
  });

  it("is idempotent when a falsy cancelable move is also released by the caller", async () => {
    const ref = { current: ["e2e4"] };
    const { played, release } = await runCancelableSuppressedBoardMove(
      { from: "e2", to: "e4" },
      ref,
      () => Promise.resolve(null)
    );
    expect(played).toBeNull();
    // Falsy move already cleaned up its own entry; caller release must not remove the pre-existing entry.
    release();
    expect(ref.current).toEqual(["e2e4"]);
  });
});
