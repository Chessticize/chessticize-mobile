import React, { useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Meta, StoryObj } from "@storybook/react-native-web-vite";
import { Chess } from "chess.js";
import {
  createRepertoireCpScore,
  normalizeRepertoireFenKey,
  type GameReviewEngine,
  type ImportedGameDraft
} from "../../../packages/core/src/index.ts";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import { GamesHubScreen } from "../../mobile/src/components/games/GamesHubScreen.tsx";
import {
  OpeningNodeScreen,
  type OpeningNodeBoardComponent,
  type OpeningNodeAnalysisState
} from "../../mobile/src/components/openings/index.tsx";
import {
  MaiaPlayScreen,
  type MaiaOpeningSeed
} from "../../mobile/src/components/maiaPlay/index.tsx";
import { usePracticeViewport } from "../../mobile/src/components/PracticeViewport.tsx";
import { useTheme } from "../../mobile/src/theme/index.ts";
import BoardPlaceholder from "./BoardPlaceholder.tsx";

const STORY_NOW_ISO = "2026-11-28T12:00:00.000Z";
const STORY_NOW_MS = Date.parse(STORY_NOW_ISO);
const DAY_MS = 24 * 60 * 60 * 1000;

function fenKeyAfter(sans: readonly string[]): string {
  const chess = new Chess();
  for (const san of sans) chess.move(san);
  return normalizeRepertoireFenKey(chess.fen());
}

function makeGamesBatch(
  prefix: string,
  userColor: "w" | "b",
  movesStr: string,
  counts: { win?: number; draw?: number; loss?: number },
  opening: string,
  ageDays = 14
): ImportedGameDraft[] {
  const out: ImportedGameDraft[] = [];
  let idx = 0;
  const spec: Array<["w" | "b" | "none", number]> = [
    [userColor, counts.win ?? 0],
    ["none", counts.draw ?? 0],
    [userColor === "w" ? "b" : "w", counts.loss ?? 0]
  ];
  for (const [winner, count] of spec) {
    for (let i = 0; i < count; i++) {
      idx += 1;
      const result = winner === "w" ? "1-0" : winner === "b" ? "0-1" : "1/2-1/2";
      out.push({
        id: `${prefix}-${idx}`,
        platform: "lichess",
        username: "StoryPlayer",
        userColor,
        playedAt: new Date(STORY_NOW_MS - ageDays * DAY_MS).toISOString(),
        timeControl: "300+0",
        timeClass: "blitz",
        rated: true,
        white: { username: userColor === "w" ? "StoryPlayer" : "Rival", rating: 1460, isAi: false },
        black: { username: userColor === "b" ? "StoryPlayer" : "Rival", rating: 1450, isAi: false },
        winner,
        termination: "resign",
        opening,
        pgn: `[Event "Rated Blitz"]\n[Opening "${opening}"]\n[Result "${result}"]\n\n${movesStr} ${result}\n`
      });
    }
  }
  return out;
}

