import assert from "node:assert/strict";
import test from "node:test";
import { orderUserPuzzlesForPractice } from "../src/index.ts";

test("orders by explicit puzzleIds and skips unknown IDs without mutating input", () => {
  const puzzles = [
    { id: "p-a", gameId: "g1", gamePly: 10 },
    { id: "p-b", gameId: "g1", gamePly: 20 },
    { id: "p-c", gameId: "g2", gamePly: 5 }
  ];
  const snapshot = [...puzzles];

  const ordered = orderUserPuzzlesForPractice(puzzles, {
    puzzleIds: ["p-c", "missing", "p-a"]
  });

  assert.deepEqual(
    ordered.map((item) => item.id),
    ["p-c", "p-a"]
  );
  assert.deepEqual(puzzles, snapshot);
});

test("orders by imported game order, then gamePly, then id.localeCompare on ties", () => {
  const puzzles = [
    { id: "ug_b", gameId: "game-2", gamePly: 14 },
    { id: "ug_orphan_b", gameId: "game-unknown", gamePly: 8 },
    { id: "ug_a", gameId: "game-2", gamePly: 14 },
    { id: "ug_late", gameId: "game-1", gamePly: 30 },
    { id: "ug_orphan_a", gameId: "game-unknown", gamePly: 8 },
    { id: "ug_early", gameId: "game-1", gamePly: 12 },
    { id: "ug_g2_early", gameId: "game-2", gamePly: 6 }
  ];
  const snapshot = [...puzzles];

  const ordered = orderUserPuzzlesForPractice(puzzles, {
    gameOrderIds: ["game-2", "game-1"]
  });

  assert.deepEqual(
    ordered.map((item) => item.id),
    [
      "ug_g2_early",
      "ug_a",
      "ug_b",
      "ug_early",
      "ug_late",
      "ug_orphan_a",
      "ug_orphan_b"
    ]
  );
  assert.deepEqual(puzzles, snapshot);
});

test("treats an empty puzzleIds list as unspecified and falls back to game order", () => {
  const puzzles = [
    { id: "p-2", gameId: "g2", gamePly: 4 },
    { id: "p-1", gameId: "g1", gamePly: 18 }
  ];

  const ordered = orderUserPuzzlesForPractice(puzzles, {
    puzzleIds: [],
    gameOrderIds: ["g1", "g2"]
  });

  assert.deepEqual(
    ordered.map((item) => item.id),
    ["p-1", "p-2"]
  );
});
