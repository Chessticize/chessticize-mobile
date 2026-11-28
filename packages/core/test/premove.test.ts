import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPremovesToBoard,
  boardPieceMapFromFen,
  DEFAULT_PREMOVE_MODE,
  enqueuePremove,
  formatQueuedPremoveUci,
  getPremoveTargets,
  isPremoveEnabled,
  isPremoveMode,
  isPremovePromotion,
  MAX_PREMOVE_QUEUE_LENGTH,
  maxPremoveQueueLengthForMode,
  normalizePremoveMode,
  parseQueuedPremoveUci,
  premoveSquareHighlights,
  resolvePremoveOnTurn
} from "../src/premove.ts";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const BLACK_TURN_OPENING_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

test("premove mode normalization and defaults", () => {
  assert.equal(DEFAULT_PREMOVE_MODE, "single");
  assert.equal(MAX_PREMOVE_QUEUE_LENGTH, 5);
  assert.equal(isPremoveMode("off"), true);
  assert.equal(isPremoveMode("single"), true);
  assert.equal(isPremoveMode("multiple"), true);
  assert.equal(isPremoveMode("invalid"), false);
  assert.equal(normalizePremoveMode("multiple"), "multiple");
  assert.equal(normalizePremoveMode("off"), "off");
  assert.equal(normalizePremoveMode(undefined), "single");
  assert.equal(normalizePremoveMode("bogus"), "single");
  assert.equal(isPremoveEnabled("off"), false);
  assert.equal(isPremoveEnabled("single"), true);
  assert.equal(isPremoveEnabled("multiple"), true);
  assert.equal(maxPremoveQueueLengthForMode("off"), 0);
  assert.equal(maxPremoveQueueLengthForMode("single"), 1);
  assert.equal(maxPremoveQueueLengthForMode("multiple"), 5);
});

test("parse and format queued premove UCI", () => {
  assert.deepEqual(parseQueuedPremoveUci("e2e4"), { from: "e2", to: "e4" });
  assert.deepEqual(parseQueuedPremoveUci(" G7G8N "), { from: "g7", to: "g8", promotion: "n" });
  assert.equal(parseQueuedPremoveUci("bad"), null);
  assert.equal(formatQueuedPremoveUci({ from: "g7", to: "g8", promotion: "q" }), "g7g8q");
});

test("pawn premove targets include empty diagonal captures and 2-square start pushes", () => {
  const targets = getPremoveTargets(BLACK_TURN_OPENING_FEN, "w", "d2");
  assert.deepEqual(targets.sort(), ["c3", "d3", "d4", "e3"]);

  // Pawn already moved off rank 2 only pushes 1 square + diagonals
  const e4Targets = getPremoveTargets(BLACK_TURN_OPENING_FEN, "w", "e4");
  assert.deepEqual(e4Targets.sort(), ["d5", "e5", "f5"]);
});

test("sliding pieces can premove recaptures onto own non-king pieces and through blockers", () => {
  // White queen on d1, white knight on d5 (defended), black queen on b7 attacking d5.
  const fen = "4k3/1q6/8/3N4/8/8/8/3QK3 b - - 0 1";
  const targets = getPremoveTargets(fen, "w", "d1");
  assert.equal(targets.includes("d5"), true, "can premove recapture onto own knight on d5");
  assert.equal(targets.includes("d8"), true, "can premove through d5 to d8");
  assert.equal(targets.includes("e1"), false, "cannot premove onto own king");
});

test("king premove targets include castling when rights and rook are intact", () => {
  const castleFen = "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1";
  const whiteKingTargets = getPremoveTargets(castleFen, "w", "e1");
  assert.equal(whiteKingTargets.includes("g1"), true);
  assert.equal(whiteKingTargets.includes("c1"), true);

  // If king already moved in premove queue, castling is no longer offered even if it moved back
  const movedKingTargets = getPremoveTargets(castleFen, "w", "e1", [
    { from: "e1", to: "e2" },
    { from: "e2", to: "e1" }
  ]);
  assert.equal(movedKingTargets.includes("g1"), false);
  assert.equal(movedKingTargets.includes("c1"), false);
});

test("applyPremovesToBoard advances pieces, handles castling rook, promotions, and recaptures", () => {
  const castleFen = "4k3/6P1/8/8/8/8/8/4K2R b K - 0 1";
  const after = applyPremovesToBoard(castleFen, [
    { from: "e1", to: "g1" },
    { from: "g7", to: "g8", promotion: "n" }
  ]);
  assert.equal(after["e1"], null);
  assert.equal(after["g1"], "wk");
  assert.equal(after["h1"], null);
  assert.equal(after["f1"], "wr");
  assert.equal(after["g7"], null);
  assert.equal(after["g8"], "wn");
  assert.equal(isPremovePromotion(boardPieceMapFromFen(castleFen), "w", "g7", "g8"), true);
});