function createPopulatedOpeningsService(includePhase2Evals: boolean): PracticeService {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  const games: ImportedGameDraft[] = [
    // White Core Strength + Winning Negative-Transfer Sibling (has ...Nf6)
    ...makeGamesBatch(
      "w-jobava-nf6",
      "w",
      "1. d4 d5 2. Nc3 Nf6 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6 6. h4",
      { win: 9, loss: 2 },
      "Jobava London",
      15
    ),
    // White Active Leak: premature 5.g4 without ...Nf6 (negative transfer!)
    ...makeGamesBatch(
      "w-jobava-c6-g4",
      "w",
      "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6 6. h4 h6 7. e3",
      { win: 3, loss: 8 },
      "Jobava London vs c6",
      10
    ),
    // White Working Trap: 5.e5?! wins 80% at user's rating (opponents rarely play 5...Nh5)
    ...makeGamesBatch(
      "w-pirc-e5-fall",
      "w",
      "1. d4 Nf6 2. Nc3 g6 3. Bf4 Bg7 4. e4 d6 5. e5 dxe5 6. dxe5 Qxd1+",
      { win: 10, loss: 2 },
      "Pirc Defense",
      12
    ),
    ...makeGamesBatch(
      "w-pirc-e5-nh5",
      "w",
      "1. d4 Nf6 2. Nc3 g6 3. Bf4 Bg7 4. e4 d6 5. e5 Nh5 6. Bd2",
      { win: 1, loss: 1 },
      "Pirc Defense",
      12
    ),
    // White Tactical Blind Spot (B): Englund 2...d6 (+3.10 unique best move vs +0.20, 12% score!)
    ...makeGamesBatch(
      "w-englund-d6-a",
      "w",
      "1. d4 e5 2. dxe5 d6 3. exd6 Bxd6 4. Nc3 Nc6",
      { loss: 4 },
      "Englund Gambit",
      8
    ),
    ...makeGamesBatch(
      "w-englund-d6-b",
      "w",
      "1. d4 e5 2. dxe5 d6 3. Nf3 Nc6 4. Bf4 Bg4",
      { draw: 1, loss: 3 },
      "Englund Gambit",
      8
    ),
    // White Positional Blind Spot (A): Dutch 1. d4 f5 2. g3 Nf6 (equal multi-option moves, low practical score)
    ...makeGamesBatch(
      "w-dutch-bg2",
      "w",
      "1. d4 f5 2. g3 Nf6 3. Bg2 e6 4. Nf3 Be7",
      { win: 1, loss: 3 },
      "Dutch Defense",
      9
    ),
    ...makeGamesBatch(
      "w-dutch-nf3",
      "w",
      "1. d4 f5 2. g3 Nf6 3. Nf3 e6 4. Bg2 d5",
      { loss: 4 },
      "Dutch Defense",
      9
    ),
    // Black Caro-Kann Strength + Alien Gambit Blind Spot
    ...makeGamesBatch(
      "b-ck-adv",
      "b",
      "1. e4 c6 2. d4 d5 3. e5 c5 4. c3 Nc6 5. Nf3 Bg4",
      { win: 10, loss: 4 },
      "Caro-Kann Advance",
      10
    ),
    ...makeGamesBatch(
      "b-alien-1",
      "b",
      "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Ng5 h6 6. Nxf7",
      { loss: 3 },
      "Caro-Kann Alien Gambit",
      6
    ),
    ...makeGamesBatch(
      "b-alien-2",
      "b",
      "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Ng5 e6 6. Nxf7",
      { loss: 3 },
      "Caro-Kann Alien Gambit",
      6
    ),
    ...makeGamesBatch(
      "b-alien-3",
      "b",
      "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Ng5 c5 6. c3",
      { win: 2 },
      "Caro-Kann Alien Gambit",
      6
    )
  ];

  service.upsertImportedGames(games, STORY_NOW_ISO);

  // Seed 2 White opening-phase puzzles so the Opening Puzzles card renders in Storybook
  if (games[0]) {
    service.replaceGameUserPuzzles(
      games[0].id,
      [
        {
          idSeed: "story_open_arrow_1",
          ply: 9,
          moveNumber: 5,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: "rn1qkbnr/ppp2ppp/4p3/3p1b2/3P1B2/2N2P2/PPP1P1PP/R2QKBNR w KQkq - 1 5",
          solutionMoves: ["e2e4", "f5g6"],
          prevCp: 65,
          cp: -220,
          winChanceSwing: 28,
          themes: ["opening"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 84
        }
      ],
      { opponentName: "club_rival_1", timeClass: "rapid" }
    );
  }
  if (games[1]) {
    service.replaceGameUserPuzzles(
      games[1].id,
      [
        {
          idSeed: "story_open_line_1",
          ply: 7,
          moveNumber: 4,
          puzzleKind: "line",
          momentKind: "opponent_blunder_missed",
          userColor: "w",
          puzzleColor: "w",
          initialFen: "rnbqkb1r/ppp2ppp/4pn2/3p1b2/3P1B2/2N5/PPP1PPPP/R2QKBNR w KQkq - 2 4",
          solutionMoves: ["c3b5", "b8a6", "e2e3"],
          prevCp: 40,
          cp: 280,
          winChanceSwing: 24,
          themes: ["opening", "fork"],
          lengthTag: "short",
          phaseTag: "opening",
          caliberScore: 82
        }
      ],
      { opponentName: "club_rival_2", timeClass: "rapid" }
    );
  }

  if (includePhase2Evals) {
    // Verified winning sibling: 5.g4 is objectively sound when Black has ...Nf6
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"]),
      depth: 14,
      lines: [{ move: "g2g4", score: createRepertoireCpScore(45, "w"), pv: ["g2g4", "f5g6"] }],
      updatedAt: STORY_NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4"]),
      depth: 14,
      lines: [{ move: "f5g6", score: createRepertoireCpScore(40, "b"), pv: ["f5g6", "h4"] }],
      updatedAt: STORY_NOW_ISO
    });
    // Active leak: 5.g4?! vs ...c6 (decisive >=200cp blunder so Opening Puzzles bar admits it)
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]),
      depth: 14,
      lines: [{ move: "e2e4", score: createRepertoireCpScore(65, "w"), pv: ["e2e4", "f5g6"] }],
      updatedAt: STORY_NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"]),
      depth: 14,
      lines: [{ move: "f5g6", score: createRepertoireCpScore(-220, "b"), pv: ["f5g6", "h4", "h5"] }],
      updatedAt: STORY_NOW_ISO
    });

    // Working trap: 5.e5?! vs Pirc
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6"]),
      depth: 14,
      lines: [{ move: "d1d2", score: createRepertoireCpScore(70, "w"), pv: ["d1d2", "c7c6"] }],
      updatedAt: STORY_NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5"]),
      depth: 14,
      lines: [{ move: "f6h5", score: createRepertoireCpScore(-67, "b"), pv: ["f6h5", "f4d2"] }],
      updatedAt: STORY_NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "dxe5"]),
      depth: 14,
      lines: [{ move: "d4e5", score: createRepertoireCpScore(80, "w") }],
      updatedAt: STORY_NOW_ISO
    });

    // Englund 2...d6 blind spot (MultiPV-2 verified unique tactical refutation -> Tactical Blind Spot)
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6"]),
      depth: 14,
      lines: [
        { move: "g1f3", score: createRepertoireCpScore(310, "w"), pv: ["g1f3", "b8c6"] },
        { move: "e5d6", score: createRepertoireCpScore(20, "w"), pv: ["e5d6", "f8d6"] }
      ],
      updatedAt: STORY_NOW_ISO
    });
    // Dutch 1. d4 f5 2. g3 Nf6 blind spot (multi-option equal eval -> Positional Blind Spot)
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "f5", "g3", "Nf6"]),
      depth: 14,
      lines: [
        { move: "f1g2", score: createRepertoireCpScore(42, "w"), pv: ["f1g2", "e7e6", "g1f3"] },
        { move: "g1f3", score: createRepertoireCpScore(34, "w"), pv: ["g1f3", "e7e6", "f1g2"] }
      ],
      updatedAt: STORY_NOW_ISO
    });
    // Alien Gambit 5.Ng5 blind spot (Black)
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Nf6", "Ng5"]),
      depth: 14,
      lines: [{ move: "c6c5", score: createRepertoireCpScore(-25, "b"), pv: ["c6c5", "c2c3"] }],
      updatedAt: STORY_NOW_ISO
    });
  }

  return service;
}

