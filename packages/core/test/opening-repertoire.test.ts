import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import {
  analyzeOpeningRepertoire,
  buildOpeningRepertoireTree,
  buildRepertoireBreadcrumbs,
  computeSubtreeFindingSummary,
  createRepertoireCpScore,
  detectRepertoireDrift,
  normalizeOpeningName,
  normalizeRepertoireFenKey,
  openingFamilyName,
  repertoireGameFromPgn,
  repertoireGameFromSans,
  resolveNodeOpeningName,
  selectRepertoireEvalTargets,
  selectRepertoireEvalTargetsWithMeta,
  shouldUpgradeOpeningChildMultiPv,
  type RepertoireColor,
  type RepertoireGameInput,
  type RepertoireGameOutcome,
  type RepertoireNodeEvalInput,
  type RepertoireNodeMaiaInput
} from "../src/index.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW_MS = Date.UTC(2026, 10, 28, 12, 0, 0);

function fenAfterSans(sans: readonly string[]): { fenKey: string; fullFen: string } {
  const c = new Chess();
  for (const san of sans) {
    const mv = c.move(san);
    if (!mv) throw new Error(`Illegal SAN in test fixture: ${san}`);
  }
  const fullFen = c.fen();
  return { fenKey: normalizeRepertoireFenKey(fullFen), fullFen };
}

function makeGames(
  prefix: string,
  userColor: RepertoireColor,
  sans: readonly string[],
  counts: { win?: number; draw?: number; loss?: number },
  ageDays = 10,
  openingName?: string
): RepertoireGameInput[] {
  const out: RepertoireGameInput[] = [];
  let idx = 0;
  const entries: Array<[RepertoireGameOutcome, number]> = [
    ["win", counts.win ?? 0],
    ["draw", counts.draw ?? 0],
    ["loss", counts.loss ?? 0]
  ];
  for (const [outcome, n] of entries) {
    for (let i = 0; i < n; i++) {
      idx++;
      out.push(
        repertoireGameFromSans({
          id: `${prefix}-${idx}`,
          sans,
          userColor,
          outcome,
          playedAtMs: BASE_NOW_MS - ageDays * DAY_MS,
          ...(openingName ? { openingName } : {})
        })
      );
    }
  }
  return out;
}

function makeEval(
  sans: readonly string[],
  lines: Array<{ move: string; whiteCp: number; pv?: string[] }>
): RepertoireNodeEvalInput {
  const { fenKey } = fenAfterSans(sans);
  const turn = (fenKey.split(" ")[1] === "b" ? "b" : "w") as RepertoireColor;
  return {
    fenKey,
    lines: lines.map((l) => ({
      move: l.move,
      score: createRepertoireCpScore(l.whiteCp, turn),
      ...(l.pv ? { pv: l.pv } : {})
    }))
  };
}

test("merges transpositions into a single normalized FEN node", () => {
  const games = [
    ...makeGames("t1", "w", ["d4", "Nf6", "c4", "e6", "Nc3"], { win: 4 }),
    ...makeGames("t2", "w", ["c4", "Nf6", "d4", "e6", "Nc3"], { win: 1, loss: 1 })
  ];
  const tree = buildOpeningRepertoireTree(games, "w", { referenceTimestampMs: BASE_NOW_MS });
  const merged = fenAfterSans(["d4", "Nf6", "c4", "e6"]);
  const node = tree.nodes[merged.fenKey];
  assert.ok(node, "expected transposed FEN node to exist");
  assert.equal(node.visits, 6);
  assert.equal(node.moves[0]?.san, "Nc3");
  assert.equal(node.moves[0]?.count, 6);
  assert.equal(node.canonicalLine, "1. d4 Nf6 2. c4 e6");
});

test("repertoireGameFromPgn skips custom-FEN sparring games ([SetUp 1])", () => {
  const customPgn = [
    '[Event "Sparring"]',
    '[SetUp "1"]',
    '[FEN "rnbqkbnr/pp2pppp/2p5/3p4/3P4/2N5/PPP1PPPP/R1BQKBNR b KQkq - 1 3"]',
    "",
    "3... Nf6 4. Bf4 e6 1-0"
  ].join("\n");
  const parsed = repertoireGameFromPgn({
    id: "spar-1",
    pgn: customPgn,
    userColor: "b",
    outcome: "loss",
    playedAtMs: BASE_NOW_MS
  });
  assert.equal(parsed, undefined);

  const normalPgn = [
    '[Event "Live"]',
    '[ECO "B12"]',
    '[Opening "Caro-Kann Defense"]',
    "",
    "1. e4 c6 2. d4 d5 3. e5 c5 0-1"
  ].join("\n");
  const normal = repertoireGameFromPgn({
    id: "live-1",
    pgn: normalPgn,
    userColor: "b",
    outcome: "win",
    playedAtMs: BASE_NOW_MS
  });
  assert.ok(normal);
  assert.equal(normal.moves.length, 6);
  assert.equal(normal.eco, "B12");
});

test("detects repertoire drift when switching 1.d4 defense from 1...Nf6 to 1...d5", () => {
  const games = [
    ...makeGames("old-kid", "b", ["d4", "Nf6", "c4", "g6", "Nc3", "Bg7"], { win: 4, loss: 6 }, 300),
    ...makeGames("new-slav", "b", ["d4", "d5", "c4", "c6", "Nc3", "Nf6"], { win: 3, loss: 7 }, 20)
  ];
  const tree = buildOpeningRepertoireTree(games, "b", { referenceTimestampMs: BASE_NOW_MS });
  const drift = detectRepertoireDrift(tree);
  assert.ok(drift.length >= 1, "expected drift item at 1.d4");
  const d4Drift = drift.find((d) => d.canonicalLine === "1. d4");
  assert.ok(d4Drift);
  assert.equal(d4Drift.previousTopMoveSan, "Nf6");
  assert.equal(d4Drift.currentTopMoveSan, "d5");
  assert.ok(d4Drift.shiftMagnitude >= 0.9);
});

test("2x2 classifier separates Working Trap from Active Leak using actual score + punishment rate", () => {
  // White plays:
  // 1) Baseline healthy games (~55% overall)
  // 2) Working Trap: 1.d4 Nf6 2.Nc3 g6 3.Bf4 Bg7 4.e4 d6 5.e5?! -> wins 9/12 (75%), opponents rarely play 5...Nh5
  // 3) Active Leak: 1.d4 c6 2.Nc3 d5 3.Bf4 Bf5 4.f3 e6 5.g4?! -> wins 2/10 (20%), opponents ALWAYS play 5...Bg6
  const games: RepertoireGameInput[] = [
    ...makeGames("base", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "a6", "e3", "e6"], { win: 11, loss: 9 }, 30),
    // Trap games: 10 opponents play dxe5 (bad for black, white wins 8/10), only 2 play Nh5 (white 1/2)
    ...makeGames(
      "trap-fall",
      "w",
      ["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "dxe5", "dxe5"],
      { win: 8, loss: 2 },
      20
    ),
    ...makeGames(
      "trap-punish",
      "w",
      ["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "Nh5", "Bd2"],
      { win: 1, loss: 1 },
      20
    ),
    // Active Leak games: 10/10 opponents play Bg6 and white scores 20%
    ...makeGames(
      "leak-g4",
      "w",
      ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4"],
      { win: 2, loss: 8 },
      15
    )
  ];

  const nodeEvals: RepertoireNodeEvalInput[] = [
    // Trap before/after
    makeEval(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6"], [
      { move: "d1d2", whiteCp: 70, pv: ["d1d2", "c7c6"] }
    ]),
    makeEval(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5"], [
      { move: "f6h5", whiteCp: -67, pv: ["f6h5", "f4d2", "d6e5"] }
    ]),
    makeEval(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "dxe5"], [
      { move: "d4e5", whiteCp: 80 }
    ]),
    // Leak before/after
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [
      { move: "e2e4", whiteCp: 53, pv: ["e2e4", "f5g6"] }
    ]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [
      { move: "f5g6", whiteCp: -55, pv: ["f5g6", "h4", "h5"] }
    ])
  ];

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  const trap = result.white.workingTraps.find((t) => t.playedSan === "e5");
  assert.ok(trap, "expected 5.e5?! to be classified as a working_trap");
  assert.equal(trap.quadrant, "working_trap");
  assert.ok(
    !result.white.activeLeaks.some((l) => l.playedSan === "e5"),
    "working trap 5.e5?! must NOT pollute activeLeaks"
  );

  const leak = result.white.activeLeaks.find((l) => l.playedSan === "g4");
  assert.ok(leak, "expected 5.g4?! to be classified as an active_leak");
  assert.equal(leak.quadrant, "active_leak");
  assert.equal(leak.bestSan, "e4");
  assert.equal(leak.observedPunishRate, 1);

  // Reinforcement should generate a Contrastive Arrow Duel for g4 vs e4, NOT for working trap e5
  const duel = result.white.reinforcementActions.find(
    (a) => a.kind === "contrastive_arrow_duel" && a.habitualMoveSan === "g4"
  );
  assert.ok(duel, "expected contrastive_arrow_duel for active leak 5.g4");
  assert.equal(duel.recommendedMoveSan, "e4");
  assert.ok(
    !result.white.reinforcementActions.some((a) => a.habitualMoveSan === "e5"),
    "working trap should not generate nagging reinforcement action"
  );
});

test("Maia2 punishment probability can promote a small-sample dubious move to Active Leak", () => {
  const games: RepertoireGameInput[] = [
    ...makeGames("base", "b", ["e4", "c6", "d4", "d5", "e5", "c5"], { win: 6, loss: 4 }, 20),
    // Only 2 games so far (1W-1L = 50%), neither opponent found Qb3 yet,
    // BUT Maia2 at user's rating predicts 65% of opponents play Qb3!
    ...makeGames("slav-bf5", "b", ["d4", "d5", "c4", "c6", "Nc3", "Bf5", "e3", "e6"], { win: 1, loss: 1 }, 10)
  ];

  const beforeEval = makeEval(["d4", "d5", "c4", "c6", "Nc3"], [{ move: "g8f6", whiteCp: 24 }]);
  const afterEval = makeEval(["d4", "d5", "c4", "c6", "Nc3", "Bf5"], [{ move: "d1b3", whiteCp: 210 }]);
  const afterOppEval = makeEval(["d4", "d5", "c4", "c6", "Nc3", "Bf5", "e3"], [{ move: "e7e6", whiteCp: 15 }]);
  const afterKey = fenAfterSans(["d4", "d5", "c4", "c6", "Nc3", "Bf5"]).fenKey;

  const nodeMaiaPolicies: RepertoireNodeMaiaInput[] = [
    {
      fenKey: afterKey,
      ratingBand: 1400,
      moveProbabilities: { d1b3: 0.65, e2e3: 0.25 }
    }
  ];

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals: [beforeEval, afterEval, afterOppEval],
    nodeMaiaPolicies,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  const leak = result.black.activeLeaks.find((l) => l.playedSan === "Bf5");
  assert.ok(leak, "expected high Maia2 punishment probability to classify 3...Bf5 as active_leak");
  assert.equal(leak.maiaPunishProb, 0.65);
  assert.ok((leak.effectivePunishProb ?? 0) > 0.35);
});