test("enqueuePremove respects off, single replacement, and multiple chaining with cap 5", () => {
  // Off rejects everything
  assert.deepEqual(
    enqueuePremove({
      mode: "off",
      fen: BLACK_TURN_OPENING_FEN,
      color: "w",
      queue: [],
      move: { from: "g1", to: "f3" }
    }),
    { accepted: false, queue: [] }
  );

  // Single replaces existing premove against real position
  const single1 = enqueuePremove({
    mode: "single",
    fen: BLACK_TURN_OPENING_FEN,
    color: "w",
    queue: [],
    move: { from: "g1", to: "f3" }
  });
  assert.deepEqual(single1, { accepted: true, queue: [{ from: "g1", to: "f3" }] });

  const single2 = enqueuePremove({
    mode: "single",
    fen: BLACK_TURN_OPENING_FEN,
    color: "w",
    queue: single1.queue,
    move: { from: "g1", to: "h3" }
  });
  assert.deepEqual(single2, { accepted: true, queue: [{ from: "g1", to: "h3" }] });

  // Multiple chains moves using speculative piece positions and caps at 5
  let queue: Array<{ from: string; to: string; promotion?: "q" | "r" | "b" | "n" }> = [];
  const chain = [
    { from: "g1", to: "f3" },
    { from: "f3", to: "g5" },
    { from: "g5", to: "f7" },
    { from: "f7", to: "e5" },
    { from: "e5", to: "c6" }
  ];
  for (const step of chain) {
    const res = enqueuePremove({
      mode: "multiple",
      fen: BLACK_TURN_OPENING_FEN,
      color: "w",
      queue,
      move: step
    });
    assert.equal(res.accepted, true);
    queue = res.queue;
  }
  assert.equal(queue.length, 5);

  // 6th move is rejected without clearing the 5-move queue
  const overflow = enqueuePremove({
    mode: "multiple",
    fen: BLACK_TURN_OPENING_FEN,
    color: "w",
    queue,
    move: { from: "c6", to: "a7" }
  });
  assert.equal(overflow.accepted, false);
  assert.equal(overflow.queue.length, 5);

  // Invalid target clears the queue
  const invalid = enqueuePremove({
    mode: "multiple",
    fen: BLACK_TURN_OPENING_FEN,
    color: "w",
    queue,
    move: { from: "d2", to: "h8" }
  });
  assert.deepEqual(invalid, { accepted: false, queue: [] });
});

test("resolvePremoveOnTurn executes legal head, preserves coherent tail, and cancels illegal head", () => {
  // After 1. e4 e5, White had queued [g1f3, f3g5, d2d4]
  const fenAfterE5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
  const resolved = resolvePremoveOnTurn({
    fenAfterOpponent: fenAfterE5,
    color: "w",
    queue: [
      { from: "g1", to: "f3" },
      { from: "f3", to: "g5" },
      { from: "d2", to: "d4" }
    ]
  });
  assert.equal(resolved.executeUci, "g1f3");
  assert.deepEqual(resolved.remainingQueue, [
    { from: "f3", to: "g5" },
    { from: "d2", to: "d4" }
  ]);

  // If head is illegal (e.g. White premoved e4xd5 expecting d5, but Black played e5 instead)
  const illegal = resolvePremoveOnTurn({
    fenAfterOpponent: fenAfterE5,
    color: "w",
    queue: [
      { from: "e4", to: "d5" },
      { from: "g1", to: "f3" }
    ]
  });
  assert.deepEqual(illegal, { executeUci: null, remainingQueue: [] });
});

test("resolvePremoveOnTurn prunes tail if opponent captured the piece needed for premove #2", () => {
  // White has pieces on e4, g1, a2. Black captured a2 on the previous move!
  // White had queued [g1f3, a2a4, f3g5]. g1f3 executes, a2a4 is now broken -> tail pruned at a2a4.
  const fenAfterBxa2 = "4k3/8/8/8/4P3/8/b7/4K1N1 w - - 0 1";
  const resolved = resolvePremoveOnTurn({
    fenAfterOpponent: fenAfterBxa2,
    color: "w",
    queue: [
      { from: "g1", to: "f3" },
      { from: "a2", to: "a4" },
      { from: "f3", to: "g5" }
    ]
  });
  assert.equal(resolved.executeUci, "g1f3");
  assert.deepEqual(resolved.remainingQueue, []);
});

test("resolvePremoveOnTurn handles promotion premoves and checkmate clearing tail", () => {
  // White pawn on g7 promotes to queen while Black king is on h8
  const promoFen = "7k/5pP1/5P2/8/8/8/8/4K3 w - - 0 1";
  const resolved = resolvePremoveOnTurn({
    fenAfterOpponent: promoFen,
    color: "w",
    queue: [
      { from: "g7", to: "g8", promotion: "q" },
      { from: "e1", to: "e2" }
    ]
  });
  assert.equal(resolved.executeUci, "g7g8q");
  assert.deepEqual(resolved.remainingQueue, [{ from: "e1", to: "e2" }]);

  // Actual checkmate position clears remaining queue
  const mateFen = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
  const mateResolved = resolvePremoveOnTurn({
    fenAfterOpponent: mateFen,
    color: "w",
    queue: [
      { from: "f7", to: "g7" },
      { from: "g6", to: "h6" }
    ]
  });
  assert.equal(mateResolved.executeUci, "f7g7");
  assert.deepEqual(mateResolved.remainingQueue, []);
});

test("premoveSquareHighlights deduplicates overlapping chain squares", () => {
  const highlights = premoveSquareHighlights(
    [
      { from: "g1", to: "f3" },
      { from: "f3", to: "g5" }
    ],
    "rgba(235, 97, 80, 0.55)"
  );
  assert.deepEqual(highlights, [
    { square: "g1", color: "rgba(235, 97, 80, 0.55)" },
    { square: "f3", color: "rgba(235, 97, 80, 0.55)" },
    { square: "g5", color: "rgba(235, 97, 80, 0.55)" }
  ]);
  assert.equal(START_FEN.length > 0, true);
});