const LabBoardAdapter: OpeningNodeBoardComponent = ({ boardSize, fen, flipped, onMove }) => (
  <BoardPlaceholder
    boardSize={boardSize}
    fen={fen}
    flipped={Boolean(flipped)}
    onMove={onMove as never}
  />
);

const STORY_STUDY_ENGINE: GameReviewEngine = {
  async analyze({ fen }) {
    const turn = fen.split(" ")[1] === "b" ? "b" : "w";
    if (turn === "b") {
      return [
        {
          multipv: 1,
          move: "g8f6",
          depth: 15,
          score: createRepertoireCpScore(22, "b"),
          pv: ["g8f6", "b1c3", "d7d5", "c1f4"]
        },
        {
          multipv: 2,
          move: "d7d5",
          depth: 15,
          score: createRepertoireCpScore(28, "b"),
          pv: ["d7d5", "b1c3", "g8f6", "c1f4"]
        },
        {
          multipv: 3,
          move: "c7c6",
          depth: 15,
          score: createRepertoireCpScore(35, "b"),
          pv: ["c7c6", "b1c3", "d7d5", "c1f4"]
        }
      ];
    }
    return [
      {
        multipv: 1,
        move: "e2e4",
        depth: 15,
        score: createRepertoireCpScore(58, "w"),
        pv: ["e2e4", "f5g6", "e4d5", "e6d5"]
      },
      {
        multipv: 2,
        move: "h2h4",
        depth: 15,
        score: createRepertoireCpScore(32, "w"),
        pv: ["h2h4", "h7h5", "e2e4"]
      },
      {
        multipv: 3,
        move: "g2g4",
        depth: 15,
        score: createRepertoireCpScore(-48, "w"),
        pv: ["g2g4", "f5g6", "h2h4", "h7h5"]
      }
    ];
  }
};