test("detects Practical Blind Spot on winning/equal positions with severe score collapse or high entropy", () => {
  const games: RepertoireGameInput[] = [
    ...makeGames("ck-adv", "b", ["e4", "c6", "d4", "d5", "e5", "c5"], { win: 12, loss: 6 }, 25),
    // Alien Gambit 5.Ng5: Black tries 4 scattered moves and loses 6/8
    ...makeGames("alien-1", "b", ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "e6", "Nxf7"], { loss: 2 }, 15),
    ...makeGames("alien-2", "b", ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7"], { loss: 2 }, 15),
    ...makeGames("alien-3", "b", ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "Bf5", "N5h3"], { loss: 2 }, 15),
    ...makeGames("alien-4", "b", ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "c5", "Be3"], { win: 2 }, 15)
  ];

  const alienEval = makeEval(
    ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5"],
    [{ move: "c6c5", whiteCp: -25, pv: ["c6c5", "c2c3", "b8c6"] }]
  );
  const afterC5Key = fenAfterSans([
    "e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "c5"
  ]).fenKey;

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals: [alienEval],
    nodeMaiaPolicies: [
      { fenKey: afterC5Key, ratingBand: 1400, moveProbabilities: { c2c3: 0.45, f1c4: 0.35, c1e3: 0.15 } }
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  const spot = result.black.practicalBlindSpots.find((s) => s.canonicalLine.endsWith("5. Ng5"));
  assert.ok(spot, "expected Alien Gambit 5.Ng5 to surface as practical_blind_spot");
  assert.ok(spot.responseEntropy >= 1.9);
  assert.equal(spot.bestSan, "c5");

  const drill = result.black.reinforcementActions.find(
    (a) => a.kind === "short_line_drill" && a.recommendedMoveSan === "c5"
  );
  assert.ok(drill, "expected short_line_drill for high-entropy Alien Gambit node");
  assert.ok((drill.expectedOpponentReplies?.length ?? 0) >= 2);

  const spar = result.black.reinforcementActions.find(
    (a) => a.kind === "maia_sparring" && a.canonicalLine.endsWith("5. Ng5")
  );
  assert.ok(spar, "expected maia_sparring action for severe practical blind spot");
  assert.equal(spar.seedFen, spot.fullFen);
});

test("detects Negative-Transfer Sibling board diff and folds downstream DAG symptoms", () => {
  // Winning sibling: Black HAS Nf6 (1.d4 d5 2.Nc3 Nf6 3.Bf4 Bf5 4.f3 e6 5.g4) -> White scores 70%
  // Failing line: Black has c6 instead of Nf6 (1.d4 c6 2.Nc3 d5 3.Bf4 Bf5 4.f3 e6 5.g4 Bg6 6.h4 h6 7.e3) -> White scores 25%
  const games: RepertoireGameInput[] = [
    ...makeGames(
      "sib-nf6",
      "w",
      ["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4"],
      { win: 7, loss: 3 },
      20
    ),
    ...makeGames(
      "fail-c6",
      "w",
      ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4", "h6", "e3"],
      { win: 2, loss: 6 },
      15
    )
  ];

  const nodeEvals: RepertoireNodeEvalInput[] = [
    // Verified winning sibling eval: 5.g4 is objectively sound when Black has Nf6!
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"], [{ move: "g2g4", whiteCp: 45 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: 40 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -55 }]),
    // Downstream symptom at ply 12 (already degraded at -95cp, e3 drops further to -170cp)
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4", "h6"], [
      { move: "d1d2", whiteCp: -95 }
    ]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4", "h6", "e3"], [
      { move: "f8d6", whiteCp: -170 }
    ])
  ];

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  const g4Leak = result.white.activeLeaks.find((l) => l.playedSan === "g4");
  assert.ok(g4Leak, "expected root 5.g4 leak");
  // Downstream 7.e3 should be folded into root 5.g4
  assert.equal(g4Leak.foldedChildCount, 1);
  assert.ok(!result.white.activeLeaks.some((l) => l.playedSan === "e3"));

  // Negative-transfer sibling should identify the Nf6 vs c6 board diff!
  assert.ok(g4Leak.negativeTransferSibling, "expected negative transfer sibling to be detected");
  assert.equal(g4Leak.negativeTransferSibling.sharedMoveSan, "g4");
  assert.ok(g4Leak.negativeTransferSibling.boardDiff.addedPieces.includes("bPc6"));
  assert.ok(g4Leak.negativeTransferSibling.boardDiff.removedPieces.includes("bNf6"));

  const duel = result.white.reinforcementActions.find((a) => a.kind === "contrastive_arrow_duel");
  assert.ok(duel?.contrastiveSiblingFen, "expected contrastive sibling FEN wired into Arrow Duel action");
});

test("clusters recurring cross-FEN habits (e.g. ...Bg4 -> h3 -> ...Bh5 across transpositions)", () => {
  const games: RepertoireGameInput[] = [
    ...makeGames("base", "b", ["e4", "c6", "d4", "d5", "e5", "c5"], { win: 6, loss: 6 }, 25),
    // Position A: Exchange with Nc3 (6 games -> working trap)
    ...makeGames(
      "bh5-a",
      "b",
      ["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Nf6", "Nc3", "Bg4", "h3", "Bh5", "Be2"],
      { win: 5, loss: 1 },
      20
    ),
    // Position B: Exchange without Nc3 (6 games -> working trap)
    ...makeGames(
      "bh5-b",
      "b",
      ["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Bg4", "h3", "Bh5", "Be2"],
      { win: 4, loss: 2 },
      20
    )
  ];

  const nodeEvals: RepertoireNodeEvalInput[] = [
    makeEval(["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Nf6", "Nc3", "Bg4", "h3"], [
      { move: "g4f3", whiteCp: 0 }
    ]),
    makeEval(["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Nf6", "Nc3", "Bg4", "h3", "Bh5"], [
      { move: "g2g4", whiteCp: 175 }
    ]),
    makeEval(["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Nf6", "Nc3", "Bg4", "h3", "Bh5", "Be2"], [
      { move: "e7e6", whiteCp: 10 }
    ]),
    makeEval(["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Bg4", "h3"], [
      { move: "g4f3", whiteCp: 30 }
    ]),
    makeEval(["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Bg4", "h3", "Bh5"], [
      { move: "g2g4", whiteCp: 120 }
    ]),
    makeEval(["e4", "c6", "Nf3", "d5", "exd5", "cxd5", "d4", "Bg4", "h3", "Bh5", "Be2"], [
      { move: "e7e6", whiteCp: 10 }
    ])
  ];

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  const cluster = result.black.habitClusters.find((c) => c.clusterKey === "b:B:g4->h5");
  assert.ok(cluster, "expected cross-FEN Bh5 habit cluster");
  assert.equal(cluster.distinctPositions, 2);
  assert.equal(cluster.totalOccurrences, 12);
  assert.equal(cluster.triggerMoveSan, "h3");
  assert.equal(cluster.quadrant, "working_trap");
});

test("selectRepertoireEvalTargets respects target cap and pairs parents with children", () => {
  const games = [
    ...makeGames("g1", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "e6", "e3", "c5"], { win: 5, loss: 5 }, 10),
    ...makeGames("g2", "w", ["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6"], { win: 4, loss: 2 }, 10)
  ];
  const tree = buildOpeningRepertoireTree(games, "w", { referenceTimestampMs: BASE_NOW_MS });
  const targets = selectRepertoireEvalTargets(tree, 6);
  assert.equal(targets.length, 6);
  // First user-turn parent and its child should both be included together
  const userTargets = targets.filter((t) => t.isUserTurn);
  const childTargets = targets.filter((t) => !t.isUserTurn);
  assert.ok(userTargets.length >= 1 && childTargets.length >= 1);
});

test("buildRepertoireBreadcrumbs and computeSubtreeFindingSummary connect browsing from Start to downstream leaks", () => {
  const games = [
    ...makeGames("sib", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 8, loss: 2 }, 15),
    ...makeGames("leak", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 7 }, 10)
  ];
  const nodeEvals = [
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 53 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -55 }])
  ];
  const analysis = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const tree = analysis.trees.white;

  const leak = analysis.white.activeLeaks[0]!;
  const breadcrumbs = buildRepertoireBreadcrumbs(tree, leak.fenKey, leak.canonicalLine);
  assert.equal(breadcrumbs[0]?.label, "Start");
  assert.equal(breadcrumbs[1]?.label, "1. d4");
  assert.equal(breadcrumbs[breadcrumbs.length - 1]?.fenKey, leak.fenKey);

  const subtree = computeSubtreeFindingSummary(tree, analysis.white);
  const afterD4C6 = fenAfterSans(["d4", "c6"]).fenKey;
  assert.equal(subtree[afterD4C6]?.activeLeaks, 1, "ancestor 1.d4 c6 should show 1 downstream active leak");
  assert.equal(subtree[leak.fenKey]?.directFinding?.id, leak.id);
  const mainLine = analysis.white.mainLines[0]!;
  assert.ok(mainLine.wins + mainLine.draws + mainLine.losses === mainLine.visits);
});

test("retires a cured habit from Active Leaks & Reinforcement when player now plays the right move", () => {
  // Owner's stress test:
  // 12 old games (300 days ago) playing the mistake 5.g4?!, then 12 recent games (15 days ago)
  // reaching the EXACT same position and playing the engine move 5.e4!
  // Plus a NEW active leak played 4 times last month.
  const games: RepertoireGameInput[] = [
    ...makeGames("old-mistake", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 10 }, 300),
    ...makeGames("fixed-now", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "e4", "Bg6"], { win: 8, loss: 4 }, 15),
    ...makeGames("recent-leak", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "c5", "dxc5", "Nc6"], { win: 1, loss: 3 }, 20)
  ];

  const nodeEvals = [
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55, pv: ["e2e4", "f5g6"] }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -65, pv: ["f5g6", "h4"] }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "c5"], [{ move: "e2e3", whiteCp: 35, pv: ["e2e3", "c5d4"] }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "c5", "dxc5"], [{ move: "b8c6", whiteCp: -85, pv: ["b8c6", "e2e3", "e7e5"] }])
  ];

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  // Cured 5.g4 must NOT be in activeLeaks or reinforcementActions!
  assert.ok(
    !result.white.activeLeaks.some((l) => l.playedSan === "g4"),
    "cured habit 5.g4 must be retired from activeLeaks"
  );
  assert.ok(
    !result.white.reinforcementActions.some((a) => a.habitualMoveSan === "g4"),
    "cured habit 5.g4 must not generate a drill"
  );
  // Cured 5.g4 should be recorded in resolvedHabits
  const resolved = result.white.resolvedHabits.find((h) => h.playedSan === "g4");
  assert.ok(resolved, "cured habit 5.g4 should appear in resolvedHabits");
  assert.equal(resolved.isResolved, true);
  assert.equal(resolved.recentMoveCount, 0);
  assert.equal(resolved.recentVisits, 12);

  // Meanwhile the recent active leak (4.dxc5) should be ranked #1!
  assert.equal(result.white.activeLeaks[0]?.playedSan, "dxc5");
  assert.deepEqual(result.white.activeLeaks[0]?.refutationPvUci, ["b8c6", "e2e3", "e7e5"]);
});

