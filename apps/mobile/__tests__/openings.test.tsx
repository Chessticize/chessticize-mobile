import React from "react";
import { View } from "react-native";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { Chess } from "chess.js";
import {
  createMaiaGameState,
  createRepertoireCpScore,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  normalizeRepertoireFenKey,
  type ImportedGameDraft
} from "../../../packages/core/src/index.ts";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen.tsx";
import {
  OpeningNodeScreen,
  type OpeningNodeBoardComponent,
  type OpeningNodeSelection
} from "../src/components/openings/index.tsx";
import {
  MaiaPlayScreen,
  type MaiaPlayBoardComponent
} from "../src/components/maiaPlay/index.tsx";

const NOW_ISO = "2026-11-28T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function findByTestId(root: ReactTestInstance, testID: string): ReactTestInstance {
  return root.find((node) => node.props?.testID === testID);
}

function queryByTestId(root: ReactTestInstance, testID: string): ReactTestInstance | null {
  return root.findAll((node) => node.props?.testID === testID)[0] ?? null;
}

function fenKeyAfter(sans: readonly string[]): string {
  const c = new Chess();
  for (const s of sans) c.move(s);
  return normalizeRepertoireFenKey(c.fen());
}

function buildSeededService(): PracticeService {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const games: ImportedGameDraft[] = [];

  const pushBatch = (
    prefix: string,
    movesStr: string,
    wins: number,
    losses: number,
    opening: string
  ) => {
    for (let i = 0; i < wins + losses; i += 1) {
      const winner = i < wins ? "w" : "b";
      const result = winner === "w" ? "1-0" : "0-1";
      games.push({
        id: `${prefix}-${i}`,
        platform: "lichess",
        username: "tester",
        userColor: "w",
        playedAt: NOW_ISO,
        timeControl: "300+0",
        timeClass: "blitz",
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner,
        termination: "resign",
        opening,
        pgn: `[Event "Blitz"]\n[Opening "${opening}"]\n[Result "${result}"]\n\n${movesStr} ${result}\n`
      });
    }
  };

  pushBatch("sib", "1. d4 d5 2. Nc3 Nf6 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6", 8, 2, "Jobava London");
  pushBatch("leak", "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6 6. h4", 2, 7, "Jobava vs c6");
  pushBatch("trap", "1. d4 Nf6 2. Nc3 g6 3. Bf4 Bg7 4. e4 d6 5. e5 dxe5 6. dxe5", 8, 2, "Pirc Defense");

  service.upsertImportedGames(games, NOW_ISO);

  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]),
    depth: 14,
    lines: [{ move: "e2e4", score: createRepertoireCpScore(53, "w"), pv: ["e2e4", "f5g6"] }],
    updatedAt: NOW_ISO
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"]),
    depth: 14,
    lines: [{ move: "f5g6", score: createRepertoireCpScore(-50, "b"), pv: ["f5g6", "h4"] }],
    updatedAt: NOW_ISO
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6"]),
    depth: 14,
    lines: [{ move: "d1d2", score: createRepertoireCpScore(70, "w") }],
    updatedAt: NOW_ISO
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5"]),
    depth: 14,
    lines: [{ move: "f6h5", score: createRepertoireCpScore(-67, "b") }],
    updatedAt: NOW_ISO
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "Nf6", "Nc3", "g6", "Bf4", "Bg7", "e4", "d6", "e5", "dxe5"]),
    depth: 14,
    lines: [{ move: "d4e5", score: createRepertoireCpScore(80, "w") }],
    updatedAt: NOW_ISO
  });

  return service;
}