function OpeningsHubStoryShell({
  includePhase2Evals = true,
  lowSample = false,
  analysisStateOverride
}: {
  includePhase2Evals?: boolean;
  lowSample?: boolean;
  analysisStateOverride?: OpeningNodeAnalysisState;
}): React.JSX.Element {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const viewport = usePracticeViewport();
  const service = useMemo(() => {
    if (lowSample) {
      const s = new PracticeService(new MemoryStore());
      s.upsertImportedGames(
        makeGamesBatch("low", "w", "1. d4 d5 2. Nc3 Nf6 3. Bf4", { win: 1, loss: 1 }, "Jobava"),
        STORY_NOW_ISO
      );
      return s;
    }
    return createPopulatedOpeningsService(includePhase2Evals);
  }, [includePhase2Evals, lowSample]);
  const [triageRevision, setTriageRevision] = useState(0);
  const openingSnapshot = useMemo(() => {
    void triageRevision;
    return service.getOpeningRepertoireSnapshot();
  }, [service, triageRevision]);
  const openingTriageDecisions = useMemo(() => {
    void triageRevision;
    return service.listOpeningTriageDecisions();
  }, [service, triageRevision]);

  return (
    <ScrollView
      contentContainerStyle={{
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
        paddingTop: Math.max(insets.top, 16),
        paddingBottom: Math.max(insets.bottom, 40)
      }}
      style={{ flex: 1, height: viewport.height, backgroundColor: theme.colors.surfaceRaised }}
    >
      <GamesHubScreen
        hubView="openings"
        nowMs={STORY_NOW_MS}
        openingAnalysisStateOverride={analysisStateOverride}
        openingSnapshot={openingSnapshot}
        openingTriageDecisions={openingTriageDecisions}
        service={service}
        onOpenGameReview={() => undefined}
        onOpenOpeningNode={() => undefined}
        onPracticeMyGamePuzzles={() => undefined}
        onRestoreOpeningTriage={(params) => {
          service.setOpeningTriageDecision({ ...params, status: "active" }, STORY_NOW_ISO);
          setTriageRevision((n) => n + 1);
        }}
      />
    </ScrollView>
  );
}