test("retires a habit cured INSIDE the 180-day window (20 mistakes 90 days ago, 20 correct moves 15 days ago)", () => {
  const games: RepertoireGameInput[] = [
    ...makeGames("within-window-old-mistake", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 3, loss: 17 }, 90),
    ...makeGames("within-window-cured", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "e4", "Bg6"], { win: 14, loss: 6 }, 15)
  ];
  const nodeEvals = [
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55, pv: ["e2e4", "f5g6"] }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -65, pv: ["f5g6", "h4"] }])
  ];
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    !result.white.activeLeaks.some((l) => l.playedSan === "g4"),
    "20 consecutive recent correct moves inside the 180-day window must retire g4 from activeLeaks"
  );
  assert.ok(
    !result.white.reinforcementActions.some((a) => a.habitualMoveSan === "g4"),
    "retired within-window habit must not generate reinforcement actions"
  );
  const resolved = result.white.resolvedHabits.find((h) => h.playedSan === "g4");
  assert.ok(resolved, "retired within-window habit should appear in resolvedHabits");
  assert.equal(resolved.isResolved, true);
});

test("statistical significance suppresses coin-flip noise in Blind Spots and Core Strengths", () => {
  // 200 balanced coin-flip games across 10 openings (10W-10L each, plus one 8W-12L mild drift):
  // none should trigger a spurious Practical Blind Spot or Core Strength.
  const lines: string[][] = [
    ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"],
    ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"],
    ["e4", "c5", "Nf3", "d6", "d4", "cxd4"],
    ["e4", "c5", "Nc3", "Nc6", "g3", "g6"],
    ["e4", "e6", "d4", "d5", "Nc3", "Nf6"],
    ["e4", "c6", "d4", "d5", "Nc3", "dxe4"],
    ["d4", "d5", "c4", "e6", "Nc3", "Nf6"],
    ["d4", "Nf6", "c4", "g6", "Nc3", "Bg7"]
  ];
  const games: RepertoireGameInput[] = [];
  const evals: RepertoireNodeEvalInput[] = [];
  lines.forEach((sans, idx) => {
    // 4W-6L (40% vs 50% baseline) is normal coin-flip variance, NOT a blind spot
    const wins = idx % 2 === 0 ? 4 : 6;
    const losses = 10 - wins;
    games.push(...makeGames(`cf-${idx}`, "w", sans, { win: wins, loss: losses }, 20));
    evals.push(makeEval(sans.slice(0, 4), [{ move: "e1g1", whiteCp: 15 }]));
  });

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals: evals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  assert.equal(result.white.practicalBlindSpots.length, 0, "4/10 vs 50% coin-flip should not flag blind spots");
  assert.equal(result.white.coreStrengths.length, 0, "6/10 vs 50% coin-flip should not flag core strengths");

  // Also verify Phase 1 (no evals) never hallucinates unverified blind spots
  const noEvalGames = [
    ...makeGames("ok", "w", ["e4", "e5", "Nf3", "Nc6"], { win: 16, loss: 4 }, 20),
    ...makeGames("bad", "w", ["d4", "d5", "c4", "e6"], { win: 1, loss: 11 }, 20)
  ];
  const phase1 = analyzeOpeningRepertoire({
    games: noEvalGames,
    nodeEvals: [],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.equal(phase1.white.practicalBlindSpots.length, 0, "Phase 1 without Stockfish evals must not emit unverified blind spots");
});

test("deduplicates repeated positions within the same game and blocks high-punishment Working Traps", () => {
  // Single game repeating Nf3-g1-f3 should only count as 1 visit to each FEN
  const repGame = repertoireGameFromSans({
    id: "rep-1",
    sans: ["e4", "e5", "Nf3", "Nc6", "Ng1", "Nb8", "Nf3", "Nc6", "Ng1", "Nb8"],
    userColor: "w",
    outcome: "loss",
    playedAtMs: BASE_NOW_MS - 5 * DAY_MS
  });
  const tree = buildOpeningRepertoireTree([repGame], "w", { referenceTimestampMs: BASE_NOW_MS });
  const afterE4E5 = fenAfterSans(["e4", "e5"]).fenKey;
  assert.equal(tree.nodes[afterE4E5]?.visits, 1, "repeated FEN in one game must count once");
  assert.equal(tree.nodes[afterE4E5]?.moves[0]?.count, 1, "repeated edge in one game must count once");

  // Working Trap guard: even if player won 6/8 (75%) by luck, if opponents punish 100% of the time,
  // it MUST remain an active_leak, NOT a working_trap!
  const games = [
    ...makeGames("base", "w", ["d4", "d5", "Nc3", "Nf6"], { win: 6, loss: 6 }, 20),
    ...makeGames("lucky-blunder", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 6, loss: 2 }, 15)
  ];
  const nodeEvals = [
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -75 }])
  ];
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    result.white.activeLeaks.some((l) => l.playedSan === "g4"),
    "heavily punished mistake must remain active_leak even if lucky score is above baseline"
  );
  assert.ok(
    !result.white.workingTraps.some((t) => t.playedSan === "g4"),
    "heavily punished mistake must NOT be classified as working_trap"
  );
});

test("isolates malformed PGNs without throwing and rejects objectively bad negative-transfer siblings", () => {
  const broken = repertoireGameFromPgn({
    id: "bad-pgn",
    pgn: "this is not valid pgn ??? 99. Zx9",
    userColor: "w",
    outcome: "loss",
    playedAtMs: BASE_NOW_MS
  });
  assert.equal(broken, undefined);

  // Sibling where 5.g4 is ALSO objectively bad should be rejected by engine verification
  const games: RepertoireGameInput[] = [
    ...makeGames("sib-bad", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 7, loss: 3 }, 20),
    ...makeGames("fail-c6", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 6 }, 15)
  ];
  const nodeEvals: RepertoireNodeEvalInput[] = [
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 50 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -80 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -55 }])
  ];
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const failLeak = result.white.activeLeaks.find(
    (l) => l.canonicalLine.includes("1. d4 c6") && l.playedSan === "g4"
  );
  assert.ok(failLeak);
  assert.equal(
    failLeak.negativeTransferSibling,
    undefined,
    "sibling where Stockfish also flags the move as bad must be rejected"
  );
});

test("sharp opponent trap (Black vs Alien Gambit, 5 games, 0-20% score) gets priority eval budget and surfaces in practicalBlindSpots", () => {
  // 25 normal Caro-Kann Advance/Classical games (50-60% score) + 5 Alien Gambit games where Black loses 4/5 across scattered replies
  const alienPrefix = ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5"];
  const games: RepertoireGameInput[] = [
    ...makeGames("ck-adv-1", "b", ["e4", "c6", "d4", "d5", "e5", "Bf5", "Nf3", "e6", "Be2", "c5"], { win: 10, loss: 6 }, 15),
    ...makeGames("ck-ex-1", "b", ["e4", "c6", "d4", "d5", "exd5", "cxd5", "Bd3", "Nc6", "c3", "Nf6"], { win: 7, loss: 5 }, 12),
    ...makeGames("alien-h6", "b", [...alienPrefix, "h6", "Nxf7", "Kxf7"], { loss: 2 }, 10),
    ...makeGames("alien-bf5", "b", [...alienPrefix, "Bf5", "Bc4", "e6"], { loss: 1 }, 8),
    ...makeGames("alien-e6", "b", [...alienPrefix, "e6", "Bc4", "Be7"], { loss: 1 }, 6),
    ...makeGames("alien-g6", "b", [...alienPrefix, "g6", "Bc4", "Nd5"], { win: 1 }, 5)
  ];

  const blackTree = buildOpeningRepertoireTree(games, "b", { referenceTimestampMs: BASE_NOW_MS });
  const alienFenKey = fenAfterSans(alienPrefix).fenKey;

  // Even under a tight target budget (e.g. 8 targets), sharp-cliff reservation guarantees the Alien Gambit node is selected!
  const targets = selectRepertoireEvalTargets(blackTree, 8);
  assert.ok(
    targets.some((t) => t.fenKey === alienFenKey),
    "sharp win-rate-cliff trap (Alien Gambit, 5 games, 20% score) must be prioritized into tight eval budget"
  );

  // With Stockfish confirming Black is objectively better after 5.Ng5 (-120cp white = +120cp for Black),
  // Alien Gambit surfaces in practicalBlindSpots even with only 5 games (< 8)!
  const nodeEvals: RepertoireNodeEvalInput[] = [
    makeEval(alienPrefix, [{ move: "h7h6", whiteCp: -120, pv: ["h7h6", "g5f7", "e8f7"] }])
  ];
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    result.black.practicalBlindSpots.some((b) => b.fenKey === alienFenKey),
    "objectively winning 5-game Alien Gambit collapse must surface in practicalBlindSpots"
  );
});

test("selectRepertoireEvalTargetsWithMeta includes 4th+ children when maxTargets is unbounded so Deep Scan reaches 100% coverage", () => {
  // White plays 5 different 2nd moves after 1. d4 d5 (each >= 2 times)
  const games: RepertoireGameInput[] = [
    ...makeGames("m1", "w", ["d4", "d5", "Nc3", "Nf6"], { win: 2, loss: 2 }, 10),
    ...makeGames("m2", "w", ["d4", "d5", "Bf4", "Nf6"], { win: 2, loss: 2 }, 10),
    ...makeGames("m3", "w", ["d4", "d5", "c4", "e6"], { win: 2, loss: 2 }, 10),
    ...makeGames("m4", "w", ["d4", "d5", "Nf3", "Nf6"], { win: 2, loss: 2 }, 10),
    ...makeGames("m5", "w", ["d4", "d5", "e3", "Nf6"], { win: 2, loss: 2 }, 10)
  ];
  const tree = buildOpeningRepertoireTree(games, "w", { referenceTimestampMs: BASE_NOW_MS });
  const full = selectRepertoireEvalTargetsWithMeta(tree, Number.MAX_SAFE_INTEGER);
  assert.equal(
    full.targets.length,
    full.totalCandidates,
    "unbounded Deep Scan target selection must cover 100% of totalCandidates including 4th+ child moves"
  );
});

