import React from "react";
import { View } from "react-native";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { Chess } from "chess.js";
import {
  analyzeOpeningRepertoire,
  buildOpeningRepertoireTree,
  createMaiaGameState,
  createRepertoireCpScore,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  normalizeRepertoireFenKey,
  repertoireGameFromSans,
  type ColorRepertoireAnalysis,
  type EngineAnalysisLine,
  type GameReviewEngine,
  type ImportedGameDraft,
  type OpeningRepertoireTree,
  type RepertoireEvalTarget,
  type RepertoireFinding
} from "../../../packages/core/src/index.ts";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import {
  buildOpeningPuzzleFromFinding,
  storedOpeningPuzzleToPuzzle
} from "../../../packages/storage/src/opening-repertoire-store.ts";
import {
  USER_GAME_RATING_KEY_PREFIX,
  userPuzzleReviewContextFor
} from "../../../packages/storage/src/game-review-store.ts";
import { buildPracticeAdaptiveLayout } from "../src/components/adaptivePracticeLayout.ts";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen.tsx";
import { autoEnrollRecommendedPuzzlesForGame } from "../src/components/games/autoEnrollRecommended.ts";
import { useBackgroundGamesAutoSync } from "../src/components/games/useBackgroundGamesAutoSync.ts";
import {
  buildServiceReviewEntry,
  ReviewSession
} from "../src/components/practice/review/ReviewSession.tsx";
import { PracticeViewportProvider } from "../src/components/PracticeViewport.tsx";
import { FakeBackgroundBatchAnalysisBridge } from "../src/platform/backgroundBatchAnalysis.ts";
import {
  isOpeningFindingEnrolledInReview,
  OpeningAnalysisBanner,
  OpeningNodeScreen,
  OpeningsHubView,
  toggleOpeningFindingReview,
  useOpeningNodeAnalysis,
  type OpeningNodeAnalysisController,
  type OpeningNodeBoardComponent,
  type OpeningNodeSelection
} from "../src/components/openings/index.tsx";
import {
  MaiaPlayScreen,
  type MaiaPlayBoardComponent
} from "../src/components/maiaPlay/index.tsx";

const NOW_ISO = "2026-11-28T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const StubBoard: OpeningNodeBoardComponent = () => <View testID="stub-opening-board" />;

function findByTestId(root: ReactTestInstance, testID: string): ReactTestInstance {
  return root.find((node) => node.props?.testID === testID);
}

function queryByTestId(root: ReactTestInstance, testID: string): ReactTestInstance | null {
  return root.findAll((node) => node.props?.testID === testID)[0] ?? null;
}