function OpeningNodeInspectorStoryShell({
  mode
}: {
  mode: "leak" | "trap" | "tactical_blind_spot" | "browser";
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const viewport = usePracticeViewport();
  const service = useMemo(() => createPopulatedOpeningsService(true), []);
  const [triageRevision, setTriageRevision] = useState(0);
  const snapshot = useMemo(() => {
    void triageRevision;
    return service.getOpeningRepertoireSnapshot();
  }, [service, triageRevision]);
  const initialSnapshot = useMemo(() => service.getOpeningRepertoireSnapshot(), [service]);
  const evalByFen = useMemo(
    () => new Map(service.listOpeningNodeEvals().map((rec) => [rec.fenKey, rec])),
    [service]
  );
  const finding =
    mode === "leak"
      ? initialSnapshot.analysis.white.activeLeaks[0]
      : mode === "trap"
        ? initialSnapshot.analysis.white.workingTraps[0]
        : mode === "tactical_blind_spot"
          ? initialSnapshot.analysis.white.practicalBlindSpots.find((b) => b.blindSpotKind === "tactical")
          : undefined;
  const startKey =
    mode === "browser"
      ? fenKeyAfter(["d4"])
      : (finding?.fenKey ?? snapshot.trees.white.startFenKey);

  return (
    <View
      style={{
        flex: 1,
        height: viewport.height,
        backgroundColor: theme.colors.surface,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right
      }}
    >
      <OpeningNodeScreen
        analysis={snapshot.analysis.white}
        BoardComponent={LabBoardAdapter}
        color="w"
        engine={STORY_STUDY_ENGINE}
        evalByFen={evalByFen}
        finding={finding}
        initialEngineEnabled={mode === "browser"}
        initialFenKey={startKey}
        resolveNodePuzzle={target => service.findGamePuzzleForOpeningNode({
          color: target.color, fenKey: target.fenKey,
          ...(target.playedUci ? { playedUci: target.playedUci } : {})
        })}
        resolveSourceGame={(gameId) => {
          const g = service.getImportedGame(gameId);
          if (!g) return undefined;
          const opp = g.userColor === "w" ? g.black.username : g.white.username;
          const res = g.winner === "none" ? "Draw" : g.winner === g.userColor ? "Win" : "Loss";
          return { label: `${opp} · ${g.playedAt.slice(0, 10)}`, result: res };
        }}
        tree={snapshot.trees.white}
        onBack={() => undefined}
        onLaunchArrowDuel={() => undefined}
        onLaunchLineDrill={() => undefined}
        onOpenGameReview={() => undefined}
        onSparWithMaia={() => undefined}
        onToggleReview={() => undefined}
        onTriageFinding={(params) => {
          service.setOpeningTriageDecision(params);
          setTriageRevision((n) => n + 1);
        }}
      />
    </View>
  );
}

function SeededMaiaSparStoryShell(): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const viewport = usePracticeViewport();
  const service = useMemo(() => createPopulatedOpeningsService(true), []);
  const seed: MaiaOpeningSeed = useMemo(
    () => ({
      initialFen: "rnbqkb1r/pp2pppp/2p2n2/6N1/3P4/8/PPP2PPP/R1BQKBNR b KQkq - 2 5",
      userColor: "b",
      openingLabel: "Caro-Kann Alien Gambit"
    }),
    []
  );
  return (
    <View
      style={{
        flex: 1,
        height: viewport.height,
        backgroundColor: theme.colors.surfaceRaised,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right
      }}
    >
      <MaiaPlayScreen
        BoardComponent={({ boardSize, fen, flipped }) => (
          <BoardPlaceholder boardSize={boardSize} fen={fen} flipped={Boolean(flipped)} />
        )}
        policyModel={null}
        seedLaunch={seed}
        service={service}
        onBack={() => undefined}
        onOpenGameReview={() => undefined}
      />
    </View>
  );
}

const meta: Meta = {
  title: "Openings"
};

export default meta;

export const HubPhase1Progress: StoryObj = {
  tags: ["new"],
  render: () => (
    <OpeningsHubStoryShell
      analysisStateOverride={{ status: "running", completed: 12, total: 40 }}
      includePhase2Evals={false}
    />
  )
};

export const HubPopulated: StoryObj = {
  tags: ["new"],
  render: () => <OpeningsHubStoryShell includePhase2Evals={true} />
};

export const HubLowSample: StoryObj = {
  tags: ["new"],
  render: () => <OpeningsHubStoryShell lowSample={true} />
};

export const NodeInspectorLeak: StoryObj = {
  tags: ["new"],
  render: () => <OpeningNodeInspectorStoryShell mode="leak" />
};

export const NodeInspectorTrap: StoryObj = {
  tags: ["new"],
  render: () => <OpeningNodeInspectorStoryShell mode="trap" />
};

export const NodeInspectorTacticalBlindSpot: StoryObj = {
  tags: ["new"],
  render: () => <OpeningNodeInspectorStoryShell mode="tactical_blind_spot" />
};

export const NodeBrowserStudy: StoryObj = {
  tags: ["new"],
  render: () => <OpeningNodeInspectorStoryShell mode="browser" />
};

export const SeededMaiaSpar: StoryObj = {
  tags: ["new"],
  render: () => <SeededMaiaSparStoryShell />
};