test("winning-position collapse catches realistic Alien Gambit (0/4 older than 180d with active parent, under a broader ancestor)", () => {
  const caroParent = ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6"];
  const alienTrigger = [...caroParent, "Nxf7"];
  const games: RepertoireGameInput[] = [
    // Realistic ~48% Black baseline across recent Caro-Kann games (including active parent 5.Ng5 h6!)
    ...makeGames("ck-adv", "b", ["e4", "c6", "d4", "d5", "e5", "Bf5", "Nf3", "e6"], { win: 14, loss: 15 }, 15),
    ...makeGames("ck-parent-recent", "b", [...caroParent, "N5f3", "Bf5", "Bd3", "Bxd3"], { win: 2, loss: 8 }, 20),
    // Rare opponent Alien Gambit faced 4 times > 200 days ago (0 recentVisits!) with 0/4 (0%)
    ...makeGames("alien-old", "b", [...alienTrigger, "Kxf7", "Bc4+", "e6"], { loss: 4 }, 220)
  ];

  const alienFenKey = fenAfterSans(alienTrigger).fenKey; // after 6.Nxf7 (4 visits, 0/4 = 0%)

  const nodeEvals: RepertoireNodeEvalInput[] = [
    makeEval(caroParent.slice(0, -1), [{ move: "h7h6", whiteCp: -20, pv: ["h7h6"] }]),
    makeEval(alienTrigger, [{ move: "e8f7", whiteCp: -260, pv: ["e8f7", "f1c4", "e7e6"] }])
  ];

  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  // Even though 6.Nxf7 had 0 visits in the last 180d, Black still plays 5.Ng5 h6 recently AND
  // even though 5.Ng5 is a broader 14-game blind spot, 6.Nxf7 (+260cp, 0%) MUST surface!
  const alienSpot = result.black.practicalBlindSpots.find((b) => b.fenKey === alienFenKey);
  assert.ok(
    alienSpot,
    `Alien Gambit (+260cp, 0/4, older than 180d with active parent) must surface in practicalBlindSpots; got: ${result.black.practicalBlindSpots.map((b) => b.canonicalLine).join(" | ")}`
  );
  assert.equal(alienSpot?.isAbandoned, false);
});

test("winning-position collapse surfaces 0/3 Alien Gambit (+250cp) vs realistic 48% Black baseline", () => {
  const alienTrigger = ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7"];
  const games: RepertoireGameInput[] = [
    ...makeGames("ck-base", "b", ["e4", "c6", "d4", "d5", "e5", "Bf5", "Nf3", "e6"], { win: 14, loss: 15 }, 15),
    ...makeGames("alien-3", "b", [...alienTrigger, "Kxf7", "Bc4+", "e6"], { loss: 3 }, 10)
  ];
  const alienFenKey = fenAfterSans(alienTrigger).fenKey;
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals: [makeEval(alienTrigger, [{ move: "e8f7", whiteCp: -250, pv: ["e8f7"] }])],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    result.black.practicalBlindSpots.some((b) => b.fenKey === alienFenKey),
    "0/3 collapse in a +250cp winning gambit refutation must surface in practicalBlindSpots"
  );
});

test("selectRepertoireEvalTargetsWithMeta attaches parentFenKeys and shouldUpgradeOpeningChildMultiPv guards mistake band", () => {
  const games = makeGames("parent-link", "w", ["e4", "e5", "Nf3", "Nc6", "Bc4"], { win: 2, loss: 2 }, 5);
  const tree = buildOpeningRepertoireTree(games, "w", { referenceTimestampMs: BASE_NOW_MS });
  const { targets } = selectRepertoireEvalTargetsWithMeta(tree, 50);

  const childTargets = targets.filter((t) => !t.isUserTurn);
  assert.ok(childTargets.length > 0);
  for (const child of childTargets) {
    assert.ok(
      child.parentFenKeys && child.parentFenKeys.length > 0,
      `expected parentFenKeys on child target ${child.fenKey}`
    );
  }

  const parentEval: RepertoireNodeEvalInput = {
    fenKey: "parent",
    lines: [{ move: "g1f3", score: createRepertoireCpScore(35, "w") }]
  };
  const soundChildEval: RepertoireNodeEvalInput = {
    fenKey: "sound",
    lines: [{ move: "b8c6", score: createRepertoireCpScore(15, "w") }]
  };
  const mistakeChildEval: RepertoireNodeEvalInput = {
    fenKey: "mistake",
    lines: [{ move: "d8h4", score: createRepertoireCpScore(-140, "w") }]
  };

  assert.equal(shouldUpgradeOpeningChildMultiPv([parentEval], soundChildEval, "w"), false);
  assert.equal(shouldUpgradeOpeningChildMultiPv([parentEval], mistakeChildEval, "w"), true);
});

test("normalizeOpeningName & resolveNodeOpeningName clean ECO slugs and prevent deep titles on Start/shallow nodes", () => {
  assert.equal(
    normalizeOpeningName("Sicilian Defense Canal Attack...4.d4 cxd4 5.Nxd4 Bd7"),
    "Sicilian Defense Canal Attack"
  );
  assert.equal(
    normalizeOpeningName("Alekhines Defense Scandinavian Variation 3.exd5 Nxd5 4.Nf3"),
    "Alekhine's Defense Scandinavian Variation"
  );
  assert.equal(
    normalizeOpeningName("Four Knights Game Scotch Variation Accepted...7.Bd3 O O 8.O O d5"),
    "Four Knights Game Scotch Variation Accepted"
  );
  assert.equal(
    normalizeOpeningName("Caro Kann Defense Two Knights Attack 3...dxe4 4.Nxe4"),
    "Caro-Kann Defense Two Knights Attack"
  );
  assert.equal(
    normalizeOpeningName("Englund Gambit 2.dxe5 Nc6 3.Nf3 Qe7"),
    "Englund Gambit"
  );
  assert.equal(
    normalizeOpeningName("Queens Pawn Opening Zukertort Variation 2...e6 3.Bf4 Nf6 4.Nbd2"),
    "Queen's Pawn Opening Zukertort Variation"
  );
  assert.equal(
    openingFamilyName("Alekhine's Defense Scandinavian Variation"),
    "Alekhine's Defense"
  );

  const mixed = new Map<string, number>([
    ["Sicilian Defense Canal Attack...4.d4 cxd4 5.Nxd4 Bd7", 5],
    ["Caro Kann Defense Two Knights Attack 3...dxe4", 4]
  ]);
  assert.equal(resolveNodeOpeningName(mixed, 0), undefined, "root Start node must never borrow a single game ECO title");
  assert.equal(resolveNodeOpeningName(mixed, 1), undefined, "mixed ply-1 node should stay unlabeled");

  const shallowAlekhine = new Map<string, number>([
    ["Alekhines Defense Scandinavian Variation 3.exd5 Nxd5 4.Nf3", 6],
    ["Alekhines Defense Modern Variation 3.d4 d6", 4]
  ]);
  assert.equal(resolveNodeOpeningName(shallowAlekhine, 2), "Alekhine's Defense");
  assert.equal(
    resolveNodeOpeningName(
      new Map([["Philidor Defense Hanham Lion Variation 5.Be2 Be7", 6]]),
      8
    ),
    "Philidor Defense Hanham Lion Variation"
  );
});

test("detectRepertoireDrift suppresses same-move top shifts even when distribution changes sharply", () => {
  // Older: 50% e4, 50% d4 (tie/slight e4 lead); Recent: 100% e4 -> TVD=0.50 (>= 0.45) but top move is still e4!
  const games: RepertoireGameInput[] = [
    ...makeGames("old-e4", "w", ["e4", "e5", "Nf3"], { win: 6 }, 240),
    ...makeGames("old-d4", "w", ["d4", "d5", "c4"], { win: 5 }, 240),
    ...makeGames("rec-e4", "w", ["e4", "e5", "Nf3"], { win: 15 }, 10)
  ];
  const tree = buildOpeningRepertoireTree(games, "w", { referenceTimestampMs: BASE_NOW_MS });
  const drift = detectRepertoireDrift(tree);
  assert.equal(
    drift.some((item) => item.previousTopMoveSan === item.currentTopMoveSan),
    false,
    "detectRepertoireDrift must never emit e4 -> e4 same-move shifts"
  );
});

test("analyzeOpeningRepertoire splits Tactical (B) vs Positional (A) Blind Spots with Tactical ordered first and marks underperforming user nodes needsMultiPv2", () => {
  const games: RepertoireGameInput[] = [
    ...makeGames("base", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "e6"], { win: 16, loss: 4 }, 10),
    // Tactical Blind Spot (B): 1. d4 e5 2. dxe5 d6 — unique best move Nf3 (+310 vs +20)
    ...makeGames("tac-a", "w", ["d4", "e5", "dxe5", "d6", "exd6", "Bxd6"], { loss: 4 }, 8),
    ...makeGames("tac-b", "w", ["d4", "e5", "dxe5", "d6", "Nc3", "dxe5"], { loss: 4 }, 8),
    // Positional Blind Spot (A): 1. d4 f5 2. g3 Nf6 — multiple equal moves (Bg2 +42 vs Nf3 +34)
    ...makeGames("pos-a", "w", ["d4", "f5", "g3", "Nf6", "Bg2", "e6"], { loss: 4 }, 9),
    ...makeGames("pos-b", "w", ["d4", "f5", "g3", "Nf6", "Nf3", "e6"], { loss: 4 }, 9)
  ];

  const englundKey = fenAfterSans(["d4", "e5", "dxe5", "d6"]).fenKey;
  const dutchKey = fenAfterSans(["d4", "f5", "g3", "Nf6"]).fenKey;
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals: [
      {
        fenKey: englundKey,
        lines: [
          { move: "g1f3", score: createRepertoireCpScore(310, "w"), pv: ["g1f3", "b8c6"] },
          { move: "e5d6", score: createRepertoireCpScore(20, "w"), pv: ["e5d6", "f8d6"] }
        ]
      },
      {
        fenKey: dutchKey,
        lines: [
          { move: "f1g2", score: createRepertoireCpScore(42, "w"), pv: ["f1g2", "e7e6"] },
          { move: "g1f3", score: createRepertoireCpScore(34, "w"), pv: ["g1f3", "e7e6"] }
        ]
      }
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });

  const tactical = result.white.practicalBlindSpots.find((b) => b.fenKey === englundKey);
  const positional = result.white.practicalBlindSpots.find((b) => b.fenKey === dutchKey);
  assert.ok(tactical, "expected tactical blind spot for Englund Gambit");
  assert.ok(positional, "expected positional blind spot for Dutch Defense");
  assert.equal(tactical.blindSpotKind, "tactical");
  assert.equal(positional.blindSpotKind, "positional");
  assert.ok(
    result.white.practicalBlindSpots.indexOf(tactical) <
      result.white.practicalBlindSpots.indexOf(positional),
    "Tactical Blind Spots (B) must be ordered before Positional Blind Spots (A)"
  );

  // Underperforming user-turn nodes must be tagged needsMultiPv2 so Phase-2 searches MultiPV=2.
  const englundTarget = result.white.evalTargets.find((t) => t.fenKey === englundKey);
  const dutchTarget = result.white.evalTargets.find((t) => t.fenKey === dutchKey);
  assert.equal(englundTarget?.needsMultiPv2, true);
  assert.equal(dutchTarget?.needsMultiPv2, true);
});

test("repertoireGameFromPgn and repertoireGameFromSans preserve legal prefix before an illegal later SAN", () => {
  const partialPgn = repertoireGameFromPgn({
    id: "partial-san",
    pgn: `[Event "Test"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Zx9 Nf6 1-0\n`,
    userColor: "w",
    outcome: "win",
    playedAtMs: BASE_NOW_MS
  });
  assert.ok(partialPgn, "expected legal prefix before illegal SAN to be preserved");
  assert.deepEqual(
    partialPgn.moves.map((m) => m.san),
    ["e4", "e5", "Nf3", "Nc6"]
  );

  const partialSans = repertoireGameFromSans({
    id: "partial-sans",
    sans: ["e4", "e5", "Zx9", "Nc6"],
    userColor: "w",
    outcome: "win",
    playedAtMs: BASE_NOW_MS
  });
  assert.deepEqual(
    partialSans.moves.map((m) => m.san),
    ["e4", "e5"]
  );

  const illegalFirst = repertoireGameFromPgn({
    id: "illegal-first",
    pgn: "1. Zx9 e5 1-0",
    userColor: "w",
    outcome: "loss",
    playedAtMs: BASE_NOW_MS
  });
  assert.equal(illegalFirst, undefined);
});