function collectText(node: ReactTestInstance): string[] {
  const out: string[] = [];
  const walk = (item: ReactTestInstance | string | number): void => {
    if (typeof item === "string" || typeof item === "number") {
      out.push(String(item));
      return;
    }
    for (const child of item.children) {
      walk(child as ReactTestInstance | string | number);
    }
  };
  walk(node);
  return out;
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

  // Cache Stockfish eval for winning sibling too so negative-transfer verification passes
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"]),
    depth: 14,
    lines: [{ move: "g2g4", score: createRepertoireCpScore(45, "w"), pv: ["g2g4", "f5g6"] }],
    updatedAt: NOW_ISO
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4"]),
    depth: 14,
    lines: [{ move: "f5g6", score: createRepertoireCpScore(40, "b"), pv: ["f5g6", "h4"] }],
    updatedAt: NOW_ISO
  });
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
    expect(queryByTestId(renderer.root, "openings-repertoire-section")).not.toBeNull();
    expect(queryByTestId(renderer.root, "openings-browse-tree")).not.toBeNull();
    expect(queryByTestId(renderer.root, "openings-active-leaks-section")).not.toBeNull();
    expect(queryByTestId(renderer.root, "openings-watchlist-section")).not.toBeNull();

    // Tap Browse Tree to open from the starting position
    await act(async () => {
      findByTestId(renderer.root, "openings-browse-tree").props.onPress();
    });
    expect(selections[0]?.fenKey).toBe(service.getOpeningRepertoireSnapshot().trees.white.startFenKey);

    // Tap the active leak row
    const leakKey = fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]);
    const leakRow = findByTestId(renderer.root, `opening-finding-active_leak-${leakKey}`);
    await act(async () => {
      leakRow.props.onPress();
    });

    expect(selections).toHaveLength(2);
    expect(selections[1]?.fenKey).toBe(leakKey);
    expect(selections[1]?.finding?.playedSan).toBe("g4");
    expect(selections[1]?.finding?.bestSan).toBe("e4");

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
    let lastGestureEnabled = true;
    const MockBoard: OpeningNodeBoardComponent = (props) => {
      renderedFen = props.fen;
      lastGestureEnabled = Boolean(props.gestureEnabled);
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
          isFindingInReview={() => false}
          resolveSourceGame={(id) => ({ label: `vs Rival (${id})`, result: "Loss" })}
          tree={snapshot.trees.white}
          onBack={() => actions.push("back")}
          onLaunchArrowDuel={() => actions.push("arrow_duel")}
          onOpenGameReview={(id, ply) => actions.push(`review_game:${id}:${ply ?? ""}`)}
          onSparWithMaia={(seed) =>
            actions.push(`spar:${seed.userColor}:${seed.targetPlies ?? ""}:${seed.initialFen}`)
          }
          onToggleReview={() => actions.push("toggle_review")}
        />
      );
    });

    expect(renderedFen).toBe(leak.fullFen);
    expect(lastGestureEnabled).toBe(true);
    expect(queryByTestId(renderer.root, "opening-diagnostic-summary")).not.toBeNull();
    expect(queryByTestId(renderer.root, "opening-sibling-toggle")).not.toBeNull();

    // Toggle to winning sibling position: board gestures must lock & board diff chips appear
    await act(async () => {
      findByTestId(renderer.root, "opening-sibling-winning").props.onPress();
    });
    expect(renderedFen).toBe(leak.negativeTransferSibling?.fullFen);
    expect(lastGestureEnabled).toBe(false);
    expect(queryByTestId(renderer.root, "opening-sibling-diff")).not.toBeNull();

    // Toggle back and trigger all 3 reinforcement buttons + Source Game with ply + 1-tap Header Back
    await act(async () => {
      findByTestId(renderer.root, "opening-sibling-current").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "opening-action-arrow-duel").props.onPress();
      findByTestId(renderer.root, "opening-action-review").props.onPress();
      findByTestId(renderer.root, "opening-action-spar-maia").props.onPress();
      findByTestId(renderer.root, "opening-source-games-toggle").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "opening-source-game-0").props.onPress();
      findByTestId(renderer.root, "opening-node-back").props.onPress();
    });

    const afterBestChess = new Chess(leak.fullFen);
    afterBestChess.move({ from: leak.bestUci!.slice(0, 2), to: leak.bestUci!.slice(2, 4) });
    const expectedSparFen = afterBestChess.fen();

    expect(actions).toContain("arrow_duel");
    expect(actions).toContain("toggle_review");
    expect(actions.some((a) => a.startsWith(`spar:w:20:${expectedSparFen}`))).toBe(true);
    expect(actions.some((a) => a.startsWith("review_game:") && a.endsWith(`:${leak.ply}`))).toBe(true);
    expect(actions).toContain("back");

    await act(async () => {
      renderer.unmount();
    });

    // Verify Arrow Duel is NOT offered on Working Traps (e.g. 5.e5?!)
    const trap = snapshot.analysis.white.workingTraps[0]!;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          BoardComponent={MockBoard}
          color="w"
          evalByFen={evalByFen}
          finding={trap}
          initialFenKey={trap.fenKey}
          tree={snapshot.trees.white}
          onBack={() => undefined}
          onLaunchArrowDuel={() => undefined}
          onToggleReview={() => undefined}
        />
      );
    });
    expect(queryByTestId(renderer.root, "opening-action-arrow-duel")).toBeNull();
    expect(queryByTestId(renderer.root, "opening-action-review")).toBeNull();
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

  test("OpeningNodeScreen supports repertoire browsing with distribution/weakness dots, breadcrumbs, What-If exploration, and live Stockfish study", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const evalByFen = new Map(service.listOpeningNodeEvals().map((rec) => [rec.fenKey, rec]));
    const afterD4Key = fenKeyAfter(["d4"]);

    let capturedOnMove: ((result: { move: { from: string; to: string; promotion?: string } }) => void) | undefined;
    let renderedFen = "";
    const MockBoard: OpeningNodeBoardComponent = (props) => {
      renderedFen = props.fen;
      capturedOnMove = props.onMove as unknown as typeof capturedOnMove;
      return React.createElement(View, { testID: "mock-study-board" });
    };

    const fakeEngine: GameReviewEngine = {
      async analyze({ fen }) {
        const turn = fen.split(" ")[1] === "b" ? "b" : "w";
        return [
          { multipv: 1, move: "c7c5", depth: 15, score: createRepertoireCpScore(15, turn), pv: ["c7c5", "d4d5"] },
          { multipv: 2, move: "d7d5", depth: 15, score: createRepertoireCpScore(20, turn), pv: ["d7d5", "b1c3"] }
        ];
      }
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          analysis={snapshot.analysis.white}
          BoardComponent={MockBoard}
          color="w"
          engine={fakeEngine}
          evalByFen={evalByFen}
          initialFenKey={afterD4Key}
          tree={snapshot.trees.white}
          onBack={() => undefined}
        />
      );
    });

    // Breadcrumb has Start + 1. d4
    expect(queryByTestId(renderer.root, "opening-crumb-0")).not.toBeNull();
    expect(queryByTestId(renderer.root, "opening-crumb-1")).not.toBeNull();

    // Branch 1...c6 carries a downstream active-leak dot
    expect(queryByTestId(renderer.root, "opening-cont-leak-dot-c7c6")).not.toBeNull();

    // Toggle live Stockfish study engine on -> renders candidate lines
    await act(async () => {
      findByTestId(renderer.root, "opening-engine-toggle").props.onPress();
    });
    expect(queryByTestId(renderer.root, "opening-live-engine")).not.toBeNull();
    expect(queryByTestId(renderer.root, "opening-engine-line-0")).not.toBeNull();

    // Play an unrecorded What-If move (1...e6) on the board -> enters Exploring state
    await act(async () => {
      capturedOnMove?.({ move: { from: "e7", to: "e6" } });
    });
    expect(queryByTestId(renderer.root, "opening-explore-strip")).not.toBeNull();
    expect(normalizeRepertoireFenKey(renderedFen)).toBe(fenKeyAfter(["d4", "e6"]));

    // Step back 1 ply from What-If exploration via Step Back button -> returns to repertoire line!
    await act(async () => {
      findByTestId(renderer.root, "opening-step-back").props.onPress();
    });
    expect(queryByTestId(renderer.root, "opening-explore-strip")).toBeNull();
    expect(normalizeRepertoireFenKey(renderedFen)).toBe(afterD4Key);

    // Step back 1 ply up the repertoire tree via Step Back button -> returns to Start!
    await act(async () => {
      findByTestId(renderer.root, "opening-step-back").props.onPress();
    });
    expect(normalizeRepertoireFenKey(renderedFen)).toBe(snapshot.trees.white.startFenKey);
    expect(findByTestId(renderer.root, "opening-step-back").props.disabled).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("Opening Arrow Duel saved from a real finding mounts and starts cleanly inside ReviewSession", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;

    const draft = buildOpeningPuzzleFromFinding({
      finding: leak,
      tree: snapshot.trees.white,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: NOW_ISO
    });
    expect(draft).not.toBeNull();
    const saved = service.upsertOpeningPuzzle(draft!);
    const puzzle = storedOpeningPuzzleToPuzzle(saved);
    const entry = buildServiceReviewEntry(service, {
      puzzle,
      mode: "arrow_duel",
      ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:arrow_duel`,
      source: "history"
    });

    const adaptiveLayout = buildPracticeAdaptiveLayout({
      width: 390,
      height: 844,
      fontScale: 1,
      insets: { top: 47, right: 0, bottom: 34, left: 0 }
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ReviewSession
          adaptiveLayout={adaptiveLayout}
          boardBlocksExternalGesture={{ current: undefined }}
          boardSize={340}
          currentTimeMs={() => NOW_MS}
          deferBackRelevantTransition={() => false}
          entries={[entry]}
          moveFeedbackClient={null}
          service={service}
          stockfish={{ createTransport: () => null, prewarm: async () => false }}
          systemBackCommand={null}
          onComplete={() => undefined}
          onReturnToOwner={() => undefined}
        />
      );
    });

    // Must mount without throwing "Puzzle ... is not eligible for Arrow Duel"
    expect(renderer.toJSON()).not.toBeNull();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningNodeAnalysis pauses cleanly when engine detaches on tab switch and auto-resumes on return", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);

    const fen1 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
    const fen2 = "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2";
    const targets = [
      {
        fenKey: normalizeRepertoireFenKey(fen1),
        fullFen: fen1,
        color: "w" as const,
        ply: 1,
        visits: 10,
        isUserTurn: false,
        priority: 10
      },
      {
        fenKey: normalizeRepertoireFenKey(fen2),
        fullFen: fen2,
        color: "w" as const,
        ply: 2,
        visits: 8,
        isUserTurn: true,
        priority: 8
      }
    ];

    let startedFirst = false;
    const blockingEngine: GameReviewEngine = {
      analyze({ signal }) {
        startedFirst = true;
        return new Promise((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }
    };

    const completingEngine: GameReviewEngine = {
      async analyze({ fen }) {
        const turn = fen.split(" ")[1] === "b" ? "b" : "w";
        return [
          {
            multipv: 1,
            move: turn === "b" ? "d7d5" : "c2c4",
            depth: 13,
            score: createRepertoireCpScore(20, turn),
            pv: [turn === "b" ? "d7d5" : "c2c4"]
          }
        ];
      }
    };

    let controller!: OpeningNodeAnalysisController;
    function Harness({ engine }: { engine: GameReviewEngine | null }) {
      controller = useOpeningNodeAnalysis({
        service,
        engine,
        policyModel: null,
        useNativePolicyFallback: false,
        refreshThrottleMs: 0
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness engine={blockingEngine} />);
    });

    // Start Phase 2 with target 1 in flight
    await act(async () => {
      controller.start(targets, 1450);
    });
    expect(startedFirst).toBe(true);
    expect(controller.state.status).toBe("running");
    expect(controller.hasPolicyModel).toBe(false);

    // Leave Games tab -> engine becomes null -> aborts in-flight call -> MUST pause, NEVER error!
    await act(async () => {
      renderer.update(<Harness engine={null} />);
    });
    expect(controller.state.status).toBe("paused");
    expect(controller.state.errorMessage).toBeUndefined();

    // Return to Games tab -> new engine attaches -> auto-resumes and finishes both targets!
    await act(async () => {
      renderer.update(<Harness engine={completingEngine} />);
    });
    expect(controller.state.status).toBe("done");
    expect(controller.state.completed).toBe(2);
    expect(controller.state.total).toBe(2);
    expect(service.getOpeningNodeEval(targets[0]!.fenKey)).toBeDefined();
    expect(service.getOpeningNodeEval(targets[1]!.fenKey)).toBeDefined();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningNodeAnalysis disables hasPolicyModel when Maia scoring fails so dead backfill prompt disappears", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const fen1 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
    const target = {
      fenKey: normalizeRepertoireFenKey(fen1),
      fullFen: fen1,
      color: "w" as const,
      ply: 1,
      visits: 10,
      isUserTurn: false,
      priority: 10
    };

    const engine: GameReviewEngine = {
      async analyze() {
        return [
          { multipv: 1, move: "d7d5", depth: 13, score: createRepertoireCpScore(15, "b"), pv: ["d7d5"] }
        ];
      }
    };
    const failingPolicy = {
      id: "broken-native-maia",
      async scoreMoves() {
        throw new Error("Native Maia-2 model is unavailable on this build.");
      }
    };

    let controller!: OpeningNodeAnalysisController;
    function Harness() {
      controller = useOpeningNodeAnalysis({
        service,
        engine,
        policyModel: failingPolicy,
        useNativePolicyFallback: false,
        refreshThrottleMs: 0
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });
    expect(controller.hasPolicyModel).toBe(true);

    await act(async () => {
      controller.start([target], 1400);
    });
    // Stockfish eval still succeeded, AND hasPolicyModel flipped to false so UI stops offering Maia backfill!
    expect(controller.state.status).toBe("done");
    expect(service.getOpeningNodeEval(target.fenKey)?.lines[0]?.move).toBe("d7d5");
    expect(controller.hasPolicyModel).toBe(false);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningsHubView toggles the How Openings works help card via the ? info button", async () => {
    const service = buildSeededService();
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          initialHubView="openings"
          nowMs={NOW_MS}
          service={service}
          onOpenGameReview={() => undefined}
          onOpenOpeningNode={() => undefined}
        />
      );
    });

    expect(queryByTestId(renderer.root, "openings-how-it-works-card")).toBeNull();
    await act(async () => {
      findByTestId(renderer.root, "openings-how-it-works-toggle").props.onPress();
    });
    const helpCard = findByTestId(renderer.root, "openings-how-it-works-card");
    expect(helpCard).not.toBeNull();
    const helpTexts = helpCard
      .findAll((node) => node.children.some((c) => typeof c === "string"))
      .map((node) => node.children.filter((c) => typeof c === "string").join(""))
      .join(" ");
    expect(helpTexts).toContain("Active Leaks");
    expect(helpTexts).toContain("Blind Spots");
    expect(helpTexts).toContain("Core Strengths");
    expect(helpTexts).toContain("Watchlist");
    expect(helpTexts).toContain("Fixed Habits");
    await act(async () => {
      findByTestId(renderer.root, "openings-how-it-works-toggle").props.onPress();
    });
    expect(queryByTestId(renderer.root, "openings-how-it-works-card")).toBeNull();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningNodeScreen keeps BoardComponent mounted when toggling between portrait and landscape rail", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const evalByFen = new Map(service.listOpeningNodeEvals().map((rec) => [rec.fenKey, rec]));

    let mountCount = 0;
    let unmountCount = 0;
    const CountingBoard: OpeningNodeBoardComponent = () => {
      React.useEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return React.createElement(View, { testID: "counting-opening-board" });
    };

    const renderWithViewport = (width: number, height: number) => (
      <PracticeViewportProvider value={{ width, height, fontScale: 1 }}>
        <OpeningNodeScreen
          analysis={snapshot.analysis.white}
          BoardComponent={CountingBoard}
          color="w"
          evalByFen={evalByFen}
          initialFenKey={snapshot.trees.white.startFenKey}
          tree={snapshot.trees.white}
          onBack={() => undefined}
        />
      </PracticeViewportProvider>
    );

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(renderWithViewport(390, 844));
    });
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    // Rotate to iPad / wide landscape rail layout: board MUST NOT remount!
    await act(async () => {
      renderer.update(renderWithViewport(1024, 768));
    });
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    // Rotate back to portrait: board still MUST NOT remount!
    await act(async () => {
      renderer.update(renderWithViewport(390, 844));
    });
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    await act(async () => {
      renderer.unmount();
    });
    expect(unmountCount).toBe(1);
  });

  test("toggleOpeningFindingReview operates strictly on ordinary game puzzles and never fabricates synthetic opening puzzles", () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;

    // Without an ordinary game-extracted puzzle at this node, toggle is a noop (never fabricates ug_op_*).
    expect(isOpeningFindingEnrolledInReview(service, leak)).toBe(false);
    expect(
      toggleOpeningFindingReview({
        service,
        finding: leak
      })
    ).toBe("noop");
    expect(service.listOpeningPuzzles()).toHaveLength(0);

    // Once the ordinary game puzzle extractor produces a puzzle at the same decision FEN,
    // toggleOpeningFindingReview enrolls and unenrolls that real game puzzle cleanly!
    const sourceGameId = leak.sampleGameIds[0]!;
    service.replaceGameUserPuzzles(
      sourceGameId,
      [
        {
          idSeed: "real-leak-duel",
          ply: leak.ply,
          moveNumber: Math.max(1, Math.floor(leak.ply / 2) + 1),
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: leak.fullFen,
          solutionMoves: [leak.playedUci!, "f5g6"],
          arrowDuel: {
            bestMove: leak.bestUci!,
            blunderMove: leak.playedUci!,
            bestEvalWhite: 65,
            blunderEvalWhite: -240,
            punishmentLine: ["f5g6"],
            decisionFen: leak.fullFen
          },
          prevCp: 65,
          cp: -240,
          winChanceSwing: 36,
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 88
        }
      ],
      { opponentName: "Rival", timeClass: "blitz", playedAt: NOW_ISO }
    );

    const enrolled = toggleOpeningFindingReview({
      service,
      finding: leak
    });
    expect(enrolled).toBe("enrolled");
    expect(isOpeningFindingEnrolledInReview(service, leak)).toBe(true);
    expect(service.listOpeningPuzzles()).toHaveLength(0);

    const removed = toggleOpeningFindingReview({
      service,
      finding: leak
    });
    expect(removed).toBe("removed");
    expect(isOpeningFindingEnrolledInReview(service, leak)).toBe(false);
  });

  test("OpeningsHubView shows Deep Scan progress card when uncovered candidate positions remain and triggers onStartDeepScan", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const onStartDeepScan = jest.fn();

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningsHubView
          blackAnalysis={snapshot.analysis.black}
          blackTree={snapshot.trees.black}
          cachedEvalCount={snapshot.cachedEvalCount}
          canRunPhase2
          evalCoverage={{
            white: {
              ...snapshot.evalCoverage.white,
              covered: snapshot.evalCoverage.white.total,
              coveredAllCandidates: 120,
              totalCandidates: 480,
              pendingTargets: [],
              missingMaiaTargets: []
            },
            black: {
              ...snapshot.evalCoverage.black,
              covered: snapshot.evalCoverage.black.total,
              coveredAllCandidates: 100,
              totalCandidates: 420,
              pendingTargets: [],
              missingMaiaTargets: []
            }
          }}
          initialColor="w"
          whiteAnalysis={snapshot.analysis.white}
          whiteTree={snapshot.trees.white}
          onSelectNode={jest.fn()}
          onStartDeepScan={onStartDeepScan}
        />
      );
    });

    const deepCard = renderer.root.findByProps({ testID: "openings-deep-scan-card" });
    expect(deepCard).toBeTruthy();
    const cardTexts = deepCard
      .findAll((node) => node.children.some((c) => typeof c === "string"))
      .map((node) => node.children.filter((c) => typeof c === "string").join(""))
      .join(" ");
    expect(cardTexts).toContain("120 / 480");
    await act(async () => {
      renderer.root.findByProps({ testID: "openings-deep-scan" }).props.onPress();
    });
    expect(onStartDeepScan).toHaveBeenCalledWith("w");

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningNodeAnalysis runs out-of-app via BackgroundBatchAnalysisBridge and triggers mutual pause callback on start/resume", async () => {
    const service = buildSeededService();
    const bridge = new FakeBackgroundBatchAnalysisBridge({
      active: true,
      supportsContinuedBackground: true,
      mode: "ios_continued_processing"
    });
    const onBeforeStartOrResume = jest.fn();

    let resolvePending: ((value: Array<{ multipv: number; move: string; depth: number; score: ReturnType<typeof createRepertoireCpScore>; pv: string[] }>) => void) | null = null;
    const engine: GameReviewEngine = {
      analyze: jest.fn(({ signal }) => {
        return new Promise((resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          const onAbort = () => reject(new Error("aborted"));
          signal?.addEventListener("abort", onAbort, { once: true });
          resolvePending = (val) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(val);
          };
        });
      })
    };

    let controller!: OpeningNodeAnalysisController;
    function Harness() {
      controller = useOpeningNodeAnalysis({
        service,
        getEngine: () => engine,
        policyModel: null,
        backgroundBridge: bridge,
        onBeforeStartOrResume
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });

    const targets = [
      {
        fenKey: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -",
        fullFen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1",
        color: "w" as const,
        ply: 1,
        visits: 10,
        isUserTurn: false,
        priority: 10
      }
    ];

    await act(async () => {
      controller.start(targets, 1450);
    });
    expect(onBeforeStartOrResume).toHaveBeenCalledTimes(1);
    expect(bridge.startCalls.length).toBe(1);
    expect(controller.state.status).toBe("running");

    // Native pause_requested from OS notification pauses cleanly and stops background session
    await act(async () => {
      bridge.emit({ type: "pause_requested" });
    });
    expect(controller.state.status).toBe("paused");
    expect(bridge.stopCallCount).toBeGreaterThanOrEqual(1);

    // Explicit resume notifies peer again to pause competing Games Batch Analysis
    await act(async () => {
      controller.resume();
    });
    expect(onBeforeStartOrResume).toHaveBeenCalledTimes(2);
    expect(controller.state.status).toBe("running");

    // Complete evaluation and confirm finish notification is called
    await act(async () => {
      resolvePending?.([
        { multipv: 1, move: "d7d5", depth: 13, score: createRepertoireCpScore(20, "w"), pv: ["d7d5"] }
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(controller.state.status).toBe("done");
    expect(bridge.finishCalls.length).toBe(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningsHubView hides another color's running Deep Scan progress bar when viewing the opposite color", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningsHubView
          analysisState={{ status: "running", completed: 25, total: 300, targetColor: "b" }}
          blackAnalysis={snapshot.analysis.black}
          blackTree={snapshot.trees.black}
          cachedEvalCount={snapshot.cachedEvalCount}
          canRunPhase2
          evalCoverage={{
            white: {
              ...snapshot.evalCoverage.white,
              covered: snapshot.evalCoverage.white.total,
              coveredAllCandidates: 120,
              totalCandidates: 480,
              pendingTargets: [],
              missingMaiaTargets: []
            },
            black: {
              ...snapshot.evalCoverage.black,
              covered: snapshot.evalCoverage.black.total,
              coveredAllCandidates: 100,
              totalCandidates: 420,
              pendingTargets: [],
              missingMaiaTargets: []
            }
          }}
          initialColor="w"
          whiteAnalysis={snapshot.analysis.white}
          whiteTree={snapshot.trees.white}
          onSelectNode={jest.fn()}
          onStartDeepScan={jest.fn()}
        />
      );
    });

    // Black is scanning, so White must NOT show Black's progress bar — it shows White's own Deep Scan card!
    expect(renderer.root.findAllByProps({ testID: "openings-phase2-progress" }).length).toBe(0);
    expect(renderer.root.findByProps({ testID: "openings-deep-scan-card" })).toBeTruthy();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useBackgroundGamesAutoSync quietly imports stale linked accounts after launch delay without opening Games tab", async () => {
    const service = new PracticeService(new MemoryStore());
    service.upsertLinkedAccount({
      platform: "lichess",
      username: "bgplayer",
      lastSyncedAt: "2026-11-19T00:00:00.000Z",
      createdAt: "2026-11-01T00:00:00.000Z"
    });
    const fetchCalls: string[] = [];
    const httpClient = {
      getText: jest.fn(async (url: string) => {
        fetchCalls.push(url);
        return {
          status: 200,
          text: [
            JSON.stringify({
              id: "bg-game-1",
              rated: true,
              speed: "blitz",
              createdAt: Date.parse("2026-11-28T11:00:00.000Z"),
              players: {
                white: { user: { name: "bgplayer", id: "bgplayer" }, rating: 1500 },
                black: { user: { name: "rival", id: "rival" }, rating: 1490 }
              },
              winner: "white",
              status: "resign",
              pgn: '[Event "Rated Blitz"]\n[Result "1-0"]\n\n1. d4 d5 2. Nc3 Nf6 1-0\n'
            })
          ].join("\n")
        };
      })
    };
    const onGamesMutated = jest.fn();

    function Harness() {
      useBackgroundGamesAutoSync({
        service,
        getNowMs: () => Date.parse("2026-11-28T12:00:00.000Z"),
        httpClient,
        launchDelayMs: 5,
        onGamesMutated
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(fetchCalls.length).toBe(1);
    expect(service.countImportedGames()).toBe(1);
    expect(onGamesMutated).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });

    // Simulate a cold app restart 2 minutes later (< 10-minute default cooldown):
    // persisted linked_accounts.lastSyncedAt must suppress redundant network polling!
    function RestartedHarness() {
      useBackgroundGamesAutoSync({
        service,
        getNowMs: () => Date.parse("2026-11-28T12:02:00.000Z"),
        httpClient,
        launchDelayMs: 5,
        onGamesMutated
      });
      return null;
    }
    let renderer2!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer2 = TestRenderer.create(<RestartedHarness />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(fetchCalls.length).toBe(1);

    await act(async () => {
      renderer2.unmount();
    });
  });

  test("OpeningNodeScreen defers resolveSourceGame SQLite reads until Recent Games accordion is expanded", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;
    const resolveSourceGame = jest.fn((gameId: string) => ({ label: `vs ${gameId}`, result: "Win" }));

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          analysis={snapshot.analysis.white}
          BoardComponent={() => React.createElement(View, { testID: "stub-board" })}
          color="w"
          evalByFen={service.getOpeningNodeEvalsMap()}
          finding={leak}
          initialFenKey={leak.fenKey}
          resolveSourceGame={resolveSourceGame}
          tree={snapshot.trees.white}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });

    // Collapsed on mount: zero synchronous SQLite game reads!
    expect(resolveSourceGame).not.toHaveBeenCalled();

    // Expanding Recent Games resolves source game metadata lazily
    await act(async () => {
      findByTestId(renderer.root, "opening-source-games-toggle").props.onPress();
    });
    expect(resolveSourceGame).toHaveBeenCalled();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningNodeAnalysis fans out targets across multi-worker batch engines and releases the pool on completion", async () => {
    const service = buildSeededService();
    let inFlight = 0;
    let peakInFlight = 0;
    const resolvers: Array<() => void> = [];
    const makeWorker = (): GameReviewEngine => ({
      analyze: jest.fn(({ fen }) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        return new Promise((resolve) => {
          resolvers.push(() => {
            inFlight -= 1;
            resolve([
              {
                multipv: 1,
                move: fen.includes(" b ") ? "d7d5" : "e2e4",
                depth: 13,
                score: createRepertoireCpScore(15, "w"),
                pv: [fen.includes(" b ") ? "d7d5" : "e2e4"]
              }
            ]);
          });
        });
      })
    });
    const worker1 = makeWorker();
    const worker2 = makeWorker();
    const acquireBatchEngines = jest.fn(async () => [worker1, worker2]);
    const releaseBatchEngines = jest.fn();

    let controller!: OpeningNodeAnalysisController;
    function Harness() {
      controller = useOpeningNodeAnalysis({
        service,
        acquireBatchEngines,
        releaseBatchEngines,
        policyModel: null,
        backgroundBridge: null
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });

    const targets = [
      {
        fenKey: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -",
        fullFen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1",
        color: "w" as const,
        ply: 1,
        visits: 10,
        isUserTurn: false,
        priority: 10
      },
      {
        fenKey: "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq -",
        fullFen: "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1",
        color: "w" as const,
        ply: 1,
        visits: 9,
        isUserTurn: false,
        priority: 9
      }
    ];

    await act(async () => {
      controller.start(targets, 1450, "w");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(acquireBatchEngines).toHaveBeenCalledTimes(1);
    expect(peakInFlight).toBe(2);

    await act(async () => {
      for (const resolve of resolvers) {
        resolve();
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(controller.state.status).toBe("done");
    expect(controller.state.completed).toBe(2);
    expect(releaseBatchEngines).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningNodeAnalysis runs bundle-affine role-aware MultiPV=1->3 upgrades and independent batched Maia-2", async () => {
    const service = buildSeededService();
    const parentFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const parentKey = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
    const soundChildFen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    const soundChildKey = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
    const mistakeChildFen = "rnbqkbnr/ppppp1pp/5p2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    const mistakeChildKey = "rnbqkbnr/ppppp1pp/5p2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";

    const engineCalls: Array<{ fen: string; multiPv?: number }> = [];
    const engine: GameReviewEngine = {
      analyze: jest.fn(async ({ fen, multiPv }) => {
        engineCalls.push({ fen, multiPv });
        if (fen === parentFen) {
          return [
            {
              multipv: 1,
              move: "e7e5",
              depth: 13,
              score: createRepertoireCpScore(20, "b"),
              pv: ["e7e5"]
            }
          ];
        }
        if (fen === soundChildFen) {
          return [
            {
              multipv: 1,
              move: "g1f3",
              depth: 13,
              score: createRepertoireCpScore(25, "w"),
              pv: ["g1f3"]
            }
          ];
        }
        // Mistake child (1.e4 f6?!): loses > 150cp for Black -> must upgrade to MultiPV=3!
        return multiPv && multiPv >= 3
          ? [
              { multipv: 1, move: "d2d4", depth: 13, score: createRepertoireCpScore(220, "w"), pv: ["d2d4"] },
              { multipv: 2, move: "g1f3", depth: 13, score: createRepertoireCpScore(190, "w"), pv: ["g1f3"] },
              { multipv: 3, move: "b1c3", depth: 13, score: createRepertoireCpScore(175, "w"), pv: ["b1c3"] }
            ]
          : [
              { multipv: 1, move: "d2d4", depth: 13, score: createRepertoireCpScore(220, "w"), pv: ["d2d4"] }
            ];
      })
    };

    const maiaBatchSizes: number[] = [];
    let includeAllSeen = false;
    const policyModel = {
      id: "batched-maia-test",
      async scoreMoves(requests: readonly { fen: string; moves: readonly string[]; elos: readonly number[]; includeAllLegalMoves?: boolean }[]) {
        maiaBatchSizes.push(requests.length);
        includeAllSeen = requests.every((r) => r.includeAllLegalMoves === true);
        return requests.map(() => ({
          byElo: {
            1400: {
              probs: { d2d4: 0.55, g1f3: 0.3, b1c3: 0.15 }
            }
          }
        }));
      }
    };

    let controller!: OpeningNodeAnalysisController;
    function Harness() {
      controller = useOpeningNodeAnalysis({
        service,
        engine,
        policyModel,
        backgroundBridge: null
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });

    await act(async () => {
      controller.start(
        [
          {
            fenKey: parentKey,
            fullFen: parentFen,
            color: "b",
            ply: 1,
            visits: 10,
            isUserTurn: true,
            priority: 20
          },
          {
            fenKey: soundChildKey,
            fullFen: soundChildFen,
            color: "b",
            ply: 2,
            visits: 6,
            isUserTurn: false,
            priority: 15,
            parentFenKeys: [parentKey]
          },
          {
            fenKey: mistakeChildKey,
            fullFen: mistakeChildFen,
            color: "b",
            ply: 2,
            visits: 4,
            isUserTurn: false,
            priority: 12,
            parentFenKeys: [parentKey]
          }
        ],
        1400,
        "b"
      );
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(controller.state.status).toBe("done");
    expect(controller.state.completed).toBe(3);

    // Parent & sound child stayed at MultiPV=1; mistake child screened at 1 then upgraded to 3
    expect(engineCalls).toEqual([
      { fen: parentFen, multiPv: 1 },
      { fen: soundChildFen, multiPv: 1 },
      { fen: mistakeChildFen, multiPv: 1 },
      { fen: mistakeChildFen, multiPv: 3 }
    ]);
    // Both opponent-turn children batched together in ONE independent Maia call with includeAllLegalMoves=true
    expect(maiaBatchSizes).toEqual([2]);
    expect(includeAllSeen).toBe(true);

    // Persisted records have both Stockfish width and full-legal Maia probabilities merged cleanly
    expect(service.getOpeningNodeEval(parentKey)?.requestedMultiPv).toBe(1);
    expect(service.getOpeningNodeEval(soundChildKey)?.requestedMultiPv).toBe(1);
    expect(service.getOpeningNodeEval(soundChildKey)?.maiaFullLegal).toBe(true);
    expect(service.getOpeningNodeEval(mistakeChildKey)?.requestedMultiPv).toBe(3);
    expect(service.getOpeningNodeEval(mistakeChildKey)?.lines.length).toBe(3);
    expect(service.getOpeningNodeEval(mistakeChildKey)?.maiaMoveProbabilities?.d2d4).toBe(0.55);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("Openings hub shows Explore lines copy and surfaces opening-phase ordinary game puzzles (never synthetic ug_op_*)", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;
    const sourceGameId = leak.sampleGameIds[0]!;
    const [openingGamePuzzle] = service.replaceGameUserPuzzles(
      sourceGameId,
      [
        {
          idSeed: "real-opening-duel",
          ply: leak.ply,
          moveNumber: Math.max(1, Math.floor(leak.ply / 2) + 1),
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: leak.fullFen,
          solutionMoves: [leak.playedUci!, "f5g6"],
          arrowDuel: {
            bestMove: leak.bestUci!,
            blunderMove: leak.playedUci!,
            bestEvalWhite: 65,
            blunderEvalWhite: -240,
            punishmentLine: ["f5g6"],
            decisionFen: leak.fullFen
          },
          prevCp: 65,
          cp: -240,
          winChanceSwing: 36,
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 88
        }
      ],
      { opponentName: "Rival", timeClass: "blitz", playedAt: NOW_ISO }
    );
    const launched: Array<{ puzzleIds?: string[] }> = [];
    const openedGames: string[] = [];
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          initialHubView="openings"
          nowMs={NOW_MS}
          service={service}
          onOpenGameReview={(gameId) => openedGames.push(gameId)}
          onOpenOpeningNode={() => undefined}
          onPracticeMyGamePuzzles={(opts) => {
            launched.push({ ...(opts?.puzzleIds ? { puzzleIds: opts.puzzleIds } : {}) });
          }}
        />
      );
    });

    // Explore lines wording replaces Browse Tree
    const overallBtn = renderer.root.findByProps({ testID: "openings-browse-tree" });
    const overallText = overallBtn
      .findAll((node) => typeof node.props?.children === "string")
      .map((node) => String(node.props.children))
      .join(" ");
    expect(overallText).toContain("Explore lines");
    expect(overallText).not.toContain("Browse Tree");

    // Opening Puzzles card surfaces the ordinary opening-phase game puzzle (zero synthetic ug_op_* rows!)
    const puzzlesCard = renderer.root.findByProps({ testID: "openings-puzzles-card" });
    expect(puzzlesCard).toBeDefined();
    expect(service.listOpeningPuzzles({ includeArchived: false })).toHaveLength(0);

    const practiceBtn = renderer.root.findByProps({ testID: "openings-puzzles-practice" });
    await act(async () => {
      practiceBtn.props.onPress();
    });
    expect(launched).toEqual([{ puzzleIds: [openingGamePuzzle!.id] }]);

    // Switch to Puzzles sub-tab: the same real game puzzle row appears cleanly and links to the game
    const puzzlesTabBtn = renderer.root.findByProps({ testID: "games-hub-view-puzzles" });
    await act(async () => {
      puzzlesTabBtn.props.onPress();
    });
    const puzzleRow = renderer.root.findByProps({
      testID: `games-puzzle-row-${openingGamePuzzle!.id}`
    });
    expect(puzzleRow).toBeDefined();
    const openLink = renderer.root.findByProps({
      testID: `games-puzzle-open-game-${openingGamePuzzle!.id}`
    });
    await act(async () => {
      openLink.props.onPress();
    });
    expect(openedGames).toEqual([sourceGameId]);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningNodeScreen with resolveNodePuzzle hides puzzle buttons when no ordinary game puzzle exists at that node", async () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;
    const evalByFen = new Map(service.listOpeningNodeEvals().map((rec) => [rec.fenKey, rec]));

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          analysis={snapshot.analysis.white}
          BoardComponent={() => React.createElement(View, { testID: "stub-board" })}
          color="w"
          evalByFen={evalByFen}
          finding={leak}
          initialFenKey={leak.fenKey}
          resolveNodePuzzle={(target) =>
            service.findGamePuzzleForOpeningNode({
              color: target.color,
              fenKey: target.fenKey,
              ...(target.playedUci ? { playedUci: target.playedUci } : {})
            })
          }
          tree={snapshot.trees.white}
          onBack={jest.fn()}
          onLaunchArrowDuel={jest.fn()}
          onLaunchLineDrill={jest.fn()}
          onSparWithMaia={jest.fn()}
          onToggleReview={jest.fn()}
        />
      );
    });

    // Without a real ordinary game puzzle at this node, Arrow Duel / Line Drill / Add to Review are hidden
    expect(renderer.root.findAllByProps({ testID: "opening-action-arrow-duel" })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ testID: "opening-action-line-drill" })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ testID: "opening-action-review" })).toHaveLength(0);
    const tip = collectText(findByTestId(renderer.root, "opening-node-study-tip")).join(" ");
    expect(tip).not.toContain("Arrow Duel");
    expect(tip).toContain("refutation");
    // Spar with Maia remains available as the primary action
    const sparBtn = renderer.root.findByProps({ testID: "opening-action-spar-maia" });
    expect(sparBtn.props.variant).toBe("primary");

    await act(async () => {
      renderer.unmount();
    });
  });

  test("autoEnrollRecommendedPuzzlesForGame skips duplicate decision_fen_key already enrolled via another game puzzle", () => {
    const service = buildSeededService();
    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks[0]!;
    service.saveSettings({
      ...service.getSettings(),
      gameReview: {
        ...service.getSettings().gameReview,
        autoAddRecommendedToReview: true
      }
    });

    const games = service.listImportedGames({ omitPgn: true });
    const firstGameId = games[0]!.id;
    const secondGameId = games[1]!.id;

    // Enroll a real opening-phase game puzzle from game 0
    const [firstGamePuzzle] = service.replaceGameUserPuzzles(
      firstGameId,
      [
        {
          idSeed: "first-opening-leak",
          ply: leak.ply,
          moveNumber: Math.max(1, Math.floor(leak.ply / 2) + 1),
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: leak.fullFen,
          solutionMoves: [leak.playedUci!, "f5g6"],
          arrowDuel: {
            bestMove: leak.bestUci!,
            blunderMove: leak.playedUci!,
            bestEvalWhite: 65,
            blunderEvalWhite: -240,
            punishmentLine: ["f5g6"],
            decisionFen: leak.fullFen
          },
          prevCp: 65,
          cp: -240,
          winChanceSwing: 36,
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 90
        }
      ],
      { opponentName: "Rival1", timeClass: "blitz", playedAt: NOW_ISO }
    );
    service.enrollReview({
      puzzleId: firstGamePuzzle!.id,
      mode: "arrow_duel",
      ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:arrow_duel`
    });

    // Now add a second game puzzle for the exact same decision FEN on game 1
    const [secondGamePuzzle] = service.replaceGameUserPuzzles(
      secondGameId,
      [
        {
          idSeed: "dup-opening-leak",
          ply: leak.ply,
          moveNumber: Math.max(1, Math.floor(leak.ply / 2) + 1),
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: leak.fullFen,
          solutionMoves: [leak.playedUci!, "f5g6"],
          arrowDuel: {
            bestMove: leak.bestUci!,
            blunderMove: leak.playedUci!,
            bestEvalWhite: 65,
            blunderEvalWhite: -240,
            punishmentLine: ["f5g6"],
            decisionFen: leak.fullFen
          },
          prevCp: 65,
          cp: -240,
          winChanceSwing: 36,
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 90
        }
      ],
      { opponentName: "Rival2", timeClass: "blitz", playedAt: NOW_ISO }
    );
    service.updateUserPuzzleRating(secondGamePuzzle!.id, 1450, "sf_heuristic_v2");

    // Auto-enroll MUST skip secondGamePuzzle because its decision_fen_key is already enrolled!
    const newlyEnrolled = autoEnrollRecommendedPuzzlesForGame(service, secondGameId);
    expect(newlyEnrolled).toBe(0);
    expect(
      service.getReviewQueueState({
        puzzleId: secondGamePuzzle!.id,
        mode: "arrow_duel",
        ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:arrow_duel`
      })
    ).toBeUndefined();
  });

  test("OpeningNodeScreen at Start shows Your Repertoire, neutral hidden EvalBar, and suppresses illegal arrows", async () => {
    const FakeBoard: OpeningNodeBoardComponent = ({ fen }) => (
      <View testID={`opening-fake-board-${fen}`} />
    );
    const games = [
      repertoireGameFromSans({
        id: "g1",
        userColor: "w",
        sans: ["e4", "c5", "Nf3", "d6", "d4", "cxd4"],
        outcome: "win",
        playedAtMs: Date.parse(NOW_ISO),
        openingName: "Sicilian Defense Canal Attack...4.d4 cxd4 5.Nxd4 Bd7"
      }),
      repertoireGameFromSans({
        id: "g2",
        userColor: "w",
        sans: ["d4", "d5", "c4", "e6"],
        outcome: "win",
        playedAtMs: Date.parse(NOW_ISO),
        openingName: "Queens Gambit Declined 3.Nc3 Nf6"
      })
    ];
    const tree = buildOpeningRepertoireTree(games, "w", {
      referenceTimestampMs: Date.parse(NOW_ISO)
    });
    // Plant an illegal Black move ("e7e5") on White-to-move Start to ensure legality filtering works
    const badEvalMap = new Map([
      [
        tree.startFenKey,
        {
          fenKey: tree.startFenKey,
          depth: 13,
          lines: [
            {
              move: "e7e5",
              score: { kind: "cp" as const, whiteCentipawns: 20, sideToMoveCentipawns: 20 },
              pv: ["e7e5"]
            }
          ],
          updatedAt: NOW_ISO
        }
      ]
    ]);

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          BoardComponent={FakeBoard}
          color="w"
          evalByFen={badEvalMap}
          initialFenKey={tree.startFenKey}
          tree={tree}
          onBack={() => {}}
        />
      );
    });

    const texts = collectText(renderer.root);
    expect(texts).toContain("Your Repertoire");
    expect(texts.some((t) => t.includes("Sicilian Defense"))).toBe(false);
    // ArrowHint must NOT render for illegal move e7e5 on White's turn
    expect(renderer.root.findAllByProps({ move: "e7e5" })).toHaveLength(0);

    // When no eval exists for Start, vertical EvalBar still renders in hidden neutral mode so board stays aligned
    await act(async () => {
      renderer.update(
        <OpeningNodeScreen
          BoardComponent={FakeBoard}
          color="w"
          evalByFen={new Map([["other-fen", badEvalMap.get(tree.startFenKey)!]])}
          initialFenKey={tree.startFenKey}
          tree={tree}
          onBack={() => {}}
        />
      );
    });
    const evalBar = renderer.root.findByProps({ testID: "opening-node-eval-bar-label" });
    expect(collectText(evalBar)).toContain("—");
  });

  test("OpeningAnalysisBanner and OpeningsHubView show Paused copy and clean root drift arrows", async () => {
    const games = [
      ...Array.from({ length: 6 }, (_, i) =>
        repertoireGameFromSans({
          id: `old-${i}`,
          userColor: "w",
          sans: ["d4", "d5", "c4"],
          outcome: "win",
          playedAtMs: Date.parse(NOW_ISO) - 240 * 86_400_000
        })
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        repertoireGameFromSans({
          id: `rec-${i}`,
          userColor: "w",
          sans: ["e4", "e5", "Nf3"],
          outcome: "win",
          playedAtMs: Date.parse(NOW_ISO) - 10 * 86_400_000
        })
      )
    ];
    const repertoire = analyzeOpeningRepertoire({
      games,
      options: { referenceTimestampMs: Date.parse(NOW_ISO) }
    });
    const whiteTree = buildOpeningRepertoireTree(games, "w", {
      referenceTimestampMs: Date.parse(NOW_ISO)
    });
    const blackTree = buildOpeningRepertoireTree(games, "b", {
      referenceTimestampMs: Date.parse(NOW_ISO)
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningsHubView
          analysisState={{ status: "paused", completed: 0, total: 1, targetColor: "w" }}
          blackAnalysis={repertoire.black}
          blackTree={blackTree}
          cachedEvalCount={0}
          color="w"
          whiteAnalysis={repertoire.white}
          whiteTree={whiteTree}
          onResumePhase2={() => {}}
          onSelectNode={() => {}}
        />
      );
    });
    const hubTexts = collectText(renderer.root).join(" | ");
    expect(hubTexts).toContain("Opening analysis paused (0/1)");
    expect(hubTexts).not.toContain("Analyzing opening nodes");
    expect(hubTexts).toContain("Recent shift: 1. d4 → e4");
    expect(hubTexts).not.toContain("(start)");
    expect(hubTexts).not.toContain("->");

    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningAnalysisBanner
          state={{ status: "paused", completed: 0, total: 1, targetColor: "b" }}
          onResume={() => {}}
        />
      );
    });
    const stripText = collectText(renderer.root).join(" ");
    expect(stripText).toContain("Black · Opening analysis paused (0/1)");
    expect(stripText).not.toContain("Analyzing opening nodes");
  });

  test("OpeningsHubView splits Tactical Blind Spots before Positional Blind Spots and toggles How to study for each category", async () => {
    const service = buildSeededService();
    const makeBatch = (
      prefix: string,
      movesStr: string,
      losses: number,
      opening: string
    ): ImportedGameDraft[] =>
      Array.from({ length: losses }, (_, i) => ({
        id: `${prefix}-${i}`,
        platform: "lichess" as const,
        username: "tester",
        userColor: "w" as const,
        playedAt: NOW_ISO,
        timeControl: "300+0",
        timeClass: "blitz" as const,
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: "b" as const,
        termination: "resign" as const,
        opening,
        pgn: `[Result "0-1"]\n\n${movesStr} 0-1\n`
      }));

    // Add both a Tactical Blind Spot (Englund 2...d6) and a Positional Blind Spot (Dutch 1. d4 f5 2. g3 Nf6)
    service.upsertImportedGames(
      [
        ...makeBatch("w-englund-a", "1. d4 e5 2. dxe5 d6 3. exd6 Bxd6", 4, "Englund Gambit"),
        ...makeBatch("w-englund-b", "1. d4 e5 2. dxe5 d6 3. Nc3 dxe5", 4, "Englund Gambit"),
        ...makeBatch("w-dutch-bg2", "1. d4 f5 2. g3 Nf6 3. Bg2 e6 4. Nf3 Be7", 4, "Dutch Defense"),
        ...makeBatch("w-dutch-nf3", "1. d4 f5 2. g3 Nf6 3. Nf3 e6 4. Bg2 d5", 4, "Dutch Defense")
      ],
      NOW_ISO
    );
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6"]),
      depth: 14,
      lines: [
        { move: "g1f3", score: createRepertoireCpScore(310, "w"), pv: ["g1f3", "b8c6"] },
        { move: "e5d6", score: createRepertoireCpScore(20, "w"), pv: ["e5d6", "f8d6"] }
      ],
      updatedAt: NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "f5", "g3", "Nf6"]),
      depth: 14,
      lines: [
        { move: "f1g2", score: createRepertoireCpScore(42, "w"), pv: ["f1g2", "e7e6"] },
        { move: "g1f3", score: createRepertoireCpScore(35, "w"), pv: ["g1f3", "e7e6"] }
      ],
      updatedAt: NOW_ISO
    });
    const snapshot = service.getOpeningRepertoireSnapshot();

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningsHubView
          blackAnalysis={snapshot.analysis.black}
          blackTree={snapshot.trees.black}
          cachedEvalCount={snapshot.cachedEvalCount}
          initialColor="w"
          whiteAnalysis={snapshot.analysis.white}
          whiteTree={snapshot.trees.white}
          onSelectNode={jest.fn()}
        />
      );
    });

    const allSections = renderer.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        (node.props.testID === "openings-tactical-blind-spots-section" ||
          node.props.testID === "openings-positional-blind-spots-section")
    );
    expect(allSections.map((n) => n.props.testID)).toEqual([
      "openings-tactical-blind-spots-section",
      "openings-positional-blind-spots-section"
    ]);

    // Toggle How to study on Active Leaks, Tactical Blind Spots, Positional Blind Spots, Strengths, Watchlist
    for (const key of [
      "activeLeaks",
      "tacticalBlindSpots",
      "positionalBlindSpots",
      "strengths",
      "watchlist"
    ]) {
      await act(async () => {
        renderer.root.findByProps({ testID: `openings-study-guide-toggle-${key}` }).props.onPress();
      });
      expect(renderer.root.findByProps({ testID: `openings-study-guide-${key}` })).toBeTruthy();
    }

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningNodeScreen supports Watch refutation, Spar after best move on Active Leaks, and one-tap Line Drill on Tactical Blind Spots", async () => {
    jest.useFakeTimers();
    try {
      const service = buildSeededService();
      service.upsertImportedGames(
        [
          ...Array.from({ length: 4 }, (_, i) => ({
            id: `tac-eng-a-${i}`,
            platform: "lichess" as const,
            username: "tester",
            userColor: "w" as const,
            playedAt: NOW_ISO,
            timeControl: "300+0",
            timeClass: "blitz" as const,
            rated: true,
            white: { username: "tester", rating: 1450, isAi: false },
            black: { username: "opp", rating: 1450, isAi: false },
            winner: "b" as const,
            termination: "resign" as const,
            opening: "Englund Gambit",
            pgn: `[Result "0-1"]\n\n1. d4 e5 2. dxe5 d6 3. exd6 Bxd6 0-1\n`
          })),
          ...Array.from({ length: 4 }, (_, i) => ({
            id: `tac-eng-b-${i}`,
            platform: "lichess" as const,
            username: "tester",
            userColor: "w" as const,
            playedAt: NOW_ISO,
            timeControl: "300+0",
            timeClass: "blitz" as const,
            rated: true,
            white: { username: "tester", rating: 1450, isAi: false },
            black: { username: "opp", rating: 1450, isAi: false },
            winner: "b" as const,
            termination: "resign" as const,
            opening: "Englund Gambit",
            pgn: `[Result "0-1"]\n\n1. d4 e5 2. dxe5 d6 3. Nc3 dxe5 0-1\n`
          }))
        ],
        NOW_ISO
      );
      service.saveOpeningNodeEval({
        fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6"]),
        depth: 14,
        lines: [
          { move: "g1f3", score: createRepertoireCpScore(310, "w"), pv: ["g1f3", "b8c6"] },
          { move: "e5d6", score: createRepertoireCpScore(20, "w"), pv: ["e5d6", "f8d6"] }
        ],
        updatedAt: NOW_ISO
      });
      const snapshot = service.getOpeningRepertoireSnapshot();
      const evalByFen = new Map(service.listOpeningNodeEvals().map((rec) => [rec.fenKey, rec]));
      const activeLeak = snapshot.analysis.white.activeLeaks[0]!;
      expect(activeLeak.bestUci).toBe("e2e4");
      expect(activeLeak.refutationPvUci?.length).toBeGreaterThan(0);

      const onSparWithMaia = jest.fn();
      const boardFens: string[] = [];
      const CaptureBoard = ({ fen }: { fen: string }) => {
        boardFens.push(fen);
        return null;
      };

      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(
          <OpeningNodeScreen
            analysis={snapshot.analysis.white}
            BoardComponent={CaptureBoard as never}
            color="w"
            evalByFen={evalByFen}
            finding={activeLeak}
            initialFenKey={activeLeak.fenKey}
            tree={snapshot.trees.white}
            onBack={jest.fn()}
            onLaunchArrowDuel={jest.fn()}
            onLaunchLineDrill={jest.fn()}
            onSparWithMaia={onSparWithMaia}
            onToggleReview={jest.fn()}
          />
        );
      });

      // Study tip renders on the diagnostic panel
      expect(renderer.root.findByProps({ testID: "opening-node-study-tip" })).toBeTruthy();

      // Spar with Maia on an Active Leak seeds the board AFTER playing the recommended best move (e4)
      await act(async () => {
        renderer.root.findByProps({ testID: "opening-action-spar-maia" }).props.onPress();
      });
      expect(onSparWithMaia).toHaveBeenCalledTimes(1);
      const sparFen = onSparWithMaia.mock.calls[0]![0].initialFen as string;
      expect(sparFen).not.toBe(activeLeak.fullFen);
      expect(sparFen.split(" ")[1]).toBe("b"); // Black to move after White's best move e2e4!

      // Watch refutation steps through the habitual move + refutation PV on the board
      const fensBeforeWatch = boardFens.length;
      await act(async () => {
        renderer.root.findByProps({ testID: "opening-action-watch-refutation" }).props.onPress();
      });
      expect(renderer.root.findByProps({ testID: "opening-explore-strip" })).toBeTruthy();
      expect(boardFens.length).toBeGreaterThan(fensBeforeWatch);
      await act(async () => {
        jest.advanceTimersByTime(1800);
      });
      expect(boardFens[boardFens.length - 1]).not.toBe(activeLeak.fullFen);

      await act(async () => {
        renderer.unmount();
      });

      // Tactical Blind Spot shows one-tap Line Drill button and invokes onLaunchLineDrill
      const tacticalSpot = snapshot.analysis.white.practicalBlindSpots.find(
        (b) => b.blindSpotKind === "tactical"
      )!;
      expect(tacticalSpot).toBeTruthy();
      const onLaunchLineDrill = jest.fn();
      await act(async () => {
        renderer = TestRenderer.create(
          <OpeningNodeScreen
            analysis={snapshot.analysis.white}
            BoardComponent={CaptureBoard as never}
            color="w"
            evalByFen={evalByFen}
            finding={tacticalSpot}
            initialFenKey={tacticalSpot.fenKey}
            tree={snapshot.trees.white}
            onBack={jest.fn()}
            onLaunchArrowDuel={jest.fn()}
            onLaunchLineDrill={onLaunchLineDrill}
            onSparWithMaia={jest.fn()}
            onToggleReview={jest.fn()}
          />
        );
      });

      await act(async () => {
        renderer.root.findByProps({ testID: "opening-action-line-drill" }).props.onPress();
      });
      expect(onLaunchLineDrill).toHaveBeenCalledWith(tacticalSpot);

      await act(async () => {
        renderer.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test("OpeningsHubView places Blind Spots in the right column on tablet viewports while preserving single-column phone order", async () => {
    const service = buildSeededService();
    const makeBatch = (
      prefix: string,
      movesStr: string,
      losses: number,
      opening: string
    ): ImportedGameDraft[] =>
      Array.from({ length: losses }, (_, i) => ({
        id: `${prefix}-${i}`,
        platform: "lichess" as const,
        username: "tester",
        userColor: "w" as const,
        playedAt: NOW_ISO,
        timeControl: "300+0",
        timeClass: "blitz" as const,
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: "b" as const,
        termination: "resign" as const,
        opening,
        pgn: `[Result "0-1"]\n\n${movesStr} 0-1\n`
      }));

    // Add both Tactical and Positional Blind Spots
    service.upsertImportedGames(
      [
        ...makeBatch("col-englund-a", "1. d4 e5 2. dxe5 d6 3. exd6 Bxd6", 4, "Englund Gambit"),
        ...makeBatch("col-englund-b", "1. d4 e5 2. dxe5 d6 3. Nc3 dxe5", 4, "Englund Gambit"),
        ...makeBatch("col-dutch-bg2", "1. d4 f5 2. g3 Nf6 3. Bg2 e6 4. Nf3 Be7", 4, "Dutch Defense"),
        ...makeBatch("col-dutch-nf3", "1. d4 f5 2. g3 Nf6 3. Nf3 e6 4. Bg2 d5", 4, "Dutch Defense")
      ],
      NOW_ISO
    );
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6"]),
      depth: 14,
      lines: [
        { move: "g1f3", score: createRepertoireCpScore(310, "w"), pv: ["g1f3", "b8c6"] },
        { move: "e5d6", score: createRepertoireCpScore(20, "w"), pv: ["e5d6", "f8d6"] }
      ],
      updatedAt: NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "f5", "g3", "Nf6"]),
      depth: 14,
      lines: [
        { move: "f1g2", score: createRepertoireCpScore(42, "w"), pv: ["f1g2", "e7e6"] },
        { move: "g1f3", score: createRepertoireCpScore(35, "w"), pv: ["g1f3", "e7e6"] }
      ],
      updatedAt: NOW_ISO
    });
    const fullSnapshot = service.getOpeningRepertoireSnapshot();

    const sectionIdsIn = (container: ReactTestInstance): string[] =>
      container
        .findAll(
          (node) =>
            typeof node.type === "string" &&
            typeof node.props.testID === "string" &&
            [
              "openings-active-leaks-section",
              "openings-tactical-blind-spots-section",
              "openings-positional-blind-spots-section",
              "openings-strengths-section",
              "openings-watchlist-section",
              "openings-resolved-section"
            ].includes(node.props.testID)
        )
        .map((node) => node.props.testID as string);

    // 1. iPad two-column with blind spots: Active Leaks + Strengths on left, Blind Spots + Watchlist on right
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <PracticeViewportProvider value={{ width: 1180, height: 820, fontScale: 1 }}>
          <OpeningsHubView
            blackAnalysis={fullSnapshot.analysis.black}
            blackTree={fullSnapshot.trees.black}
            cachedEvalCount={fullSnapshot.cachedEvalCount}
            initialColor="w"
            whiteAnalysis={fullSnapshot.analysis.white}
            whiteTree={fullSnapshot.trees.white}
            onSelectNode={jest.fn()}
          />
        </PracticeViewportProvider>
      );
    });
    expect(sectionIdsIn(findByTestId(renderer.root, "openings-left-column"))).toEqual([
      "openings-active-leaks-section",
      "openings-strengths-section"
    ]);
    expect(sectionIdsIn(findByTestId(renderer.root, "openings-right-column"))).toEqual([
      "openings-tactical-blind-spots-section",
      "openings-positional-blind-spots-section",
      "openings-watchlist-section"
    ]);
    await act(async () => {
      renderer.unmount();
    });

    // 2. iPad two-column without blind spots: Strengths remains in right column to avoid an empty right side
    const withoutBlindSpotsAnalysis = {
      ...fullSnapshot.analysis.white,
      practicalBlindSpots: []
    };
    await act(async () => {
      renderer = TestRenderer.create(
        <PracticeViewportProvider value={{ width: 1180, height: 820, fontScale: 1 }}>
          <OpeningsHubView
            blackAnalysis={fullSnapshot.analysis.black}
            blackTree={fullSnapshot.trees.black}
            cachedEvalCount={fullSnapshot.cachedEvalCount}
            initialColor="w"
            whiteAnalysis={withoutBlindSpotsAnalysis}
            whiteTree={fullSnapshot.trees.white}
            onSelectNode={jest.fn()}
          />
        </PracticeViewportProvider>
      );
    });
    expect(sectionIdsIn(findByTestId(renderer.root, "openings-left-column"))).toEqual([
      "openings-active-leaks-section"
    ]);
    expect(sectionIdsIn(findByTestId(renderer.root, "openings-right-column"))).toEqual([
      "openings-strengths-section",
      "openings-watchlist-section"
    ]);
    await act(async () => {
      renderer.unmount();
    });

    // 3. iPhone single-column keeps weakness-first vertical reading order
    await act(async () => {
      renderer = TestRenderer.create(
        <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
          <OpeningsHubView
            blackAnalysis={fullSnapshot.analysis.black}
            blackTree={fullSnapshot.trees.black}
            cachedEvalCount={fullSnapshot.cachedEvalCount}
            initialColor="w"
            whiteAnalysis={fullSnapshot.analysis.white}
            whiteTree={fullSnapshot.trees.white}
            onSelectNode={jest.fn()}
          />
        </PracticeViewportProvider>
      );
    });
    expect(sectionIdsIn(findByTestId(renderer.root, "openings-single-column"))).toEqual([
      "openings-active-leaks-section",
      "openings-tactical-blind-spots-section",
      "openings-positional-blind-spots-section",
      "openings-strengths-section",
      "openings-watchlist-section"
    ]);
    await act(async () => {
      renderer.unmount();
    });

    // 4. iPad viewport when only one column has content (e.g. Phase-1 Core Strengths only) falls back to full-width single column
    const strengthsOnlyAnalysis = {
      ...fullSnapshot.analysis.white,
      activeLeaks: [],
      practicalBlindSpots: [],
      workingTraps: []
    };
    await act(async () => {
      renderer = TestRenderer.create(
        <PracticeViewportProvider value={{ width: 1180, height: 820, fontScale: 1 }}>
          <OpeningsHubView
            blackAnalysis={fullSnapshot.analysis.black}
            blackTree={fullSnapshot.trees.black}
            cachedEvalCount={fullSnapshot.cachedEvalCount}
            initialColor="w"
            whiteAnalysis={strengthsOnlyAnalysis}
            whiteTree={fullSnapshot.trees.white}
            onSelectNode={jest.fn()}
          />
        </PracticeViewportProvider>
      );
    });
    expect(queryByTestId(renderer.root, "openings-two-column-grid")).toBeNull();
    expect(sectionIdsIn(findByTestId(renderer.root, "openings-single-column"))).toEqual([
      "openings-strengths-section"
    ]);
    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningWinRateBar renders empty track for 0/0/0 and full loss bar for 0/0/1", async () => {
    const { OpeningWinRateBar } = require("../src/components/openings/OpeningWinRateBar.tsx");
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<OpeningWinRateBar draws={0} losses={0} testID="bar-empty" wins={0} />);
    });
    const emptyHostViews = renderer.root.findAll(
      (n) => typeof n.type === "string" && n.props.testID === "bar-empty"
    );
    expect(emptyHostViews.length).toBe(1);
    expect(emptyHostViews[0]!.props.accessibilityLabel).toBe("0W 0D 0L");
    expect(emptyHostViews[0]!.children.length).toBe(0);
    await act(async () => {
      renderer.unmount();
    });

    await act(async () => {
      renderer = TestRenderer.create(<OpeningWinRateBar draws={0} losses={1} testID="bar-loss" wins={0} />);
    });
    const lossHostViews = renderer.root.findAll(
      (n) => typeof n.type === "string" && n.props.testID === "bar-loss"
    );
    expect(lossHostViews.length).toBe(1);
    expect(lossHostViews[0]!.props.accessibilityLabel).toBe("0W 0D 1L");
    expect(lossHostViews[0]!.children.length).toBe(1);
    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningNodeAnalysis upgrades cached depth-13 MultiPV=1 user nodes with needsMultiPv2 and handles dual-role cross-color shared FENs in both orders", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const sharedChess = new Chess();
    sharedChess.move("e4");
    const sharedFullFen = sharedChess.fen();
    const sharedFenKey = normalizeRepertoireFenKey(sharedFullFen);
    const parentChess = new Chess();
    const whiteParentFullFen = parentChess.fen();
    const whiteParentFenKey = normalizeRepertoireFenKey(whiteParentFullFen);

    // Pre-cache sharedFenKey at depth 13, MultiPV=1 (and whiteParent at depth 13, MultiPV=1 with +200cp -> blunder triggers guard band!)
    service.saveOpeningNodeEval({
      fenKey: sharedFenKey,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move: "c7c5", score: createRepertoireCpScore(-100, "b") }],
      updatedAt: NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: whiteParentFenKey,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move: "d2d4", score: createRepertoireCpScore(200, "w") }],
      updatedAt: NOW_ISO
    });

    const analyzedRequests: Array<{ fen: string; depth?: number; multiPv?: number }> = [];
    const fakeEngine: GameReviewEngine = {
      analyze: jest.fn(async (req) => {
        analyzedRequests.push({ fen: req.fen, depth: req.depth, multiPv: req.multiPv });
        const d = req.depth ?? 13;
        const allLines: EngineAnalysisLine[] = [
          { multipv: 1, depth: d, move: "c7c5", score: createRepertoireCpScore(-100, "b"), pv: ["c7c5", "g1f3"] },
          { multipv: 2, depth: d, move: "e7e5", score: createRepertoireCpScore(-40, "b"), pv: ["e7e5", "g1f3"] },
          { multipv: 3, depth: d, move: "e7e6", score: createRepertoireCpScore(-30, "b"), pv: ["e7e6", "d2d4"] }
        ];
        return allLines.slice(0, req.multiPv ?? 1);
      })
    };

    // 1. Standalone user-turn node with needsMultiPv2=true cached at depth-13 width=1 -> MUST upgrade to width=2!
    const userTarget: RepertoireEvalTarget = {
      fenKey: sharedFenKey,
      fullFen: sharedFullFen,
      color: "b",
      ply: 1,
      visits: 6,
      isUserTurn: true,
      priority: 10,
      needsMultiPv2: true
    };
    let latestCtrl!: ReturnType<typeof useOpeningNodeAnalysis>;
    function Harness() {
      latestCtrl = useOpeningNodeAnalysis({
        service,
        engine: fakeEngine,
        policyModel: null,
        useNativePolicyFallback: false
      });
      return null;
    }
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });
    await act(async () => {
      latestCtrl.start([userTarget], 1400, "b");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(analyzedRequests.some((r) => r.fen === sharedFullFen && r.multiPv === 2)).toBe(true);
    expect(service.getOpeningNodeEval(sharedFenKey)?.requestedMultiPv).toBe(2);

    // 2. Dual-role cross-color merge: Black user-turn (needsMultiPv2) + White opponent-turn child (parentFenKeys: [whiteParent])
    // Reset to width=1 and test Black-first order! Previously color stayed "b" so White's guard-band check saw +300cp gain for Black and skipped MultiPV=3!
    analyzedRequests.length = 0;
    service.saveOpeningNodeEval({
      fenKey: sharedFenKey,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move: "c7c5", score: createRepertoireCpScore(-100, "b") }],
      updatedAt: NOW_ISO
    });
    const whiteOppChildTarget: RepertoireEvalTarget = {
      fenKey: sharedFenKey,
      fullFen: sharedFullFen,
      color: "w",
      ply: 1,
      visits: 6,
      isUserTurn: false,
      priority: 10,
      parentFenKeys: [whiteParentFenKey]
    };
    await act(async () => {
      latestCtrl.start([userTarget, whiteOppChildTarget], 1400, "both");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(analyzedRequests.some((r) => r.fen === sharedFullFen && r.multiPv === 3)).toBe(true);
    expect(service.getOpeningNodeEval(sharedFenKey)?.requestedMultiPv).toBe(3);

    // 3. Reverse order (White opp-child first, Black user-turn second) with DELAYED parent arrival ->
    //    transposition sweep must still upgrade to MultiPV=3, and a second start() must be a fixpoint (0 calls)!
    analyzedRequests.length = 0;
    service.clearOpeningNodeEvals();
    const whiteParentTarget: RepertoireEvalTarget = {
      fenKey: whiteParentFenKey,
      fullFen: whiteParentFullFen,
      color: "w",
      ply: 0,
      visits: 6,
      isUserTurn: true,
      priority: 1
    };
    const delayedEngine: GameReviewEngine = {
      analyze: jest.fn(async (req) => {
        analyzedRequests.push({ fen: req.fen, depth: req.depth, multiPv: req.multiPv });
        const d = req.depth ?? 13;
        if (req.fen === whiteParentFullFen) {
          return [{ multipv: 1, depth: d, move: "d2d4", score: createRepertoireCpScore(200, "w"), pv: ["d2d4"] }];
        }
        const allLines: EngineAnalysisLine[] = [
          { multipv: 1, depth: d, move: "c7c5", score: createRepertoireCpScore(-100, "b"), pv: ["c7c5", "g1f3"] },
          { multipv: 2, depth: d, move: "e7e5", score: createRepertoireCpScore(-40, "b"), pv: ["e7e5", "g1f3"] },
          { multipv: 3, depth: d, move: "e7e6", score: createRepertoireCpScore(-30, "b"), pv: ["e7e6", "d2d4"] }
        ];
        return allLines.slice(0, req.multiPv ?? 1);
      })
    };
    await act(async () => {
      renderer.unmount();
    });
    function DelayedHarness() {
      latestCtrl = useOpeningNodeAnalysis({
        service,
        engine: delayedEngine,
        policyModel: null,
        useNativePolicyFallback: false
      });
      return null;
    }
    await act(async () => {
      renderer = TestRenderer.create(<DelayedHarness />);
    });
    await act(async () => {
      // Pass child BEFORE parent so parent is missing on initial child pass and arrives later!
      latestCtrl.start([whiteOppChildTarget, userTarget, whiteParentTarget], 1400, "both");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(service.getOpeningNodeEval(sharedFenKey)?.requestedMultiPv).toBe(3);

    // 4. Cached depth-15 width-1 upgraded to width-2 MUST search at depth 15 (never stamp depth-13 lines as 15)
    //    and second run skips (0 calls)
    analyzedRequests.length = 0;
    service.saveOpeningNodeEval({
      fenKey: sharedFenKey,
      depth: 15,
      requestedMultiPv: 1,
      lines: [{ move: "c7c5", score: createRepertoireCpScore(-100, "b") }],
      updatedAt: NOW_ISO
    });
    await act(async () => {
      latestCtrl.start([userTarget], 1400, "b");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(analyzedRequests).toEqual([
      expect.objectContaining({ fen: sharedFullFen, depth: 15, multiPv: 2 })
    ]);
    expect(service.getOpeningNodeEval(sharedFenKey)?.depth).toBe(15);
    expect(service.getOpeningNodeEval(sharedFenKey)?.requestedMultiPv).toBe(2);
    const callsAfterUpgrade = analyzedRequests.length;
    await act(async () => {
      latestCtrl.start([userTarget], 1400, "b");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(analyzedRequests.length).toBe(callsAfterUpgrade);

    // 5. Service-produced pendingTargets batch preserves a depth-fresh width-1 child (with Maia already fresh)
    //    when its missing parent is pending -> feeding snap.evalCoverage.white.pendingTargets into start()
    //    analyzes the parent and upgrades the child to MultiPV=3!
    analyzedRequests.length = 0;
    service.clearOpeningNodeEvals();
    const batchGames = Array.from({ length: 6 }, (_, i) => ({
      id: `batch-p-${i}`,
      platform: "lichess" as const,
      username: "tester",
      userColor: "w" as const,
      playedAt: `2026-11-${String(10 + i).padStart(2, "0")}T12:00:00.000Z`,
      timeControl: "300+0",
      timeClass: "blitz" as const,
      rated: true,
      white: { username: "tester", rating: 1450, isAi: false },
      black: { username: "opp", rating: 1450, isAi: false },
      winner: "b" as const,
      termination: "resign" as const,
      pgn: `[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 0-1\n`
    }));
    service.upsertImportedGames(batchGames, NOW_ISO);
    const parentBeforeNf3Key = fenKeyAfter(["e4", "e5"]);
    const childAfterNf3Key = fenKeyAfter(["e4", "e5", "Nf3"]);
    const childAfterNf3Full = (() => {
      const c = new Chess();
      c.move("e4");
      c.move("e5");
      c.move("Nf3");
      return c.fen();
    })();
    const parentBeforeNf3Full = (() => {
      const c = new Chess();
      c.move("e4");
      c.move("e5");
      return c.fen();
    })();
    service.saveOpeningNodeEval({
      fenKey: childAfterNf3Key,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move: "b8c6", score: createRepertoireCpScore(-100, "b") }],
      maiaRatingBand: 1400,
      maiaMoveProbabilities: { b8c6: 0.7, g8f6: 0.3 },
      maiaFullLegal: true,
      updatedAt: NOW_ISO
    });
    const serviceSnap = service.getOpeningRepertoireSnapshot();
    const servicePendingBatch = serviceSnap.evalCoverage.white.pendingTargets;
    expect(servicePendingBatch.some((t) => t.fenKey === parentBeforeNf3Key)).toBe(true);
    expect(servicePendingBatch.some((t) => t.fenKey === childAfterNf3Key)).toBe(true);

    const batchEngine: GameReviewEngine = {
      analyze: jest.fn(async (req) => {
        const d = req.depth ?? 13;
        if (req.fen === parentBeforeNf3Full) {
          return [{ multipv: 1, depth: d, move: "g1f3", score: createRepertoireCpScore(200, "w"), pv: ["g1f3"] }];
        }
        if (req.fen === childAfterNf3Full) {
          const lines: EngineAnalysisLine[] = [
            { multipv: 1, depth: d, move: "b8c6", score: createRepertoireCpScore(-100, "b"), pv: ["b8c6"] },
            { multipv: 2, depth: d, move: "g8f6", score: createRepertoireCpScore(-40, "b"), pv: ["g8f6"] },
            { multipv: 3, depth: d, move: "d7d6", score: createRepertoireCpScore(-20, "b"), pv: ["d7d6"] }
          ];
          return lines.slice(0, req.multiPv ?? 1);
        }
        return [{ multipv: 1, depth: d, move: "e2e4", score: createRepertoireCpScore(15, "w"), pv: ["e2e4"] }];
      })
    };
    await act(async () => {
      renderer.unmount();
    });
    function ServiceBatchHarness() {
      latestCtrl = useOpeningNodeAnalysis({
        service,
        engine: batchEngine,
        policyModel: null,
        useNativePolicyFallback: false
      });
      return null;
    }
    await act(async () => {
      renderer = TestRenderer.create(<ServiceBatchHarness />);
    });
    await act(async () => {
      latestCtrl.start(servicePendingBatch, 1400, "w");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(service.getOpeningNodeEval(childAfterNf3Key)?.requestedMultiPv).toBe(3);
    expect(service.getOpeningNodeEval(childAfterNf3Key)?.lines.length).toBe(3);

    // 6. Buffered patch coalescing: Maia completes at T1 and Stockfish completes at T3 BEFORE flush ->
    //    persisted `maiaUpdatedAt` MUST stay T1 while `updatedAt` is T3!
    await act(async () => {
      renderer.unmount();
    });
    const coalescingService = new PracticeService(new MemoryStore());
    let fakeNowMs = Date.parse("2026-12-01T10:00:00.000Z");
    const realToIso = Date.prototype.toISOString;
    const dateNowSpy = jest.spyOn(Date, "now").mockImplementation(() => fakeNowMs);
    const toIsoSpy = jest
      .spyOn(Date.prototype, "toISOString")
      .mockImplementation(() => realToIso.call(new Date(fakeNowMs)));
    try {
      let resolveSf!: (lines: EngineAnalysisLine[]) => void;
      const slowSfEngine: GameReviewEngine = {
        analyze: jest.fn(
          () =>
            new Promise<EngineAnalysisLine[]>((resolve) => {
              resolveSf = resolve;
            })
        )
      };
      const fastMaiaPolicy = {
        id: "fast-maia",
        async scoreMoves(reqs: readonly { fen: string; elos: readonly number[] }[]) {
          return reqs.map((req) => ({
            fen: req.fen,
            byElo: {
              [req.elos[0]!]: {
                probs: { b8c6: 0.65, g8f6: 0.35 }
              }
            }
          }));
        }
      };
      function CoalesceHarness() {
        latestCtrl = useOpeningNodeAnalysis({
          service: coalescingService,
          engine: slowSfEngine,
          policyModel: fastMaiaPolicy as unknown as Parameters<typeof useOpeningNodeAnalysis>[0]["policyModel"],
          useNativePolicyFallback: false
        });
        return null;
      }
      await act(async () => {
        renderer = TestRenderer.create(<CoalesceHarness />);
      });
      const singleOppTarget: RepertoireEvalTarget = {
        fenKey: childAfterNf3Key,
        fullFen: childAfterNf3Full,
        color: "w",
        ply: 3,
        visits: 6,
        isUserTurn: false,
        priority: 10
      };
      await act(async () => {
        latestCtrl.start([singleOppTarget], 1400, "w");
      });
      // Let Maia resolve at T1 (10:00:00.000Z) while Stockfish is still pending (buffered, not flushed yet!)
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(coalescingService.getOpeningNodeEval(childAfterNf3Key)).toBeUndefined();

      // Advance clock by 20ms (under 400ms flush window) to T3 = 10:00:00.020Z, then resolve Stockfish!
      fakeNowMs = Date.parse("2026-12-01T10:00:00.020Z");
      await act(async () => {
        resolveSf([
          { multipv: 1, depth: 13, move: "b8c6", score: createRepertoireCpScore(-20, "b"), pv: ["b8c6"] },
          { multipv: 2, depth: 13, move: "g8f6", score: createRepertoireCpScore(-10, "b"), pv: ["g8f6"] },
          { multipv: 3, depth: 13, move: "d7d6", score: createRepertoireCpScore(0, "b"), pv: ["d7d6"] }
        ]);
        await Promise.resolve();
        await Promise.resolve();
      });
      // Wait for loop end flush
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      const saved = coalescingService.getOpeningNodeEval(childAfterNf3Key);
      expect(saved).toBeDefined();
      expect(saved?.maiaUpdatedAt).toBe("2026-12-01T10:00:00.000Z");
      expect(saved?.updatedAt).toBe("2026-12-01T10:00:00.020Z");
      expect(saved?.lines.length).toBe(3);
    } finally {
      dateNowSpy.mockRestore();
      toIsoSpy.mockRestore();
    }

    await act(async () => {
      renderer.unmount();
    });
  });

  test("OpeningNodeScreen stays fresh on Review toggle/archive while avoiding redundant SQLite scans, snaps Explore transpositions back to tree preserving Back history, and writes back live in-tree engine lines", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const games = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `live-g-${i}`,
        platform: "lichess" as const,
        username: "tester",
        userColor: "w" as const,
        playedAt: `2026-11-${String(10 + i).padStart(2, "0")}T12:00:00.000Z`,
        timeControl: "300+0",
        timeClass: "blitz" as const,
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: "b" as const,
        termination: "resign" as const,
        pgn: `[Result "0-1"]\n\n1. d4 d5 2. Nf3 Nf6 3. c4 e6 0-1\n`
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `live-tr-${i}`,
        platform: "lichess" as const,
        username: "tester",
        userColor: "w" as const,
        playedAt: `2026-11-${String(20 + i).padStart(2, "0")}T12:00:00.000Z`,
        timeControl: "300+0",
        timeClass: "blitz" as const,
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: "w" as const,
        termination: "resign" as const,
        pgn: `[Result "1-0"]\n\n1. d4 d5 2. c4 e6 3. Nf3 Nf6 1-0\n`
      }))
    ];
    service.upsertImportedGames(games, NOW_ISO);
    const snap = service.getOpeningRepertoireSnapshot();
    const targetAfterD4D5Nf3Nf6 = fenKeyAfter(["d4", "d5", "Nf3", "Nf6"]);
    const onLiveEngineAnalyzed = jest.fn();
    const onNodeChange = jest.fn();
    let resolveEngine!: (lines: EngineAnalysisLine[]) => void;
    const liveEngine: GameReviewEngine = {
      analyze: jest.fn(
        () =>
          new Promise<EngineAnalysisLine[]>((resolve) => {
            resolveEngine = resolve;
          })
      )
    };

    let boardOnMove: ((res: Parameters<NonNullable<React.ComponentProps<OpeningNodeBoardComponent>["onMove"]>>[0]) => void) | undefined;
    const MockBoard: OpeningNodeBoardComponent = ({ onMove }) => {
      boardOnMove = onMove;
      return null;
    };
    const emitMove = (from: string, to: string) => {
      boardOnMove?.({ move: { from, to } } as Parameters<NonNullable<typeof boardOnMove>>[0]);
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningNodeScreen
          BoardComponent={MockBoard}
          analysis={snap.analysis.white}
          color="w"
          engine={liveEngine}
          initialFenKey={snap.trees.white.startFenKey}
          tree={snap.trees.white}
          onBack={jest.fn()}
          onLiveEngineAnalyzed={onLiveEngineAnalyzed}
          onNodeChange={onNodeChange}
        />
      );
    });

    // Play off-tree move order 1. Nf3 d5 2. d4 Nf6 -> transposes onto known tree node `1. d4 d5 2. Nf3 Nf6`!
    await act(async () => {
      emitMove("g1", "f3");
    });
    expect(queryByTestId(renderer.root, "opening-explore-strip")).not.toBeNull();
    await act(async () => {
      emitMove("d7", "d5");
    });
    await act(async () => {
      emitMove("d2", "d4");
    });
    await act(async () => {
      emitMove("g8", "f6");
    });
    // Transposed back into known tree node -> Explore strip clears and tree continuation c4 appears!
    expect(queryByTestId(renderer.root, "opening-explore-strip")).toBeNull();
    expect(queryByTestId(renderer.root, "opening-cont-c2c4")).not.toBeNull();

    // Tapping Step Back must undo Nf6 (returning to 2. d4), and one more Step Back lands on 1... d5
    // (proving walked path 1. Nf3 d5 2. d4 was preserved rather than replaced by canonical 1. d4 d5 2. Nf3!).
    const extractText = (node: ReactTestInstance): string =>
      node
        .findAll((child) => String(child.type) === "Text")
        .map((t) => t.children.join(""))
        .join(" ");
    await act(async () => {
      findByTestId(renderer.root, "opening-step-back").props.onPress();
    });
    const crumbLabelsAfter1Back = renderer.root
      .findAll((n) => typeof n.props.testID === "string" && n.props.testID.startsWith("opening-crumb-"))
      .map((n) => extractText(n));
    expect(crumbLabelsAfter1Back[crumbLabelsAfter1Back.length - 1]).toContain("d4");

    await act(async () => {
      findByTestId(renderer.root, "opening-step-back").props.onPress();
    });
    // Stepping back onto off-tree `1. Nf3 d5` MUST restore Explore mode cleanly:
    // Explore strip & Back-to-line appear, header shows "1. Nf3 d5" (not "Start"),
    // and onNodeChange NEVER receives an off-tree fenKey!
    expect(queryByTestId(renderer.root, "opening-explore-strip")).not.toBeNull();
    expect(extractText(renderer.root)).toContain("1. Nf3 d5");
    const offTreeFenAfterNf3D5 = fenKeyAfter(["Nf3", "d5"]);
    for (const call of onNodeChange.mock.calls) {
      expect(call[0]).not.toBe(offTreeFenAfterNf3D5);
      expect(snap.trees.white.nodes[call[0]]).toBeDefined();
    }
    // `1. Nf3 d5` is genuinely NOT in tree.nodes -> toggling live engine must NOT write back!
    await act(async () => {
      findByTestId(renderer.root, "opening-engine-toggle").props.onPress();
    });
    const offTreeResolve = resolveEngine;
    await act(async () => {
      offTreeResolve([
        { multipv: 1, depth: 15, move: "d2d4", score: createRepertoireCpScore(15, "w"), pv: ["d2d4"] }
      ]);
      await Promise.resolve();
    });
    expect(onLiveEngineAnalyzed).not.toHaveBeenCalled();

    // Play 2. d4 then 2... Nf6 to land on targetAfterD4D5Nf3Nf6 (in-tree) -> writes back ACTUAL achieved line depth!
    await act(async () => {
      emitMove("d2", "d4");
    });
    await act(async () => {
      emitMove("g8", "f6");
    });
    const inTreeResolve = resolveEngine;
    await act(async () => {
      inTreeResolve([
        { multipv: 1, depth: 12, move: "c2c4", score: createRepertoireCpScore(35, "w"), pv: ["c2c4", "e7e6"] }
      ]);
      await Promise.resolve();
    });
    expect(onLiveEngineAnalyzed).toHaveBeenCalledTimes(1);
    expect(onLiveEngineAnalyzed).toHaveBeenCalledWith(
      expect.objectContaining({
        fenKey: targetAfterD4D5Nf3Nf6,
        depth: 12,
        multiPv: 3
      })
    );
    // Feeding that depth-12 live write-back into mergeOpeningNodeEvalPatches MUST NOT overwrite existing depth-13 lines!
    service.saveOpeningNodeEval({
      fenKey: targetAfterD4D5Nf3Nf6,
      depth: 13,
      requestedMultiPv: 3,
      lines: [{ move: "c1f4", score: createRepertoireCpScore(40, "w"), pv: ["c1f4"] }],
      updatedAt: NOW_ISO
    });
    const livePayload = onLiveEngineAnalyzed.mock.calls[0]![0];
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey: livePayload.fenKey,
        stockfish: {
          depth: livePayload.depth,
          requestedMultiPv: livePayload.multiPv,
          lines: livePayload.lines
        },
        updatedAt: NOW_ISO
      }
    ]);
    expect(service.getOpeningNodeEval(targetAfterD4D5Nf3Nf6)?.depth).toBe(13);
    expect(service.getOpeningNodeEval(targetAfterD4D5Nf3Nf6)?.lines[0]?.move).toBe("c1f4");

    // Trigger a slow engine request on c4, step back BEFORE it resolves, then resolve the stale promise -> MUST be dropped!
    await act(async () => {
      emitMove("c2", "c4");
    });
    const staleResolve = resolveEngine;
    await act(async () => {
      findByTestId(renderer.root, "opening-step-back").props.onPress();
    });
    await act(async () => {
      staleResolve([
        { multipv: 1, depth: 15, move: "e7e6", score: createRepertoireCpScore(40, "b"), pv: ["e7e6"] }
      ]);
      await Promise.resolve();
    });
    expect(onLiveEngineAnalyzed).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });

    // Mounted OpeningNodeScreen Review toggle freshness + archive fallback with 2 eligible puzzles on same node
    const leakDecisionChess = new Chess();
    for (const san of ["d4", "d5", "Nf3", "Nf6"]) leakDecisionChess.move(san);
    const leakDecisionFen = leakDecisionChess.fen();
    const [duelA] = service.replaceGameUserPuzzles(
      "live-g-0",
      [
        {
          idSeed: "fresh-a",
          ply: 4,
          moveNumber: 3,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: leakDecisionFen,
          solutionMoves: ["c2c4", "e7e6"],
          arrowDuel: {
            bestMove: "c1f4",
            blunderMove: "c2c4",
            bestEvalWhite: 60,
            blunderEvalWhite: -200,
            punishmentLine: ["e7e6"],
            decisionFen: leakDecisionFen
          },
          prevCp: 60,
          cp: -200,
          winChanceSwing: 36,
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 90
        }
      ],
      { playedAt: NOW_ISO, timeClass: "blitz" }
    );
    const [duelB] = service.replaceGameUserPuzzles(
      "live-g-1",
      [
        {
          idSeed: "fresh-b",
          ply: 4,
          moveNumber: 3,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: leakDecisionFen,
          solutionMoves: ["c2c4", "e7e6"],
          arrowDuel: {
            bestMove: "c1f4",
            blunderMove: "c2c4",
            bestEvalWhite: 60,
            blunderEvalWhite: -200,
            punishmentLine: ["e7e6"],
            decisionFen: leakDecisionFen
          },
          prevCp: 60,
          cp: -200,
          winChanceSwing: 36,
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 70
        }
      ],
      { playedAt: NOW_ISO, timeClass: "blitz" }
    );
    const syntheticFinding: RepertoireFinding = {
      id: "w:leak:fresh",
      quadrant: "active_leak" as const,
      color: "w" as const,
      fenKey: targetAfterD4D5Nf3Nf6,
      fullFen: leakDecisionFen,
      canonicalLine: "1. d4 d5 2. Nf3 Nf6",
      ply: 4,
      playedSan: "c4",
      playedUci: "c2c4",
      bestSan: "Bf4",
      bestUci: "c1f4",
      visits: 6,
      moveCount: 6,
      recentVisits: 6,
      recentMoveCount: 6,
      edgeWins: 1,
      edgeDraws: 0,
      edgeLosses: 5,
      effectiveWeight: 5,
      actualScorePct: 16.7,
      smoothedScorePct: 30,
      baselineScorePct: 50,
      scoreDeficitPct: 20,
      responseEntropy: 0,
      topMoveShare: 1,
      isAbandoned: false,
      isResolved: false,
      evalVerified: true,
      priorityScore: 50,
      foldedChildCount: 0,
      foldedChildLines: [],
      sampleGameIds: ["live-g-0"]
    };
    const launchedIds: string[] = [];
    let forceTick!: () => void;
    function ReviewFreshnessHost() {
      const [, setTick] = React.useState(0);
      forceTick = () => setTick((v) => v + 1);
      const resolveNodePuzzle = React.useCallback(
        (f: RepertoireFinding) =>
          service.findGamePuzzleForOpeningNode({
            color: f.color,
            fenKey: f.fenKey,
            ...(f.playedUci ? { playedUci: f.playedUci } : {})
          }),
        []
      );
      const isFindingInReview = React.useCallback(
        (f: RepertoireFinding) => {
          const m = resolveNodePuzzle(f);
          return Boolean(m && service.getReviewQueueState(userPuzzleReviewContextFor(m)));
        },
        [resolveNodePuzzle]
      );
      return (
        <OpeningNodeScreen
          BoardComponent={MockBoard}
          analysis={snap.analysis.white}
          color="w"
          finding={syntheticFinding}
          initialFenKey={targetAfterD4D5Nf3Nf6}
          isFindingInReview={isFindingInReview}
          resolveNodePuzzle={resolveNodePuzzle}
          tree={snap.trees.white}
          onBack={jest.fn()}
          onLaunchArrowDuel={(f) => {
            const m = resolveNodePuzzle(f);
            if (m) launchedIds.push(m.id);
          }}
          onToggleReview={(f) => {
            const m = resolveNodePuzzle(f);
            if (!m) return;
            const ctx = userPuzzleReviewContextFor(m);
            if (service.getReviewQueueState(ctx)) service.removeReview(ctx);
            else service.enrollReview(ctx);
            setTick((v) => v + 1);
          }}
        />
      );
    }
    await act(async () => {
      renderer = TestRenderer.create(<ReviewFreshnessHost />);
    });
    expect(extractText(findByTestId(renderer.root, "opening-action-review"))).toContain("Add to Review");
    await act(async () => {
      findByTestId(renderer.root, "opening-action-arrow-duel").props.onPress();
    });
    expect(launchedIds[0]).toBe(duelA!.id);
    // Toggle Review while mounted -> button immediately flips to In Review!
    await act(async () => {
      findByTestId(renderer.root, "opening-action-review").props.onPress();
    });
    expect(extractText(findByTestId(renderer.root, "opening-action-review"))).toContain("In Review");
    // Archive duelA while mounted -> falls back immediately to duelB (not in review)!
    service.archiveUserPuzzle(duelA!.id, true);
    await act(async () => {
      forceTick();
    });
    expect(extractText(findByTestId(renderer.root, "opening-action-review"))).toContain("Add to Review");
    await act(async () => {
      findByTestId(renderer.root, "opening-action-arrow-duel").props.onPress();
    });
    expect(launchedIds[1]).toBe(duelB!.id);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("useOpeningRepertoireController surfaces non-abort load errors with retry and ignores stale cohort errors", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const { useOpeningRepertoireController } = require("../src/components/openings/useOpeningRepertoireController.tsx");

    let callCount = 0;
    const deferreds: Array<{
      resolve: (snap: ReturnType<PracticeService["getOpeningRepertoireSnapshot"]>) => void;
      reject: (err: Error) => void;
    }> = [];
    jest.spyOn(service, "peekInMemoryOpeningRepertoireSnapshot").mockReturnValue(null);
    jest.spyOn(service, "getOpeningRepertoireSnapshotAsync").mockImplementation(() => {
      callCount += 1;
      return new Promise((resolve, reject) => {
        deferreds.push({ resolve, reject });
      });
    });

    let ctrl!: ReturnType<typeof useOpeningRepertoireController>;
    function Harness() {
      ctrl = useOpeningRepertoireController({
        service,
        isGamesTab: true,
        currentTimeMs: () => Date.parse(NOW_ISO),
        onReviewMutated: jest.fn()
      });
      return null;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<Harness />);
    });
    await act(async () => {
      ctrl.setGamesHubView("openings");
    });
    expect(callCount).toBe(1);
    expect(ctrl.openingSnapshotLoading).toBe(true);

    // Switch cohort to blitz (call 2), then reject stale cohort A (call 1) -> must NOT set error!
    await act(async () => {
      ctrl.handleOpeningCohortFilterChange({ excludeBotGames: true, timeClasses: ["blitz"] });
    });
    expect(callCount).toBe(2);
    await act(async () => {
      deferreds[0]!.reject(new Error("stale cohort A boom"));
      await Promise.resolve();
    });
    expect(ctrl.openingLoadError).toBeNull();
    expect(ctrl.openingSnapshotLoading).toBe(true);

    // Reject active cohort B (call 2) -> loading MUST stop and error MUST appear!
    await act(async () => {
      deferreds[1]!.reject(new Error("SQLite read failure"));
      await Promise.resolve();
    });
    expect(ctrl.openingSnapshotLoading).toBe(false);
    expect(ctrl.openingLoadError).toBeTruthy();

    // Retry -> triggers call 3 and recovers cleanly!
    await act(async () => {
      ctrl.retryOpeningLoad();
    });
    expect(callCount).toBe(3);
    expect(ctrl.openingLoadError).toBeNull();
    await act(async () => {
      deferreds[2]!.resolve(service.getOpeningRepertoireSnapshot());
      await Promise.resolve();
    });
    expect(ctrl.openingSnapshotLoading).toBe(false);
    expect(ctrl.openingSnapshot).not.toBeNull();

    // Also verify inspector hydration failure when opening a node while only summary cache exists:
    // requireFullTrees=true fails -> error surfaces, retryOpeningLoad retries with requireFullTrees=true!
    const summaryOnlySnap = {
      ...service.getOpeningRepertoireSnapshot(),
      treesLoaded: false
    };
    const mockAsync = service.getOpeningRepertoireSnapshotAsync as jest.Mock;
    mockAsync.mockClear();
    deferreds.length = 0;
    (service.peekInMemoryOpeningRepertoireSnapshot as jest.Mock).mockReturnValue(summaryOnlySnap);
    // Bump revision so exactAsyncSnapshot doesn't serve the earlier full-tree entry
    await act(async () => {
      ctrl.bumpOpeningRevision();
      ctrl.openOpeningNode("w", fenKeyAfter([]));
    });
    expect(mockAsync).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      13,
      expect.anything(),
      expect.any(Function),
      expect.any(Boolean),
      { requireFullTrees: true }
    );
    await act(async () => {
      deferreds[0]!.reject(new Error("Full tree hydration failed"));
      await Promise.resolve();
    });
    expect(ctrl.openingLoadError).toContain("Full tree hydration failed");
    expect(ctrl.openingSnapshotLoading).toBe(false);
    expect(ctrl.activeOpeningTree).toBeNull();

    await act(async () => {
      ctrl.retryOpeningLoad();
    });
    expect(mockAsync).toHaveBeenCalledTimes(2);
    await act(async () => {
      deferreds[1]!.resolve({ ...summaryOnlySnap, treesLoaded: true });
      await Promise.resolve();
    });
    expect(ctrl.openingLoadError).toBeNull();
    expect(ctrl.activeOpeningTree).not.toBeNull();

    // Verify dedicated loadError copy exists across all 9 locales and does not reuse engine error copy
    const localeCodes = ["en", "de", "es", "fr", "id", "ja", "ko", "pt-BR", "ru", "uk", "zh-Hans", "zh-Hant"] as const;
    for (const code of localeCodes) {
      const mod = require(`../src/i18n/locales/${code}.ts`);
      const dict = mod.default ?? Object.values(mod)[0];
      expect(typeof dict["openings.loadError"]).toBe("string");
      expect(dict["openings.loadError"].length).toBeGreaterThan(0);
      expect(dict["openings.loadError"]).not.toBe(dict["openings.progress.error"]);
    }

    await act(async () => {
      renderer.unmount();
    });

    // Verify GamesHubScreen displays the refresh error + Retry alongside a retained same-cohort snapshot!
    const { GamesHubScreen } = require("../src/components/games/GamesHubScreen.tsx");
    const hubService = new PracticeService(new MemoryStore());
    hubService.upsertImportedGames(
      [
        {
          id: "hub-err-g1",
          platform: "lichess",
          username: "tester",
          userColor: "w",
          playedAt: NOW_ISO,
          timeControl: "300+0",
          timeClass: "blitz",
          rated: true,
          white: { username: "tester", rating: 1450, isAi: false },
          black: { username: "opp", rating: 1450, isAi: false },
          winner: "w",
          termination: "resign",
          pgn: `[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n`
        }
      ],
      NOW_ISO
    );
    const onRetryOpeningLoad = jest.fn();
    const retainedSnap = hubService.getOpeningRepertoireSnapshot();
    let hubRenderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      hubRenderer = TestRenderer.create(
        <GamesHubScreen
          hubView="openings"
          openingLoadError="SQLite refresh failed"
          openingSnapshot={retainedSnap}
          service={hubService}
          onOpenGameReview={jest.fn()}
          onOpenOpeningNode={jest.fn()}
          onRetryOpeningLoad={onRetryOpeningLoad}
        />
      );
    });
    expect(queryByTestId(hubRenderer.root, "openings-load-error")).not.toBeNull();
    expect(queryByTestId(hubRenderer.root, "openings-hub-view")).not.toBeNull();
    await act(async () => {
      findByTestId(hubRenderer.root, "openings-load-retry").props.onPress();
    });
    expect(onRetryOpeningLoad).toHaveBeenCalledTimes(1);
    await act(async () => {
      hubRenderer.unmount();
    });
  });

  test("Phase 2 UI: OpeningNodeDiagnosticPanel renders honest punishment badges (observed, small-sample + Maia est, Maia-only) and suppresses Best/Line Drill when alreadyPlaysBestMove", async () => {
    const chess = new Chess();
    chess.move("e4");
    chess.move("e5");
    chess.move("Nf3");
    chess.move("Nc6");
    const fullFen = chess.fen();
    const fenKey = normalizeRepertoireFenKey(fullFen);

    const tree: OpeningRepertoireTree = {
      color: "w",
      startFenKey: fenKey,
      totalGames: 12,
      recentGames: 12,
      olderGames: 0,
      baselineScorePct: 50,
      weightedBaselineScorePct: 50,
      referenceTimestampMs: NOW_MS,
      nodes: {
        [fenKey]: {
          fenKey,
          fullFen,
          turn: "w",
          isUserTurn: true,
          minPly: 4,
          avgPly: 4,
          canonicalLine: "1. e4 e5 2. Nf3 Nc6",
          visits: 12,
          wins: 6,
          draws: 0,
          losses: 6,
          scorePct: 50,
          weightedVisits: 12,
          weightedScorePct: 50,
          recentVisits: 12,
          recentWins: 6,
          recentDraws: 0,
          recentLosses: 6,
          recentScorePct: 50,
          olderVisits: 0,
          topMoveShare: 0.8,
          responseEntropy: 0.4,
          moves: [],
          gameIds: [],
          lossSampleGameIds: [],
          winSampleGameIds: []
        }
      }
    };

    const baseFinding: RepertoireFinding = {
      id: `leak:w:${fenKey}:f3e5`,
      color: "w",
      quadrant: "active_leak",
      fenKey,
      fullFen,
      ply: 4,
      canonicalLine: "1. e4 e5 2. Nf3 Nc6",
      playedUci: "f3e5",
      playedSan: "Nxe5",
      bestUci: "f1c4",
      bestSan: "Bc4",
      visits: 12,
      moveCount: 6,
      recentVisits: 12,
      recentMoveCount: 6,
      edgeWins: 1,
      edgeDraws: 1,
      edgeLosses: 4,
      effectiveWeight: 6,
      actualScorePct: 25,
      smoothedScorePct: 30,
      baselineScorePct: 50,
      scoreDeficitPct: 25,
      responseEntropy: 0.4,
      topMoveShare: 0.8,
      isAbandoned: false,
      isResolved: false,
      evalVerified: true,
      priorityScore: 15,
      foldedChildCount: 0,
      foldedChildLines: [],
      observedPunishedCount: 1,
      observedEvaluatedReplyCount: 6,
      maiaPunishProb: 0.72,
      effectivePunishProb: 0.42,
      sampleGameIds: []
    };

    const renderNode = async (finding: RepertoireFinding, resolveNodePuzzle?: () => unknown) => {
      let r!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        r = TestRenderer.create(
          <OpeningNodeScreen
            BoardComponent={StubBoard}
            color="w"
            finding={finding}
            initialFenKey={fenKey}
            {...(resolveNodePuzzle ? { resolveNodePuzzle: resolveNodePuzzle as never } : {})}
            tree={tree}
            onBack={jest.fn()}
            onLaunchArrowDuel={jest.fn()}
            onLaunchLineDrill={jest.fn()}
            onSparWithMaia={jest.fn()}
            onToggleReview={jest.fn()}
          />
        );
      });
      return r;
    };

    // 1. Observed count >= 4: shows "Punished 1/6" with neutral tone (1/6 = 17% < 35%) and NO Maia estimate pill
    let r = await renderNode(baseFinding);
    const obsBadge16 = findByTestId(r.root, "opening-punish-observed");
    expect(collectText(obsBadge16)).toContain("Punished 1/6");
    expect(obsBadge16.props.tone ?? "neutral").toBe("neutral");
    expect(queryByTestId(r.root, "opening-punish-est-short")).toBeNull();
    expect(queryByTestId(r.root, "opening-punish-est")).toBeNull();
    await act(async () => {
      r.unmount();
    });

    // 1b. Observed count >= 4 with high observed punishment (4/6 >= 35%) uses negative tone
    r = await renderNode({
      ...baseFinding,
      observedPunishedCount: 4,
      observedEvaluatedReplyCount: 6
    });
    const obsBadge46 = findByTestId(r.root, "opening-punish-observed");
    expect(collectText(obsBadge46)).toContain("Punished 4/6");
    expect(obsBadge46.parent?.props?.tone ?? obsBadge46.props.tone).toBe("negative");
    await act(async () => {
      r.unmount();
    });

    // 2. Small observed sample (< 4) with high Maia estimate: "Punished 0/2" MUST stay neutral (never red from estimate!), alongside "~72% est."
    r = await renderNode({
      ...baseFinding,
      observedPunishedCount: 0,
      observedEvaluatedReplyCount: 2,
      maiaPunishProb: 0.72,
      effectivePunishProb: 0.42
    });
    const obsBadge02 = findByTestId(r.root, "opening-punish-observed");
    expect(collectText(obsBadge02)).toContain("Punished 0/2");
    expect(obsBadge02.parent?.props?.tone ?? obsBadge02.props.tone).toBe("neutral");
    expect(collectText(findByTestId(r.root, "opening-punish-est-short"))).toContain("~72% est.");
    await act(async () => {
      r.unmount();
    });

    // 3. Zero observed replies with Maia: shows "~72% est. punished"
    r = await renderNode({
      ...baseFinding,
      observedPunishedCount: 0,
      observedEvaluatedReplyCount: 0,
      maiaPunishProb: 0.72
    });
    expect(queryByTestId(r.root, "opening-punish-observed")).toBeNull();
    expect(collectText(findByTestId(r.root, "opening-punish-est"))).toContain("~72% est. punished");
    await act(async () => {
      r.unmount();
    });

    // 4. alreadyPlaysBestMove hides "Best <move>" badge AND hides Line Drill even when resolveNodePuzzle returns a stored line puzzle!
    const alreadyBestFinding: RepertoireFinding = {
      id: `blind:w:${fenKey}`,
      color: "w",
      quadrant: "practical_blind_spot",
      blindSpotKind: "positional",
      alreadyPlaysBestMove: true,
      fenKey,
      fullFen,
      ply: 4,
      canonicalLine: "1. e4 e5 2. Nf3 Nc6",
      bestUci: "f1c4",
      bestSan: "Bc4",
      visits: 8,
      moveCount: 8,
      recentVisits: 8,
      recentMoveCount: 8,
      edgeWins: 2,
      edgeDraws: 0,
      edgeLosses: 6,
      effectiveWeight: 8,
      actualScorePct: 25,
      smoothedScorePct: 30,
      baselineScorePct: 50,
      scoreDeficitPct: 25,
      responseEntropy: 0.2,
      topMoveShare: 0.9,
      isAbandoned: false,
      isResolved: false,
      evalVerified: true,
      priorityScore: 12,
      foldedChildCount: 0,
      foldedChildLines: [],
      sampleGameIds: []
    };
    r = await renderNode(alreadyBestFinding, () => ({
      id: "ug_line_1",
      puzzleKind: "line"
    }));
    const summaryText = collectText(findByTestId(r.root, "opening-diagnostic-summary"));
    expect(summaryText).not.toContain("Best Bc4");
    expect(collectText(findByTestId(r.root, "opening-node-study-tip")).join(" ")).toContain(
      "You already find the critical move"
    );
    expect(queryByTestId(r.root, "opening-action-line-drill")).toBeNull();
    expect(queryByTestId(r.root, "opening-action-review")).toBeNull();
    expect(queryByTestId(r.root, "opening-action-spar-maia")).not.toBeNull();
    await act(async () => {
      r.unmount();
    });
  });

  test("Phase 2 UI: mounted OpeningNodeScreen Keep -> Dismiss -> Restore re-resolves live by exact (fenKey, moveUci) even with sibling move at same FEN", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const games: ImportedGameDraft[] = [];
    for (let i = 0; i < 10; i += 1) {
      games.push({
        id: `live-base-${i}`,
        platform: "lichess",
        username: "tester",
        userColor: "w",
        playedAt: new Date(NOW_MS - (20 + i) * 86400000).toISOString(),
        timeControl: "300+0",
        timeClass: "blitz",
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: i < 7 ? "w" : "b",
        termination: "resign",
        pgn: `[Result "${i < 7 ? "1-0" : "0-1"}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 ${i < 7 ? "1-0" : "0-1"}\n`
      });
    }
    for (let i = 0; i < 4; i += 1) {
      games.push({
        id: `live-leak-a-${i}`,
        platform: "lichess",
        username: "tester",
        userColor: "w",
        playedAt: new Date(NOW_MS - (5 + i) * 86400000).toISOString(),
        timeControl: "300+0",
        timeClass: "blitz",
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: "b",
        termination: "resign",
        pgn: `[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Nxe5 Nxe5 4. d4 Ng6 0-1\n`
      });
      games.push({
        id: `live-leak-b-${i}`,
        platform: "lichess",
        username: "tester",
        userColor: "w",
        playedAt: new Date(NOW_MS - (1 + i) * 86400000).toISOString(),
        timeControl: "300+0",
        timeClass: "blitz",
        rated: true,
        white: { username: "tester", rating: 1450, isAi: false },
        black: { username: "opp", rating: 1450, isAi: false },
        winner: "b",
        termination: "resign",
        pgn: `[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Ba6 bxa6 4. d4 exd4 0-1\n`
      });
    }
    service.upsertImportedGames(games, NOW_ISO);

    const fenOf = (sans: string[]) => {
      const c = new Chess();
      for (const s of sans) c.move(s);
      return normalizeRepertoireFenKey(c.fen());
    };
    const parentFen = fenOf(["e4", "e5", "Nf3", "Nc6"]);
    service.saveOpeningNodeEval({
      fenKey: parentFen,
      depth: 15,
      requestedMultiPv: 3,
      lines: [
        { move: "f1c4", score: createRepertoireCpScore(35, "w"), pv: ["f1c4", "f8c5"] },
        { move: "f1b5", score: createRepertoireCpScore(30, "w"), pv: ["f1b5", "a7a6"] }
      ],
      updatedAt: NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenOf(["e4", "e5", "Nf3", "Nc6", "Nxe5"]),
      depth: 15,
      requestedMultiPv: 3,
      lines: [{ move: "c6e5", score: createRepertoireCpScore(-260, "b"), pv: ["c6e5", "d2d4"] }],
      maiaRatingBand: 1400,
      maiaMoveProbabilities: { c6e5: 0.9 },
      maiaFullLegal: true,
      updatedAt: NOW_ISO
    });
    service.saveOpeningNodeEval({
      fenKey: fenOf(["e4", "e5", "Nf3", "Nc6", "Ba6"]),
      depth: 15,
      requestedMultiPv: 3,
      lines: [{ move: "b7a6", score: createRepertoireCpScore(-280, "b"), pv: ["b7a6", "d2d4"] }],
      maiaRatingBand: 1400,
      maiaMoveProbabilities: { b7a6: 0.92 },
      maiaFullLegal: true,
      updatedAt: NOW_ISO
    });

    const initialSnap = service.getOpeningRepertoireSnapshot();
    const nxe5Finding = initialSnap.analysis.white.activeLeaks.find((f) => f.playedUci === "f3e5");
    expect(nxe5Finding).toBeDefined();

    const LiveHost = () => {
      const [rev, setRev] = React.useState(0);
      const snap = React.useMemo(() => {
        void rev;
        return service.getOpeningRepertoireSnapshot();
      }, [rev]);
      return (
        <OpeningNodeScreen
          analysis={snap.analysis.white}
          BoardComponent={StubBoard}
          color="w"
          finding={nxe5Finding}
          initialFenKey={parentFen}
          tree={snap.trees.white}
          onBack={jest.fn()}
          onLaunchArrowDuel={jest.fn()}
          onSparWithMaia={jest.fn()}
          onToggleReview={jest.fn()}
          onTriageFinding={(params) => {
            service.setOpeningTriageDecision(params);
            setRev((n) => n + 1);
          }}
        />
      );
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<LiveHost />);
    });

    // Initially Active Leak for Nxe5 with Arrow Duel & Keep as weapon
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Active Leak");
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Played Nxe5");
    expect(queryByTestId(renderer.root, "opening-action-arrow-duel")).not.toBeNull();

    // Tap Keep as weapon -> stays on Nxe5 (doesn't jump to sibling Ba6!), shows Kept Weapon, hides Arrow Duel
    await act(async () => {
      findByTestId(renderer.root, "opening-action-keep-weapon").props.onPress();
    });
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Kept Weapon");
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Played Nxe5");
    expect(queryByTestId(renderer.root, "opening-action-arrow-duel")).toBeNull();
    expect(queryByTestId(renderer.root, "opening-action-review")).toBeNull();

    // Tap Dismiss -> stays on Nxe5, shows Dismissed + Restore
    await act(async () => {
      findByTestId(renderer.root, "opening-action-dismiss").props.onPress();
    });
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Dismissed");
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Played Nxe5");
    expect(queryByTestId(renderer.root, "opening-action-restore-triage")).not.toBeNull();

    // Tap Restore -> back to Active Leak with Arrow Duel restored!
    await act(async () => {
      findByTestId(renderer.root, "opening-action-restore-triage").props.onPress();
    });
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Active Leak");
    expect(collectText(findByTestId(renderer.root, "opening-diagnostic-summary"))).toContain("Played Nxe5");
    expect(queryByTestId(renderer.root, "opening-action-arrow-duel")).not.toBeNull();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("Phase 2 UI: OpeningsHubView renders tappable Drift chips, Kept Weapon cue, and collapsed Dismissed section with vanished-decision Restore + 9-locale parity", async () => {
    const startFen = normalizeRepertoireFenKey(new Chess().fen());
    const afterE4 = new Chess();
    afterE4.move("e4");
    const afterE4Key = normalizeRepertoireFenKey(afterE4.fen());
    const emptyTree: OpeningRepertoireTree = {
      color: "w",
      startFenKey: startFen,
      totalGames: 15,
      recentGames: 10,
      olderGames: 5,
      baselineScorePct: 55,
      weightedBaselineScorePct: 55,
      referenceTimestampMs: NOW_MS,
      nodes: {}
    };
    const whiteAnalysis: ColorRepertoireAnalysis = {
      color: "w",
      totalGames: 15,
      recentGames: 10,
      baselineScorePct: 55,
      weightedBaselineScorePct: 55,
      mainLines: [],
      activeLeaks: [],
      workingTraps: [
        {
          id: `trap:w:${afterE4Key}:d1h5`,
          color: "w",
          quadrant: "working_trap",
          weaponKind: "practical_weapon",
          keptAsWeapon: true,
          fenKey: afterE4Key,
          fullFen: afterE4.fen(),
          ply: 2,
          canonicalLine: "1. e4 e5",
          playedUci: "d1h5",
          playedSan: "Qh5",
          bestUci: "g1f3",
          bestSan: "Nf3",
          visits: 10,
          moveCount: 6,
          recentVisits: 10,
          recentMoveCount: 6,
          edgeWins: 4,
          edgeDraws: 1,
          edgeLosses: 1,
          effectiveWeight: 6,
          actualScorePct: 70,
          smoothedScorePct: 68,
          baselineScorePct: 55,
          scoreDeficitPct: -15,
          responseEntropy: 0.5,
          topMoveShare: 0.6,
          isAbandoned: false,
          isResolved: false,
          evalVerified: true,
          priorityScore: 5,
          foldedChildCount: 0,
          foldedChildLines: [],
          sampleGameIds: []
        }
      ],
      practicalBlindSpots: [],
      coreStrengths: [],
      resolvedHabits: [],
      dismissedFindings: [
        {
          id: `leak:w:${afterE4Key}:f2f4`,
          color: "w",
          quadrant: "active_leak",
          dismissedFromQuadrant: "active_leak",
          fenKey: afterE4Key,
          fullFen: afterE4.fen(),
          ply: 2,
          canonicalLine: "1. e4 e5",
          playedUci: "f2f4",
          playedSan: "f4",
          visits: 10,
          moveCount: 5,
          recentVisits: 10,
          recentMoveCount: 5,
          edgeWins: 1,
          edgeDraws: 0,
          edgeLosses: 4,
          effectiveWeight: 5,
          actualScorePct: 20,
          smoothedScorePct: 25,
          baselineScorePct: 55,
          scoreDeficitPct: 35,
          responseEntropy: 0.5,
          topMoveShare: 0.5,
          isAbandoned: false,
          isResolved: false,
          evalVerified: true,
          priorityScore: 8,
          foldedChildCount: 0,
          foldedChildLines: [],
          sampleGameIds: []
        }
      ],
      habitClusters: [],
      drift: [
        {
          fenKey: startFen,
          canonicalLine: "(start)",
          ply: 0,
          olderVisits: 5,
          recentVisits: 10,
          previousTopMoveSan: "d4",
          previousTopSharePct: 70,
          currentTopMoveSan: "e4",
          currentTopSharePct: 80,
          shiftMagnitude: 0.65,
          currentScorePct: 62,
          previousScorePct: 50
        },
        {
          fenKey: afterE4Key,
          canonicalLine: "1. e4",
          ply: 1,
          olderVisits: 5,
          recentVisits: 10,
          previousTopMoveSan: "Nc3",
          previousTopSharePct: 60,
          currentTopMoveSan: "Nf3",
          currentTopSharePct: 75,
          shiftMagnitude: 0.55,
          currentScorePct: 58,
          previousScorePct: 50
        }
      ],
      reinforcementActions: [],
      evalTargets: [],
      totalEvalCandidates: 0
    };
    const onSelectNode = jest.fn();
    const onRestoreTriage = jest.fn();
    const vanishedFen = "8/8/8/8/8/8/8/4K2k w - -";

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningsHubView
          blackAnalysis={{ ...whiteAnalysis, color: "b" }}
          blackTree={{ ...emptyTree, color: "b" }}
          cachedEvalCount={0}
          initialColor="w"
          persistedUiState={{
            watchlistOpen: true,
            resolvedOpen: false,
            dismissedOpen: false,
            showAllLeaks: false,
            showAllBlindSpots: false
          }}
          triageDecisions={[
            {
              decisionKey: `w|${vanishedFen}|e1d1`,
              color: "w",
              fenKey: vanishedFen,
              moveUci: "e1d1",
              status: "dismissed",
              updatedAt: NOW_ISO
            }
          ]}
          whiteAnalysis={whiteAnalysis}
          whiteTree={emptyTree}
          onRestoreTriage={onRestoreTriage}
          onSelectNode={onSelectNode}
        />
      );
    });

    // 1. Tappable Drift chips: root ply-0 opens startFenKey, non-root opens item.fenKey
    await act(async () => {
      findByTestId(renderer.root, "openings-drift-chip-0").props.onPress();
      findByTestId(renderer.root, "openings-drift-chip-1").props.onPress();
    });
    expect(onSelectNode).toHaveBeenNthCalledWith(1, { color: "w", fenKey: startFen });
    expect(onSelectNode).toHaveBeenNthCalledWith(2, { color: "w", fenKey: afterE4Key });

    // 2. Watchlist row shows Kept Weapon cue
    expect(collectText(findByTestId(renderer.root, "openings-watchlist-content")).join(" ")).toContain(
      "Kept Weapon"
    );

    // 3. Collapsed Dismissed (2) section (1 live + 1 vanished) expands and restores both
    expect(collectText(findByTestId(renderer.root, "openings-dismissed-toggle"))).toContain(
      "Dismissed (2)"
    );
    await act(async () => {
      findByTestId(renderer.root, "openings-dismissed-toggle").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, `openings-dismissed-restore-${afterE4Key}-f2f4`).props.onPress();
      findByTestId(renderer.root, `openings-dismissed-restore-${vanishedFen}-e1d1`).props.onPress();
    });
    expect(onRestoreTriage).toHaveBeenNthCalledWith(1, {
      color: "w",
      fenKey: afterE4Key,
      moveUci: "f2f4"
    });
    expect(onRestoreTriage).toHaveBeenNthCalledWith(2, {
      color: "w",
      fenKey: vanishedFen,
      moveUci: "e1d1"
    });

    // 4. 9-locale parity check for all Phase 2 keys
    const phase2Keys = [
      "openings.metric.punishedObserved",
      "openings.metric.punishedEst",
      "openings.metric.punishedEstShort",
      "openings.action.keepWeapon",
      "openings.action.dismiss",
      "openings.action.restore",
      "openings.quadrant.practicalWeapon",
      "openings.quadrant.keptWeapon",
      "openings.quadrant.dismissed",
      "openings.section.dismissed",
      "openings.studyGuide.alreadyPlaysBest",
      "openings.dismissed.vanishedLine"
    ];
    for (const code of ["en", "de", "es", "fr", "id", "ja", "ko", "pt-BR", "ru", "uk", "zh-Hans", "zh-Hant"]) {
      const mod = require(`../src/i18n/locales/${code}.ts`);
      const dict = mod.default ?? Object.values(mod)[0];
      for (const key of phase2Keys) {
        expect(typeof dict[key]).toBe("string");
        expect(dict[key].length).toBeGreaterThan(0);
      }
    }

    await act(async () => {
      renderer.unmount();
    });
  });

  test("Phase 2 Panel UI regressions: exact finding ID selection when Core Strength shares (fenKey, moveUci) with weapon/dismissed, vanished kept weapon Restore with SAN label, and 0 SQLite triage scans on eval-only refresh", async () => {
    const chess = new Chess();
    chess.move("e4");
    chess.move("e5");
    chess.move("Nf3");
    chess.move("Nc6");
    const fullFen = chess.fen();
    const fenKey = normalizeRepertoireFenKey(fullFen);
    const tree: OpeningRepertoireTree = {
      color: "w",
      startFenKey: fenKey,
      totalGames: 15,
      recentGames: 15,
      olderGames: 0,
      baselineScorePct: 50,
      weightedBaselineScorePct: 50,
      referenceTimestampMs: NOW_MS,
      nodes: {
        [fenKey]: {
          fenKey,
          fullFen,
          turn: "w",
          isUserTurn: true,
          minPly: 4,
          avgPly: 4,
          canonicalLine: "1. e4 e5 2. Nf3 Nc6",
          topOpeningName: "King's Knight Opening",
          visits: 15,
          wins: 12,
          draws: 0,
          losses: 3,
          scorePct: 80,
          weightedVisits: 15,
          weightedScorePct: 80,
          recentVisits: 15,
          recentWins: 12,
          recentDraws: 0,
          recentLosses: 3,
          recentScorePct: 80,
          olderVisits: 0,
          topMoveShare: 0.85,
          responseEntropy: 0.3,
          moves: [
            {
              san: "Nxe5",
              uci: "f3e5",
              toFenKey: "after",
              toFullFen: fullFen,
              count: 13,
              recentCount: 13,
              olderCount: 0,
              last5Count: 5,
              last10Count: 10,
              consecutiveCleanVisits: 0,
              weightedCount: 13,
              wins: 11,
              draws: 0,
              losses: 2,
              recentWins: 11,
              recentDraws: 0,
              recentLosses: 2,
              weightedScoreSum: 11,
              scorePct: 84.6,
              recentScorePct: 84.6,
              weightedScorePct: 84.6,
              sampleGameIds: [],
              gameIds: []
            }
          ],
          gameIds: [],
          lossSampleGameIds: [],
          winSampleGameIds: []
        }
      }
    };
    const sharedBase = {
      color: "w" as const,
      fenKey,
      fullFen,
      ply: 4,
      canonicalLine: "1. e4 e5 2. Nf3 Nc6",
      playedUci: "f3e5",
      playedSan: "Nxe5",
      visits: 15,
      moveCount: 13,
      recentVisits: 15,
      recentMoveCount: 13,
      edgeWins: 11,
      edgeDraws: 0,
      edgeLosses: 2,
      effectiveWeight: 13,
      actualScorePct: 84.6,
      smoothedScorePct: 80,
      baselineScorePct: 50,
      scoreDeficitPct: -30,
      responseEntropy: 0.3,
      topMoveShare: 0.85,
      isAbandoned: false,
      isResolved: false,
      evalVerified: true,
      priorityScore: 20,
      foldedChildCount: 0,
      foldedChildLines: [] as readonly string[],
      sampleGameIds: [] as readonly string[]
    };
    const coreStrength: RepertoireFinding = {
      ...sharedBase,
      id: `w:strength:${fenKey}`,
      quadrant: "core_strength"
    };
    const practicalWeapon: RepertoireFinding = {
      ...sharedBase,
      id: `w:trap:${fenKey}:f3e5`,
      quadrant: "working_trap",
      weaponKind: "practical_weapon"
    };
    const dismissedWeapon: RepertoireFinding = {
      ...practicalWeapon,
      dismissedFromQuadrant: "working_trap"
    };

    const sharedAnalysis: ColorRepertoireAnalysis = {
      color: "w",
      totalGames: 15,
      recentGames: 15,
      baselineScorePct: 50,
      weightedBaselineScorePct: 50,
      mainLines: [],
      activeLeaks: [],
      workingTraps: [practicalWeapon],
      practicalBlindSpots: [],
      coreStrengths: [coreStrength],
      resolvedHabits: [],
      dismissedFindings: [],
      habitClusters: [],
      drift: [],
      reinforcementActions: [],
      evalTargets: [],
      totalEvalCandidates: 0
    };

    // 1a. Opening Core Strength stays on Core Strength (NOT Practical Weapon!)
    let r!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      r = TestRenderer.create(
        <OpeningNodeScreen
          analysis={sharedAnalysis}
          BoardComponent={StubBoard}
          color="w"
          finding={coreStrength}
          initialFenKey={fenKey}
          tree={tree}
          onBack={jest.fn()}
          onTriageFinding={jest.fn()}
        />
      );
    });
    expect(collectText(findByTestId(r.root, "opening-diagnostic-summary"))).toContain("Core Strength");
    await act(async () => {
      r.unmount();
    });

    // 1b. Opening Dismissed Weapon when Core Strength shares (fenKey, playedUci) stays on Dismissed + Restore!
    await act(async () => {
      r = TestRenderer.create(
        <OpeningNodeScreen
          analysis={{
            ...sharedAnalysis,
            workingTraps: [],
            dismissedFindings: [dismissedWeapon]
          }}
          BoardComponent={StubBoard}
          color="w"
          finding={dismissedWeapon}
          initialFenKey={fenKey}
          tree={tree}
          onBack={jest.fn()}
          onTriageFinding={jest.fn()}
        />
      );
    });
    expect(collectText(findByTestId(r.root, "opening-diagnostic-summary"))).toContain("Dismissed");
    expect(queryByTestId(r.root, "opening-action-restore-triage")).not.toBeNull();
    await act(async () => {
      r.unmount();
    });

    // 2. Hub Watchlist renders vanished keep_weapon decision with SAN move label ("Nxe5", NOT raw "f3e5") and 1-tap Restore!
    const onRestoreTriage = jest.fn();
    await act(async () => {
      r = TestRenderer.create(
        <OpeningsHubView
          blackAnalysis={{ ...sharedAnalysis, color: "b", workingTraps: [], coreStrengths: [] }}
          blackTree={{ ...tree, color: "b" }}
          cachedEvalCount={0}
          initialColor="w"
          persistedUiState={{
            watchlistOpen: true,
            resolvedOpen: false,
            dismissedOpen: false,
            showAllLeaks: false,
            showAllBlindSpots: false
          }}
          triageDecisions={[
            {
              decisionKey: `w|${fenKey}|f3e5`,
              color: "w",
              fenKey,
              moveUci: "f3e5",
              status: "keep_weapon",
              updatedAt: NOW_ISO
            }
          ]}
          whiteAnalysis={{ ...sharedAnalysis, workingTraps: [] }}
          whiteTree={tree}
          onRestoreTriage={onRestoreTriage}
          onSelectNode={jest.fn()}
        />
      );
    });
    const watchlistText = collectText(findByTestId(r.root, "openings-watchlist-content")).join(" ");
    expect(watchlistText).toContain("Nxe5");
    expect(watchlistText).not.toContain("f3e5");
    await act(async () => {
      findByTestId(r.root, `openings-kept-restore-${fenKey}-f3e5`).props.onPress();
    });
    expect(onRestoreTriage).toHaveBeenCalledWith({
      color: "w",
      fenKey,
      moveUci: "f3e5"
    });
    await act(async () => {
      r.unmount();
    });

    // 2b. Astra R2 #4: Low-sample Hub (< 5 games) STILL exposes stored kept & dismissed decisions with Restore controls!
    const onRestoreLowSample = jest.fn();
    await act(async () => {
      r = TestRenderer.create(
        <OpeningsHubView
          blackAnalysis={{ ...sharedAnalysis, color: "b", totalGames: 0, workingTraps: [], coreStrengths: [] }}
          blackTree={{ ...tree, color: "b", totalGames: 0 }}
          cachedEvalCount={0}
          initialColor="w"
          persistedUiState={{
            watchlistOpen: true,
            resolvedOpen: false,
            dismissedOpen: true,
            showAllLeaks: false,
            showAllBlindSpots: false
          }}
          triageDecisions={[
            {
              decisionKey: `w|${fenKey}|f3e5`,
              color: "w",
              fenKey,
              moveUci: "f3e5",
              status: "keep_weapon",
              updatedAt: NOW_ISO
            },
            {
              decisionKey: `w|${fenKey}|`,
              color: "w",
              fenKey,
              moveUci: "",
              status: "dismissed",
              updatedAt: NOW_ISO
            }
          ]}
          whiteAnalysis={{ ...sharedAnalysis, totalGames: 2, workingTraps: [], coreStrengths: [] }}
          whiteTree={{ ...tree, totalGames: 2 }}
          onRestoreTriage={onRestoreLowSample}
          onSelectNode={jest.fn()}
        />
      );
    });
    expect(queryByTestId(r.root, "openings-low-sample")).not.toBeNull();
    expect(queryByTestId(r.root, "openings-watchlist-section")).not.toBeNull();
    expect(queryByTestId(r.root, "openings-dismissed-section")).not.toBeNull();
    await act(async () => {
      findByTestId(r.root, `openings-kept-restore-${fenKey}-f3e5`).props.onPress();
      findByTestId(r.root, `openings-dismissed-restore-${fenKey}`).props.onPress();
    });
    expect(onRestoreLowSample).toHaveBeenNthCalledWith(1, {
      color: "w",
      fenKey,
      moveUci: "f3e5"
    });
    expect(onRestoreLowSample).toHaveBeenNthCalledWith(2, {
      color: "w",
      fenKey
    });
    await act(async () => {
      r.unmount();
    });

    // 3. Astra Medium #10 + R2 #5: ZERO synchronous store.listOpeningTriageDecisions() calls on
    //    cold first render (before async snapshot resolves) AND 0 additional calls on eval-only refresh!
    const { useOpeningRepertoireController } = require("../src/components/openings/useOpeningRepertoireController.tsx");
    const store = new MemoryStore();
    const listTriageSpy = jest.spyOn(store, "listOpeningTriageDecisions");
    const service = new PracticeService(store);
    let ctrlRef!: ReturnType<typeof useOpeningRepertoireController>;
    let callsObservedDuringRender = 0;
    const deferPersistRef = { current: false };
    const Harness = () => {
      const ctrl = useOpeningRepertoireController({
        service,
        isGamesTab: true,
        currentTimeMs: () => NOW_MS,
        onReviewMutated: () => undefined,
        deferPersistentSnapshotRef: deferPersistRef
      });
      callsObservedDuringRender = listTriageSpy.mock.calls.length;
      ctrlRef = ctrl;
      return null;
    };
    await act(async () => {
      r = TestRenderer.create(<Harness />);
    });
    // Switch to Openings WITHOUT awaiting timers: synchronous render must perform 0 store reads!
    act(() => {
      ctrlRef.setGamesHubView("openings");
    });
    expect(callsObservedDuringRender).toBe(0);

    // Let async snapshot build settle, then assert eval-only refresh during scan causes 0 additional store reads!
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    const callsAfterAsyncLoad = listTriageSpy.mock.calls.length;
    expect(callsAfterAsyncLoad).toBeGreaterThanOrEqual(1);

    deferPersistRef.current = true;
    service.saveOpeningNodeEval({
      fenKey,
      depth: 15,
      requestedMultiPv: 3,
      lines: [{ move: "f1c4", score: createRepertoireCpScore(35, "w") }],
      updatedAt: NOW_ISO
    });
    await act(async () => {
      ctrlRef.bumpOpeningRevision();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(listTriageSpy.mock.calls.length).toBe(callsAfterAsyncLoad);

    await act(async () => {
      r.unmount();
    });
  });
});