describe("Openings Repertoire UI (#807)", () => {
  test("GamesHubScreen switches to Openings, displays Active Leaks + collapsed Watchlist, and selects a node", async () => {
    const service = buildSeededService();
    const selections: OpeningNodeSelection[] = [];

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          nowMs={NOW_MS}
          service={service}
          onOpenGameReview={() => undefined}
          onOpenOpeningNode={(sel) => selections.push(sel)}
        />
      );
    });

    // Switch Games Hub segmented control to Openings
    const openingsTab = findByTestId(renderer.root, "games-hub-view-openings");
    await act(async () => {
      openingsTab.props.onPress();
    });

    expect(queryByTestId(renderer.root, "openings-hub-view")).not.toBeNull();
    expect(queryByTestId(renderer.root, "openings-active-leaks-section")).not.toBeNull();
    expect(queryByTestId(renderer.root, "openings-watchlist-section")).not.toBeNull();

    // Tap the active leak row
    const leakKey = fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]);
    const leakRow = findByTestId(renderer.root, `opening-finding-active_leak-${leakKey}`);
    await act(async () => {
      leakRow.props.onPress();
    });

    expect(selections).toHaveLength(1);
    expect(selections[0]?.fenKey).toBe(leakKey);
    expect(selections[0]?.finding?.playedSan).toBe("g4");
    expect(selections[0]?.finding?.bestSan).toBe("e4");

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningNodeScreen swaps negative-transfer sibling FEN and fires Arrow Duel, Review, and Maia Spar actions", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;
    const evalByFen = new Map(service.listOpeningNodeEvals().map((rec) => [rec.fenKey, rec]));

    let renderedFen = "";
    const MockBoard: OpeningNodeBoardComponent = (props) => {
      renderedFen = props.fen;
      return React.createElement(View, { testID: "mock-opening-board" });
    };

    const actions: string[] = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          BoardComponent={MockBoard}
          color="w"
          evalByFen={evalByFen}
          finding={leak}
          initialFenKey={leak.fenKey}
          tree={snapshot.trees.white}
          onBack={() => actions.push("back")}
          onLaunchArrowDuel={() => actions.push("arrow_duel")}
          onOpenGameReview={(id) => actions.push(`review_game:${id}`)}
          onSparWithMaia={(seed) => actions.push(`spar:${seed.userColor}:${seed.initialFen}`)}
          onToggleReview={() => actions.push("toggle_review")}
        />
      );
    });

    expect(renderedFen).toBe(leak.fullFen);
    expect(queryByTestId(renderer.root, "opening-sibling-toggle")).not.toBeNull();

    // Toggle to winning sibling position
    await act(async () => {
      findByTestId(renderer.root, "opening-sibling-winning").props.onPress();
    });
    expect(renderedFen).toBe(leak.negativeTransferSibling?.fullFen);

    // Toggle back and trigger all 3 reinforcement buttons
    await act(async () => {
      findByTestId(renderer.root, "opening-sibling-current").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "opening-action-arrow-duel").props.onPress();
      findByTestId(renderer.root, "opening-action-review").props.onPress();
      findByTestId(renderer.root, "opening-action-spar-maia").props.onPress();
    });

    expect(actions).toContain("arrow_duel");
    expect(actions).toContain("toggle_review");
    expect(actions.some((a) => a.startsWith(`spar:w:${leak.fullFen}`))).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("MaiaPlayScreen seedLaunch boots ephemeral casual sparring without touching active rated Maia game", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const rated = createMaiaGameState({
      id: "active-rated-1",
      preferences: { ...DEFAULT_MAIA_SETUP_PREFERENCES, rated: true, colorPreference: "w" },
      userRating: 1400
    });
    service.saveActiveMaiaGame(rated);

    const alienFen = "rnbqkb1r/pp2pppp/2p2n2/6N1/3P4/8/PPP2PPP/R1BQKBNR b KQkq - 2 5";
    let renderedFen = "";
    const MockBoard: MaiaPlayBoardComponent = (props) => {
      renderedFen = props.fen;
      return React.createElement(View, { testID: "mock-maia-spar-board" });
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={MockBoard}
          policyModel={null}
          seedLaunch={{ initialFen: alienFen, userColor: "b", openingLabel: "Alien Gambit" }}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });

    expect(renderedFen).toBe(alienFen);
    expect(service.getActiveMaiaGame()?.id).toBe("active-rated-1");

    await act(async () => {
      renderer.unmount();
    });
  });
});