test("equal-score negative-transfer siblings preserve deterministic traversal-order winner", () => {
  // Two symmetric winning siblings (both 8/10 wins, same squareDistance=2, same move g4, both engineVerified)
  const games: RepertoireGameInput[] = [
    ...makeGames("sib-1", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 8, loss: 2 }, 30),
    ...makeGames("sib-2", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "c6", "g4", "Bg6"], { win: 8, loss: 2 }, 25),
    ...makeGames("fail", "w", ["d4", "d5", "Nc3", "Nc6", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 1, loss: 7 }, 10)
  ];
  const nodeEvals: RepertoireNodeEvalInput[] = [
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"], [{ move: "g2g4", whiteCp: 60 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: 55 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "c6"], [{ move: "g2g4", whiteCp: 60 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "c6", "g4"], [{ move: "f5g6", whiteCp: 55 }]),
    makeEval(["d4", "d5", "Nc3", "Nc6", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 40 }]),
    makeEval(["d4", "d5", "Nc3", "Nc6", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -180 }])
  ];
  const result = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const failLeak = result.white.activeLeaks.find((l) => l.playedSan === "g4");
  assert.ok(failLeak?.negativeTransferSibling, "expected verified sibling");
  assert.equal(
    failLeak.negativeTransferSibling.canonicalLine,
    "1. d4 d5 2. Nc3 Nf6 3. Bf4 Bf5 4. f3 e6"
  );
});

test("Phase 2 Pillar 1: protects sustained high-scoring gambits as practical_weapon, enforces punishment-evidence gate, and scopes observed punishment counts to edge games under transpositions", () => {
  // Baseline ~50% Black repertoire (20 games: 10W-10L)
  const baseGames = makeGames("p2-base", "b", ["e4", "c6", "d4", "d5", "e5", "Bf5"], { win: 10, loss: 10 }, 20);
  // Deliberate gambit weapon: 1.e4 e5 2.Nf3 Nf6 3.Nxe5 Nc6?! (Stafford-like)
  // Played 14 times: 11W-3L = 78.6% (vs ~57% overall baseline, z >= 1.28), opponents accept 4.Nxc6 12/14 times!
  const gambitAccepted = makeGames(
    "p2-gambit-acc",
    "b",
    ["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6", "Nxc6", "dxc6"],
    { win: 9, loss: 3 },
    15
  );
  const gambitDeclined = makeGames(
    "p2-gambit-dec",
    "b",
    ["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6", "Nf3", "Nxe4"],
    { win: 2, loss: 0 },
    15
  );
  // Transposition into the EXACT same child FEN (`after 3...Nc6`) via a different move order `1.e4 e5 2.Nf3 Nc6 3.Nxe5`?
  // Use a real transposition: 1.d4 d5 2.Nf3 Nc6 vs 1.Nf3 Nc6 2.d4 d5 -> after 3.c4 Bf5 vs 1.c4 Bf5 ...
  // Simpler exact transposition for White:
  // Path A: 1.d4 d5 2.Nf3 Nf6 3.Bf4 -> reaches target after 3.Bf4 (2 games: 1 punished, 1 non-punished)
  // Path B: 1.Nf3 Nf6 2.d4 d5 3.Bf4 -> transposes to same child node after 3.Bf4 (6 games: all 6 punished!)
  // Path A's observedEvaluatedReplyCount MUST be <= 2 (edge A's own games), never 8!
  const gambitGames = [...baseGames, ...gambitAccepted, ...gambitDeclined];
  const gambitEvalsWithEvidence = [
    makeEval(["e4", "e5", "Nf3", "Nf6", "Nxe5"], [{ move: "d7d6", whiteCp: 15 }]),
    makeEval(["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6"], [{ move: "e5c6", whiteCp: 190 }]),
    makeEval(["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6", "Nf3"], [{ move: "f6e4", whiteCp: 0 }])
  ];
  const withEvidence = analyzeOpeningRepertoire({
    games: gambitGames,
    nodeEvals: gambitEvalsWithEvidence,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const weapon = withEvidence.black.workingTraps.find((t) => t.playedSan === "Nc6");
  assert.ok(weapon, "sustained high-scoring gambit (n=14, 78.6%, z>=1.28) must be protected in workingTraps");
  assert.equal(weapon.weaponKind, "practical_weapon");
  assert.equal(weapon.observedPunishedCount, 12);
  assert.equal(weapon.observedEvaluatedReplyCount, 14);
  assert.ok(
    !withEvidence.black.activeLeaks.some((l) => l.playedSan === "Nc6"),
    "protected gambit must not appear in activeLeaks"
  );

  // Same high-scoring fixture WITHOUT any punishment evidence (remove declined reply eval and play only unknown replies, no Maia)
  const noEvidenceGames = [
    ...baseGames,
    ...makeGames("p2-gambit-unk", "b", ["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6", "d3", "Bc5"], { win: 11, loss: 3 }, 15)
  ];
  const withoutEvidence = analyzeOpeningRepertoire({
    games: noEvidenceGames,
    nodeEvals: [
      makeEval(["e4", "e5", "Nf3", "Nf6", "Nxe5"], [{ move: "d7d6", whiteCp: 15 }]),
      makeEval(["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6"], [{ move: "e5c6", whiteCp: 190 }])
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    !withoutEvidence.black.workingTraps.some((t) => t.playedSan === "Nc6"),
    "high-scoring dubious move with zero punishment evidence must NOT be classified as working_trap"
  );
  assert.ok(
    !withoutEvidence.black.activeLeaks.some((l) => l.playedSan === "Nc6"),
    "high-scoring dubious move with zero punishment evidence must NOT nag as active_leak either"
  );

  // Transposition-scoped observed punishment count check:
  // Path A: 1.d4 d5 2.Nf3 Nf6 3.g4?! (3 games, opponents reply 3...e6 non-punishing)
  // Path B: 1.Nf3 Nf6 2.d4 d5 3.g4?! (same 2-move transposition reaches same parent, wait: use different parent!)
  // Parent A: 1.d4 d5 2.c4 e6 3.g4?! -> reaches after 3.g4 (3 games, 0/3 punished: 3...Nf6)
  // Parent B: 1.c4 e6 2.d4 d5 3.g4?! -> same FEN as Parent A; instead transpose AFTER the move:
  // Move A: 1.e4 e5 2.Nf3 Nc6 3.g4?! (reaches X: 3 games, all 3...d6 non-punishing)
  // Move B: 1.e4 e5 2.g4?! Nc6 3.Nf3 (reaches X via Nf3: 6 games, all 6...d5 punishing!)
  const transGames = [
    ...makeGames("tr-base", "w", ["d4", "d5", "Nc3", "Nf6"], { win: 14, loss: 4 }, 20),
    ...makeGames("tr-a", "w", ["e4", "e5", "Nf3", "Nc6", "g4", "d6"], { win: 1, loss: 2 }, 15),
    ...makeGames("tr-b", "w", ["e4", "e5", "g4", "Nc6", "Nf3", "d5"], { win: 0, loss: 6 }, 15)
  ];
  const transEvals = [
    makeEval(["e4", "e5", "Nf3", "Nc6"], [{ move: "f1b5", whiteCp: 35 }]),
    makeEval(["e4", "e5", "Nf3", "Nc6", "g4"], [{ move: "d7d5", whiteCp: -150 }]),
    makeEval(["e4", "e5", "Nf3", "Nc6", "g4", "d6"], [{ move: "h2h3", whiteCp: 0 }])
  ];
  const transRes = analyzeOpeningRepertoire({
    games: transGames,
    nodeEvals: transEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const g4Trans = transRes.white.activeLeaks.find((l) => l.playedSan === "g4");
  assert.ok(g4Trans, "expected g4 active leak");
  assert.equal(g4Trans.moveCount, 3);
  assert.equal(
    g4Trans.observedEvaluatedReplyCount,
    3,
    "observedEvaluatedReplyCount must be scoped to edge's own games, never inflated to 9 by transposition"
  );
  assert.equal(g4Trans.observedPunishedCount, 0);

  // Rule A boundary (n=11 vs n=12) and Rule B boundary (effectivePunish 0.59 vs 0.60)
  const boundaryBase = makeGames("bnd-base", "b", ["e4", "c6", "d4", "d5", "e5", "Bf5"], { win: 10, loss: 10 }, 20);
  const bnd11 = makeGames("bnd-11", "b", ["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6", "Nxc6", "dxc6"], { win: 9, loss: 2 }, 15);
  const res11 = analyzeOpeningRepertoire({
    games: [...boundaryBase, ...bnd11],
    nodeEvals: gambitEvalsWithEvidence,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    res11.black.activeLeaks.some((l) => l.playedSan === "Nc6"),
    "n=11 (< 12) heavily punished move must stay active_leak (Rule A boundary)"
  );

  // Rule B: n=8, 6W-2L (75% vs ~57% baseline, z>=0.75) with exact boundary Maia punish 0.59 (< 0.60) -> practical_weapon;
  // same fixture with exact boundary Maia punish 0.60 (>= 0.60) -> active_leak!
  const bnd8 = makeGames("bnd-8", "b", ["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6", "d3", "Bc5"], { win: 6, loss: 2 }, 15);
  const nc6Key = fenAfterSans(["e4", "e5", "Nf3", "Nf6", "Nxe5", "Nc6"]).fenKey;
  const ruleBPass = analyzeOpeningRepertoire({
    games: [...boundaryBase, ...bnd8],
    nodeEvals: gambitEvalsWithEvidence.slice(0, 2),
    nodeMaiaPolicies: [{ fenKey: nc6Key, ratingBand: 1400, moveProbabilities: { e5c6: 0.59, d2d3: 0.41 } }],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    ruleBPass.black.workingTraps.some((t) => t.playedSan === "Nc6" && t.weaponKind === "practical_weapon"),
    "Rule B: n=8 winning move with effectivePunish 0.59 < 0.60 must classify as practical_weapon"
  );
  const ruleBBlock = analyzeOpeningRepertoire({
    games: [...boundaryBase, ...bnd8],
    nodeEvals: gambitEvalsWithEvidence.slice(0, 2),
    nodeMaiaPolicies: [{ fenKey: nc6Key, ratingBand: 1400, moveProbabilities: { e5c6: 0.6, d2d3: 0.4 } }],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    ruleBBlock.black.activeLeaks.some((l) => l.playedSan === "Nc6"),
    "Rule B: n=8 winning move with effectivePunish 0.60 >= 0.60 must stay active_leak"
  );
});

test("Phase 2 Pillar 2: Blind Spot checks sound-move share (7/2/1 entropy + 4/4 forced), reserves Positional cap slots (caps 1/2/3), and picks losing+winning sampleGameIds", () => {
  // 1) 7/2/1 split: player ALREADY plays sound best move 70% of the time (7/10, entropy > 1.15)
  //    but loses 8/10 overall -> alreadyPlaysBestMove MUST be true, blindSpotKind !== 'tactical',
  //    short_line_drill MUST be suppressed, maia_sparring kept, and sampleGameIds MUST include losses!
  const games721: RepertoireGameInput[] = [
    ...makeGames("bs-base", "w", ["d4", "d5", "Nc3", "Nf6"], { win: 18, loss: 6 }, 20),
    // 7 games playing best move Nf3: 2 recent wins (newest!) + 5 older losses
    ...makeGames("bs-best-loss", "w", ["d4", "e5", "dxe5", "d6", "Nf3", "Nc6"], { loss: 5 }, 25),
    ...makeGames("bs-best-win", "w", ["d4", "e5", "dxe5", "d6", "Nf3", "Nc6"], { win: 2 }, 5),
    // 2 games playing exd6 (loss) + 1 game playing Nc3 (loss) -> total 10 visits, entropy = 1.157 >= 1.0!
    ...makeGames("bs-alt1", "w", ["d4", "e5", "dxe5", "d6", "exd6", "Bxd6"], { loss: 2 }, 12),
    ...makeGames("bs-alt2", "w", ["d4", "e5", "dxe5", "d6", "Nc3", "dxe5"], { loss: 1 }, 12)
  ];
  const englundKey = fenAfterSans(["d4", "e5", "dxe5", "d6"]).fenKey;
  const res721 = analyzeOpeningRepertoire({
    games: games721,
    nodeEvals: [
      {
        fenKey: englundKey,
        lines: [
          { move: "g1f3", score: createRepertoireCpScore(310, "w"), pv: ["g1f3", "b8c6"] },
          { move: "e5d6", score: createRepertoireCpScore(20, "w"), pv: ["e5d6", "f8d6"] }
        ]
      }
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const spot721 = res721.white.practicalBlindSpots.find((b) => b.fenKey === englundKey);
  assert.ok(spot721, "expected Englund node to surface in practicalBlindSpots");
  assert.equal(spot721.alreadyPlaysBestMove, true, "70% best-move share must set alreadyPlaysBestMove=true");
  assert.equal(spot721.blindSpotKind, "positional");
  assert.ok(
    !res721.white.reinforcementActions.some(
      (a) => a.kind === "short_line_drill" && a.fenKey === englundKey
    ),
    "short_line_drill must be suppressed when player already plays sound move >= 70%"
  );
  assert.ok(
    res721.white.reinforcementActions.some(
      (a) => a.kind === "maia_sparring" && a.fenKey === englundKey
    ),
    "maia_sparring must remain available for middlegame follow-up practice"
  );
  assert.ok(
    spot721.sampleGameIds.some((id) => id.includes("loss") || id.includes("alt")),
    "Blind Spot sampleGameIds must prioritize actual losing games even when wins are newer"
  );
  assert.ok(
    spot721.sampleGameIds.some((id) => id.includes("win")),
    "Blind Spot sampleGameIds should include a contrasting win when available"
  );

  // 2) Fair cap reservation across caps 1, 2, 3 when both Tactical and Positional blind spots exist
  const capGames: RepertoireGameInput[] = [
    ...makeGames("cap-base", "w", ["c4", "e5", "Nc3", "Nf6"], { win: 20, loss: 4 }, 20),
    // 2 Tactical blind spots
    ...makeGames("cap-t1", "w", ["d4", "e5", "dxe5", "d6", "exd6", "Bxd6"], { loss: 8 }, 10),
    ...makeGames("cap-t2", "w", ["e4", "e5", "Nf3", "f5", "exf5", "e4"], { loss: 8 }, 10),
    // 2 Positional blind spots
    ...makeGames("cap-p1", "w", ["d4", "f5", "g3", "Nf6", "Bg2", "e6"], { loss: 8 }, 10),
    ...makeGames("cap-p2", "w", ["e4", "c5", "Nc3", "Nc6", "g3", "g6"], { loss: 8 }, 10)
  ];
  const capEvals: RepertoireNodeEvalInput[] = [
    {
      fenKey: fenAfterSans(["d4", "e5", "dxe5", "d6"]).fenKey,
      lines: [
        { move: "g1f3", score: createRepertoireCpScore(300, "w") },
        { move: "e5d6", score: createRepertoireCpScore(20, "w") }
      ]
    },
    {
      fenKey: fenAfterSans(["e4", "e5", "Nf3", "f5"]).fenKey,
      lines: [
        { move: "f3e5", score: createRepertoireCpScore(290, "w") },
        { move: "e4f5", score: createRepertoireCpScore(20, "w") }
      ]
    },
    {
      fenKey: fenAfterSans(["d4", "f5", "g3", "Nf6"]).fenKey,
      lines: [
        { move: "f1g2", score: createRepertoireCpScore(40, "w") },
        { move: "g1f3", score: createRepertoireCpScore(35, "w") }
      ]
    },
    {
      fenKey: fenAfterSans(["e4", "c5", "Nc3", "Nc6"]).fenKey,
      lines: [
        { move: "g2g3", score: createRepertoireCpScore(35, "w") },
        { move: "g1f3", score: createRepertoireCpScore(30, "w") }
      ]
    }
  ];
  const cap1 = analyzeOpeningRepertoire({
    games: capGames,
    nodeEvals: capEvals,
    options: { referenceTimestampMs: BASE_NOW_MS, maxFindingsPerQuadrant: 1 }
  });
  assert.equal(cap1.white.practicalBlindSpots.length, 1);
  assert.equal(cap1.white.practicalBlindSpots[0]?.blindSpotKind, "tactical");

  const cap2 = analyzeOpeningRepertoire({
    games: capGames,
    nodeEvals: capEvals,
    options: { referenceTimestampMs: BASE_NOW_MS, maxFindingsPerQuadrant: 2 }
  });
  assert.equal(cap2.white.practicalBlindSpots.length, 2);
  assert.equal(cap2.white.practicalBlindSpots.filter((b) => b.blindSpotKind === "tactical").length, 1);
  assert.equal(cap2.white.practicalBlindSpots.filter((b) => b.blindSpotKind === "positional").length, 1);

  const cap3 = analyzeOpeningRepertoire({
    games: capGames,
    nodeEvals: capEvals,
    options: { referenceTimestampMs: BASE_NOW_MS, maxFindingsPerQuadrant: 3 }
  });
  assert.equal(cap3.white.practicalBlindSpots.length, 3);
  assert.equal(cap3.white.practicalBlindSpots.filter((b) => b.blindSpotKind === "tactical").length, 2);
  assert.equal(cap3.white.practicalBlindSpots.filter((b) => b.blindSpotKind === "positional").length, 1);
});

test("Phase 2 Pillar 3: Keep as Weapon unfolds downstream leaks, Dismiss preserves folding without creating a Blind Spot, and Restore reverses cleanly", () => {
  const games: RepertoireGameInput[] = [
    ...makeGames("tri-base", "w", ["d4", "d5", "Nc3", "Nf6", "Bf4", "e6"], { win: 12, loss: 4 }, 20),
    // Root leak 5.g4 with downstream symptom 7.e3 (interleaved recent timestamps so neither is retired)
    ...makeGames("tri-leak", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4", "h6", "e3"], { win: 1, loss: 7 }, 14),
    // Sibling active leak at the EXACT same FEN: 5.Nh3?!
    ...makeGames("tri-sib", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "Nh3", "Bg6"], { win: 0, loss: 4 }, 12)
  ];
  const rootFen = fenAfterSans(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]).fenKey;
  const nodeEvals: RepertoireNodeEvalInput[] = [
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -90 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "Nh3"], [{ move: "f5g6", whiteCp: -85 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4", "h6"], [{ move: "d1d2", whiteCp: -95 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6", "h4", "h6", "e3"], [{ move: "f8d6", whiteCp: -170 }])
  ];

  // 1) Keep 5.g4 as Weapon -> moves ONLY g4 to workingTraps(keptAsWeapon=true), keeps sibling 5.Nh3 active,
  //    AND exposes downstream 7.e3 (no longer folded under kept gambit!), AND does not re-flag rootFen as Blind Spot!
  const keptRes = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS },
    triageDecisions: [
      { color: "w", fenKey: rootFen, moveUci: "g2g4", status: "keep_weapon", updatedAt: "2026-12-01T10:00:00.000Z" }
    ]
  });
  const keptTrap = keptRes.white.workingTraps.find((t) => t.fenKey === rootFen && t.playedUci === "g2g4");
  assert.ok(keptTrap?.keptAsWeapon, "kept move must appear in workingTraps with keptAsWeapon=true");
  assert.ok(
    !keptRes.white.activeLeaks.some((l) => l.fenKey === rootFen && l.playedUci === "g2g4"),
    "kept move must leave activeLeaks"
  );
  assert.ok(
    keptRes.white.activeLeaks.some((l) => l.fenKey === rootFen && l.playedUci === "g1h3"),
    "sibling move at same FEN must remain an active leak"
  );
  assert.ok(
    keptRes.white.activeLeaks.some((l) => l.playedSan === "e3"),
    "downstream mistake inside a kept weapon must NOT be hidden by root folding"
  );
  assert.ok(
    !keptRes.white.practicalBlindSpots.some((b) => b.fenKey === rootFen),
    "keeping a move as weapon must not turn the same node into a Blind Spot"
  );

  // 2) Dismiss root 5.g4 -> removes g4 from activeLeaks into dismissedFindings WITHOUT unfolding downstream 7.e3!
  const dismissedRes = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS },
    triageDecisions: [
      { color: "w", fenKey: rootFen, moveUci: "g2g4", status: "dismissed", updatedAt: "2026-12-01T11:00:00.000Z" }
    ]
  });
  assert.ok(!dismissedRes.white.activeLeaks.some((l) => l.playedUci === "g2g4"));
  assert.ok(
    !dismissedRes.white.activeLeaks.some((l) => l.playedSan === "e3"),
    "dismissing a root leak must NOT unfold its folded downstream symptom child"
  );
  const dismissedG4 = dismissedRes.white.dismissedFindings.find((d) => d.fenKey === rootFen && d.playedUci === "g2g4");
  assert.ok(dismissedG4);
  assert.equal(dismissedG4.dismissedFromQuadrant, "active_leak");
  assert.ok(!dismissedRes.white.practicalBlindSpots.some((b) => b.fenKey === rootFen));

  // 3) Status "active" restores 5.g4 back to activeLeaks
  const restoredRes = analyzeOpeningRepertoire({
    games,
    nodeEvals,
    options: { referenceTimestampMs: BASE_NOW_MS },
    triageDecisions: [
      { color: "w", fenKey: rootFen, moveUci: "g2g4", status: "active", updatedAt: "2026-12-01T12:00:00.000Z" }
    ]
  });
  assert.ok(restoredRes.white.activeLeaks.some((l) => l.fenKey === rootFen && l.playedUci === "g2g4"));
  assert.equal(restoredRes.white.dismissedFindings.length, 0);

  // 4) Dismissing a broad ancestor Blind Spot (`shared / maxLen < 0.60`, suppressed only by the >=75% broad-ancestor rule)
  //    must allow its distinct deeper child Blind Spot to surface!
  const bsGames: RepertoireGameInput[] = [
    ...makeGames("bs-d-base", "w", ["c4", "e5", "Nc3", "Nf6"], { win: 28, loss: 4 }, 20),
    ...makeGames("bs-d-child", "w", ["d4", "e5", "dxe5", "d6", "exd6", "Bxd6", "Nc3", "Nf6"], { loss: 6 }, 10),
    ...makeGames("bs-d-other", "w", ["d4", "e5", "dxe5", "Nc6", "Nf3", "Qe7", "Bf4", "Qb4+"], { win: 1, loss: 9 }, 10)
  ];
  const ancFen = fenAfterSans(["d4", "e5"]).fenKey;
  const childFen = fenAfterSans(["d4", "e5", "dxe5", "d6"]).fenKey;
  const bsEvals: RepertoireNodeEvalInput[] = [
    makeEval(["d4", "e5"], [{ move: "d4e5", whiteCp: 160 }]),
    makeEval(["d4", "e5", "dxe5", "d6"], [{ move: "g1f3", whiteCp: 220 }])
  ];
  const bsDismissed = analyzeOpeningRepertoire({
    games: bsGames,
    nodeEvals: bsEvals,
    options: { referenceTimestampMs: BASE_NOW_MS },
    triageDecisions: [
      { color: "w", fenKey: ancFen, moveUci: "", status: "dismissed", updatedAt: "2026-12-01T10:00:00.000Z" }
    ]
  });
  assert.ok(
    bsDismissed.white.practicalBlindSpots.some((b) => b.fenKey === childFen),
    "dismissing a broad ancestor blind spot must allow its distinct deeper child blind spot to surface"
  );
});

test("Phase 2 Pillar 4: isHabitResolved rejects blunder-to-blunder swaps, computeSubtreeFindingSummary includes resolvedHabits/dismissed, and Drift uses real window scores with draws", () => {
  // 1) Blunder A (5.g4) replaced by evaluated Blunder B (5.Nh3) -> MUST NOT celebrate 5.g4 as resolved_habit!
  const swapGames: RepertoireGameInput[] = [
    ...makeGames("old-blunder-a", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 10 }, 240),
    ...makeGames("new-blunder-b", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "Nh3", "Bg6"], { win: 2, loss: 10 }, 15)
  ];
  const swapEvals: RepertoireNodeEvalInput[] = [
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -90 }]),
    makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "Nh3"], [{ move: "f5g6", whiteCp: -95 }])
  ];
  const swapRes = analyzeOpeningRepertoire({
    games: swapGames,
    nodeEvals: swapEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    !swapRes.white.resolvedHabits.some((h) => h.playedSan === "g4"),
    "trading blunder g4 for evaluated blunder Nh3 must NOT be celebrated as resolved_habit"
  );
  assert.ok(
    swapRes.white.activeLeaks.some((l) => l.playedSan === "Nh3"),
    "new blunder Nh3 must surface as active_leak"
  );

  // 2) Dominant sound replacement (5.e4, 11 times) with 1 bad outlier (5.Nh3, 1 time) STILL resolves 5.g4!
  const soundWithOutlierGames: RepertoireGameInput[] = [
    ...makeGames("old-g4", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 10 }, 240),
    ...makeGames("new-e4", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "e4", "Bg6"], { win: 8, loss: 3 }, 15),
    ...makeGames("new-outlier", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "Nh3", "Bg6"], { loss: 1 }, 10)
  ];
  const resolvedRes = analyzeOpeningRepertoire({
    games: soundWithOutlierGames,
    nodeEvals: [
      ...swapEvals,
      makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "e4"], [{ move: "f5g6", whiteCp: 50 }])
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const fixedG4 = resolvedRes.white.resolvedHabits.find((h) => h.playedSan === "g4");
  assert.ok(fixedG4, "dominant sound replacement with 1 outlier must still resolve g4");
  const subtree = computeSubtreeFindingSummary(resolvedRes.trees.white, resolvedRes.white);
  assert.equal(
    subtree[fixedG4.fenKey]?.directFinding?.id,
    fixedG4.id,
    "computeSubtreeFindingSummary must expose resolvedHabits as directFinding"
  );

  // 3) Drift real-window scores with draws: both moves appear in BOTH windows with different window win rates!
  const driftGames: RepertoireGameInput[] = [
    // Older window: Nf6 played 8 times (2W, 2D, 4L = 37.5%), d5 played 2 times (2W = 100%)
    ...makeGames("dr-old-nf6", "b", ["d4", "Nf6", "c4", "g6"], { win: 2, draw: 2, loss: 4 }, 260),
    ...makeGames("dr-old-d5", "b", ["d4", "d5", "c4", "c6"], { win: 2 }, 260),
    // Recent window: Nf6 played 2 times (2W = 100%), d5 played 8 times (3W, 2D, 3L = 50.0%)
    ...makeGames("dr-rec-nf6", "b", ["d4", "Nf6", "c4", "g6"], { win: 2 }, 20),
    ...makeGames("dr-rec-d5", "b", ["d4", "d5", "c4", "c6"], { win: 3, draw: 2, loss: 3 }, 20)
  ];
  const driftTree = buildOpeningRepertoireTree(driftGames, "b", { referenceTimestampMs: BASE_NOW_MS });
  const drift = detectRepertoireDrift(driftTree);
  const d4Drift = drift.find((d) => d.canonicalLine === "1. d4");
  assert.ok(d4Drift);
  assert.equal(d4Drift.previousScorePct, 37.5, "previousScorePct must use older window (37.5%), not all-time (50%)");
  assert.equal(d4Drift.currentScorePct, 50, "currentScorePct must use recent window (50%), not all-time (60%)");
});

test("Phase 2 Panel regressions: immediate reply counts, route-invariant Maia punish, parent MultiPV replacement check, bestUci habit preservation, forced-line dismissal dedup, Watchlist dismissal blind-spot isolation, and uncapped keptAsWeapon", () => {
  // 1. Astra P2 #4a: Repeated position in same game (`3.g4 Nf6 4.Bc4 Ng8 5.Bf1 d5`) must record 0/4 immediate replies, NOT 4/8!
  const repeatGames: RepertoireGameInput[] = [
    ...makeGames("rep-base", "w", ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"], { win: 12, loss: 4 }, 20),
    ...makeGames("rep-g4", "w", ["e4", "e5", "Nf3", "Nc6", "g4", "Nf6", "Bc4", "Ng8", "Bf1", "d5"], { loss: 4 }, 10)
  ];
  const repeatEvals: RepertoireNodeEvalInput[] = [
    makeEval(["e4", "e5", "Nf3", "Nc6"], [{ move: "f1c4", whiteCp: 35 }]),
    makeEval(["e4", "e5", "Nf3", "Nc6", "g4"], [{ move: "d7d5", whiteCp: -180 }]),
    makeEval(["e4", "e5", "Nf3", "Nc6", "g4", "Nf6"], [{ move: "f1c4", whiteCp: 40 }])
  ];
  const repeatRes = analyzeOpeningRepertoire({
    games: repeatGames,
    nodeEvals: repeatEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const repG4 = repeatRes.white.activeLeaks.find((l) => l.playedSan === "g4");
  assert.ok(repG4, "expected g4 active leak");
  assert.equal(repG4.observedEvaluatedReplyCount, 4, "must count only the 4 immediate replies after 3.g4");
  assert.equal(repG4.observedPunishedCount, 0, "none of the 4 immediate ...Nf6 replies punished 3.g4");

  // 2. Astra P2 #4b: Revisiting a FEN in the same game (playing sound move once + weak move once) must use total edge moves as denominator so sound share is 50% (< 70%)!
  const revisitGames: RepertoireGameInput[] = [
    ...makeGames("rev-base", "w", ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"], { win: 14, loss: 4 }, 20),
    ...makeGames("rev-loop-a", "w", ["d4", "d5", "Nc3", "Nf6", "Nf3", "Ng8", "Ng1", "Nf6", "a3", "e6"], { loss: 2 }, 10),
    ...makeGames("rev-loop-h", "w", ["d4", "d5", "Nc3", "Nf6", "Nf3", "Ng8", "Ng1", "Nf6", "h3", "e6"], { loss: 2 }, 10),
    ...makeGames("rev-loop-b", "w", ["d4", "d5", "Nc3", "Nf6", "Nf3", "Ng8", "Ng1", "Nf6", "b3", "e6"], { loss: 1 }, 10)
  ];
  const revNodeKey = fenAfterSans(["d4", "d5", "Nc3", "Nf6"]).fenKey;
  const revEvals: RepertoireNodeEvalInput[] = [
    makeEval(
      ["d4", "d5", "Nc3", "Nf6"],
      [
        { move: "g1f3", whiteCp: 240 },
        { move: "a2a3", whiteCp: 10 }
      ]
    ),
    makeEval(["d4", "d5", "Nc3", "Nf6", "Nf3"], [{ move: "g8f6", whiteCp: 240 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "a3"], [{ move: "e7e6", whiteCp: 10 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "h3"], [{ move: "e7e6", whiteCp: 10 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "b3"], [{ move: "e7e6", whiteCp: 10 }])
  ];
  const revRes = analyzeOpeningRepertoire({
    games: revisitGames,
    nodeEvals: revEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const revSpot = revRes.white.practicalBlindSpots.find((b) => b.fenKey === revNodeKey);
  assert.ok(revSpot, "expected blind spot at revisited FEN");
  assert.notEqual(
    revSpot.alreadyPlaysBestMove,
    true,
    "revisiting FEN with 50% sound / 50% weak edge moves must NOT falsely clear 70% sound share"
  );

  // 3. Astra P2 #5 + R2 #1: Maia punishment estimate must be identical across two transposition routes
  //    into the exact same FEN even when parent evaluations (and incoming `winLoss`) differ!
  const routeGames: RepertoireGameInput[] = [
    ...makeGames("rt-base", "w", ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"], { win: 16, loss: 4 }, 20),
    ...makeGames("rt-a", "w", ["d4", "d5", "Nc3", "Nf6", "g4", "e6"], { loss: 4 }, 10),
    ...makeGames("rt-b", "w", ["d4", "d5", "g4", "Nf6", "Nc3", "Bxg4"], { loss: 4 }, 10)
  ];
  const sharedAfterFen = fenAfterSans(["d4", "d5", "Nc3", "Nf6", "g4"]).fenKey;
  assert.equal(sharedAfterFen, fenAfterSans(["d4", "d5", "g4", "Nf6", "Nc3"]).fenKey);
  const routeEvals: RepertoireNodeEvalInput[] = [
    // Unequal parent evals: +260 cp (large winLoss) vs +20 cp (smaller winLoss)
    makeEval(["d4", "d5", "Nc3", "Nf6"], [{ move: "c1f4", whiteCp: 260 }]),
    makeEval(["d4", "d5", "g4", "Nf6"], [{ move: "h2h3", whiteCp: 20 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "g4"], [{ move: "f6g4", whiteCp: -210 }]),
    // c8g4 is ~2.4 win% softer than top refute f6g4 (falls between 2.0 and 3.5 win%!)
    makeEval(["d4", "d5", "Nc3", "Nf6", "g4", "Bxg4"], [{ move: "f2f3", whiteCp: -180 }]),
    makeEval(["d4", "d5", "Nc3", "Nf6", "g4", "e6"], [{ move: "g4g5", whiteCp: 40 }])
  ];
  const routeMaia = [
    {
      fenKey: sharedAfterFen,
      ratingBand: 1400,
      moveProbabilities: { f6g4: 0.01, c8g4: 0.55, e7e6: 0.44 }
    }
  ];
  const routeRes = analyzeOpeningRepertoire({
    games: routeGames,
    nodeEvals: routeEvals,
    nodeMaiaPolicies: routeMaia,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const leakRouteA = routeRes.white.activeLeaks.find((l) => l.playedSan === "g4");
  const leakRouteB = routeRes.white.activeLeaks.find((l) => l.playedSan === "Nc3");
  assert.ok(leakRouteA && leakRouteB, "expected both transposition leaks");
  assert.equal(
    leakRouteA.maiaPunishProb,
    0.56,
    "Route A must still discover c8g4 punishment from child eval even with 0 overlap on Route A"
  );
  assert.equal(
    leakRouteA.maiaPunishProb,
    leakRouteB.maiaPunishProb,
    "Maia punishment estimate must be identical across transposition routes even with unequal parent evals"
  );

  // 3b. Astra R2 #2: Games ending on the diagnosed move (`1.Nf3 Nf6 2.Nc3 Ng8 3.Nb1`) must have 0 observed replies, NEVER 4/4 from move 1!
  const endOnMoveGames: RepertoireGameInput[] = [
    ...makeGames("eom-base", "w", ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"], { win: 14, loss: 4 }, 20),
    ...makeGames("eom-nb1", "w", ["Nf3", "Nf6", "Nc3", "Ng8", "Nb1"], { loss: 4 }, 10)
  ];
  const endOnMoveEvals: RepertoireNodeEvalInput[] = [
    makeEval(["Nf3", "Nf6", "Nc3", "Ng8"], [{ move: "e2e4", whiteCp: 120 }]),
    makeEval(["Nf3", "Nf6", "Nc3", "Ng8", "Nb1"], [{ move: "g8f6", whiteCp: -90 }])
  ];
  const endOnMoveRes = analyzeOpeningRepertoire({
    games: endOnMoveGames,
    nodeEvals: endOnMoveEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const nb1Leak = endOnMoveRes.white.activeLeaks.find((l) => l.playedSan === "Nb1");
  assert.ok(nb1Leak, "expected Nb1 active leak");
  assert.equal(
    nb1Leak.observedEvaluatedReplyCount,
    undefined,
    "a game ending on the diagnosed move must NOT fabricate observed replies from an earlier visit"
  );

  // 4. Astra P2 #6 + Fable #3:
  // (a) Replacement blunder scored ONLY in parent MultiPV (no child eval) must NOT celebrate old blunder as Fixed Habit!
  const parentOnlyReplRes = analyzeOpeningRepertoire({
    games: [
      ...makeGames("pm-old", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 10 }, 240),
      ...makeGames("pm-new", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "Nh3", "Bg6"], { win: 2, loss: 10 }, 15)
    ],
    nodeEvals: [
      makeEval(
        ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"],
        [
          { move: "e2e4", whiteCp: 55 },
          { move: "g1h3", whiteCp: -95 }
        ]
      ),
      makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -90 }])
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    !parentOnlyReplRes.white.resolvedHabits.some((h) => h.playedSan === "g4"),
    "replacement blunder scored in parent MultiPV (without child eval) must NOT mark g4 resolved"
  );

  // (b) Cured habit replaced by engine's #1 bestUci must remain Fixed Habit even if child eval has minor depth jitter!
  const bestMoveJitterRes = analyzeOpeningRepertoire({
    games: [
      ...makeGames("bm-old", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4", "Bg6"], { win: 2, loss: 10 }, 240),
      ...makeGames("bm-new", "w", ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "e4", "Bg6"], { win: 8, loss: 4 }, 15)
    ],
    nodeEvals: [
      makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"], [{ move: "e2e4", whiteCp: 55 }]),
      makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"], [{ move: "f5g6", whiteCp: -90 }]),
      makeEval(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "e4"], [{ move: "f5g6", whiteCp: -15 }])
    ],
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(
    bestMoveJitterRes.white.resolvedHabits.some((h) => h.playedSan === "g4"),
    "switching to engine's #1 bestUci must keep g4 as resolved_habit despite child eval jitter"
  );

  // 5. Fable #1: Dismissing a Blind Spot in a forced corridor (Alien Gambit 0/4) must suppress the forced next node!
  const forcedGames: RepertoireGameInput[] = [
    ...makeGames("fc-base", "b", ["e4", "c6", "d4", "d5", "e5", "Bf5"], { win: 12, loss: 4 }, 20),
    ...makeGames("fc-alien", "b", ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7", "Kxf7", "Bc4+", "Ke8"], { loss: 4 }, 10)
  ];
  const nxf7Key = fenAfterSans(["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7"]).fenKey;
  const bc4Key = fenAfterSans(["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7", "Kxf7", "Bc4+"]).fenKey;
  const forcedEvals: RepertoireNodeEvalInput[] = [
    makeEval(["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7"], [{ move: "e8f7", whiteCp: -260 }]),
    makeEval(["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5", "h6", "Nxf7", "Kxf7", "Bc4+"], [{ move: "e7e6", whiteCp: -250 }])
  ];
  const beforeForcedDismiss = analyzeOpeningRepertoire({
    games: forcedGames,
    nodeEvals: forcedEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  const activeAlienSpot = beforeForcedDismiss.black.practicalBlindSpots.find(
    (b) => b.fenKey === nxf7Key || b.fenKey === bc4Key
  );
  assert.ok(activeAlienSpot, "expected active Alien Gambit blind spot");
  const afterForcedDismiss = analyzeOpeningRepertoire({
    games: forcedGames,
    nodeEvals: forcedEvals,
    options: { referenceTimestampMs: BASE_NOW_MS },
    triageDecisions: [
      {
        color: "b",
        fenKey: activeAlienSpot.fenKey,
        moveUci: "",
        status: "dismissed",
        updatedAt: "2026-12-01T10:00:00.000Z"
      }
    ]
  });
  assert.equal(
    afterForcedDismiss.black.practicalBlindSpots.some(
      (b) => b.fenKey === nxf7Key || b.fenKey === bc4Key
    ),
    false,
    "dismissing a forced-corridor blind spot must NOT surface its same-games continuation node"
  );

  // 6. Fable #2: Dismissing a natural Watchlist trap must NOT hide a Blind Spot at the same FEN!
  const trapNodeKey = fenAfterSans(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6"]).fenKey;
  const trapBsGames: RepertoireGameInput[] = [
    ...makeGames("tb-base", "w", ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"], { win: 18, loss: 2 }, 20),
    ...makeGames("tb-trap", "w", ["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "dxe5"], { win: 8, loss: 2 }, 10),
    ...makeGames("tb-other", "w", ["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "Qd2", "O-O"], { loss: 12 }, 15)
  ];
  const trapBsEvals: RepertoireNodeEvalInput[] = [
    makeEval(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6"], [{ move: "d1d2", whiteCp: 70 }]),
    makeEval(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5"], [{ move: "f6h5", whiteCp: -180 }]),
    makeEval(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "dxe5"], [{ move: "d4e5", whiteCp: 80 }])
  ];
  const beforeTrapDismiss = analyzeOpeningRepertoire({
    games: trapBsGames,
    nodeEvals: trapBsEvals,
    options: { referenceTimestampMs: BASE_NOW_MS }
  });
  assert.ok(beforeTrapDismiss.white.workingTraps.some((t) => t.fenKey === trapNodeKey && t.playedSan === "e5"));
  assert.ok(beforeTrapDismiss.white.practicalBlindSpots.some((b) => b.fenKey === trapNodeKey));
  const afterTrapDismiss = analyzeOpeningRepertoire({
    games: trapBsGames,
    nodeEvals: trapBsEvals,
    options: { referenceTimestampMs: BASE_NOW_MS },
    triageDecisions: [
      {
        color: "w",
        fenKey: trapNodeKey,
        moveUci: "e4e5",
        status: "dismissed",
        updatedAt: "2026-12-01T10:00:00.000Z"
      }
    ]
  });
  assert.ok(
    afterTrapDismiss.white.practicalBlindSpots.some((b) => b.fenKey === trapNodeKey),
    "dismissing a natural Watchlist trap must NOT silently remove a Blind Spot at the same FEN"
  );

  // 7. Astra P2 #7: Explicitly kept weapons (`keptAsWeapon`) must never be evicted by `maxFindingsPerQuadrant`!
  const capRes = analyzeOpeningRepertoire({
    games: [
      ...trapBsGames,
      ...makeGames("cap-leak", "w", ["e4", "e5", "Nf3", "Nc6", "Nxe5", "Nxe5"], { loss: 4 }, 10)
    ],
    nodeEvals: [
      ...trapBsEvals,
      makeEval(["e4", "e5", "Nf3", "Nc6"], [{ move: "f1c4", whiteCp: 35 }]),
      makeEval(["e4", "e5", "Nf3", "Nc6", "Nxe5"], [{ move: "c6e5", whiteCp: -260 }])
    ],
    options: { referenceTimestampMs: BASE_NOW_MS, maxFindingsPerQuadrant: 1 },
    triageDecisions: [
      {
        color: "w",
        fenKey: fenAfterSans(["e4", "e5", "Nf3", "Nc6"]).fenKey,
        moveUci: "f3e5",
        status: "keep_weapon",
        updatedAt: "2026-12-01T10:00:00.000Z"
      }
    ]
  });
  assert.ok(
    capRes.white.workingTraps.some((t) => t.playedUci === "f3e5" && t.keptAsWeapon),
    "keptAsWeapon must never be evicted by a full Watchlist cap (maxFindingsPerQuadrant=1)"
  );
});

test("opening names follow the position, independent of player, headers and future moves", () => {
  for (const userColor of ["w", "b"] as const) {
    for (const [sans, expected] of [
      ["e4 e5", "Open Game"],
      ["e4 e5 Nc3", "Vienna Game"],
      ["e4 e5 Bc4", "Bishop's Opening"],
      ["e4 e5 Nf3 Nc6 Bb5", "Ruy Lopez"],
      ["e4 c5", "Sicilian Defense"],
      ["Nf3 Nc6 e4 e5 Bb5", "Ruy Lopez"],
      ["e4 Nc6 Nf3 e5 Bb5", "Ruy Lopez"]
    ] as const) {
      const game = repertoireGameFromSans({ id: "test", userColor, outcome: "win", playedAtMs: 1,
        sans: sans.split(" "), openingName: "Later Variation" });
      const tree = buildOpeningRepertoireTree([game], userColor);
      const key = normalizeRepertoireFenKey(game.moves.at(-1)!.fenAfter);
      assert.equal(tree.nodes[key]?.topOpeningName?.split(":")[0], expected, sans);
    }
  }
});
