import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import {
  HIKARU_MAGNUS_1000_BASE_NOW_MS,
  seedHikaruMagnus1000Corpus
} from "../../../packages/storage/test/hikaru-magnus-1000-fixture.ts";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen.tsx";
import type { GamesBatchAnalysisController } from "../src/components/games/useGamesBatchAnalysis.ts";
import {
  OpeningAnalysisBanner,
  useOpeningRepertoireController,
  type OpeningNodeAnalysisController
} from "../src/components/openings/index.tsx";

const performance = (globalThis as unknown as { performance: { now(): number } }).performance;
const BASE_NOW_MS = HIKARU_MAGNUS_1000_BASE_NOW_MS;

function buildRealHikaruMagnus1000Service(): PracticeService {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const stats = seedHikaruMagnus1000Corpus(store, service, {
    analyzedGameCount: 400,
    pliesPerAnalyzedGame: 20,
    openingEvalCount: 800,
    openingPuzzleCount: 30,
    primeOpeningCache: true
  });
  expect(stats.totalGames).toBe(1000);
  expect(stats.uniquePgns).toBe(1000);
  expect(stats.uniqueOpenings).toBeGreaterThanOrEqual(300);
  return service;
}

describe("GamesHubScreen & Openings controller 1,000-game real Hikaru + Magnus performance", () => {
  it("cold Games mount reads only bounded first-page data (no full analyzed-games / user-puzzles / opening-puzzles scans) and shows cross-subtab strips", async () => {
    const service = buildRealHikaruMagnus1000Service();
    const openingSnapshot = service.peekCachedOpeningRepertoireSnapshot({ excludeBotGames: true });
    expect(openingSnapshot).not.toBeNull();

    const listGamesSpy = jest.spyOn(service, "listImportedGames");
    const listUserPuzzlesSpy = jest.spyOn(service, "listUserPuzzles");
    const listOpeningPuzzlesSpy = jest.spyOn(service, "listOpeningPuzzles");
    const listReviewQueueSpy = jest.spyOn(service, "listReviewQueue");

    const runningBatch: GamesBatchAnalysisController = {
      state: {
        status: "running",
        currentIndex: 12,
        totalGames: 600,
        currentGameId: "chess_com:Hikaru:g12",
        currentPly: 14,
        totalPlies: 40,
        completedGames: 11,
        generatedPuzzles: 9,
        errorMessage: null,
        pausedByBackground: false
      },
      startBatch: jest.fn(),
      pause: jest.fn(),
      resume: jest.fn(),
      cancel: jest.fn(),
      dismiss: jest.fn()
    };

    const idleOpeningController: OpeningNodeAnalysisController = {
      state: { status: "idle", completed: 0, total: 0 },
      hasPolicyModel: false,
      start: jest.fn(),
      pause: jest.fn(),
      resume: jest.fn(),
      retry: jest.fn()
    };

    // 1. Mount Games sub-view on 1,000 real distinct Hikaru + Magnus games
    const tMount0 = performance.now();
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          batchController={runningBatch}
          initialHubView="games"
          nowMs={BASE_NOW_MS}
          openingController={idleOpeningController}
          openingSnapshot={openingSnapshot}
          service={service}
          onOpenGameReview={() => undefined}
          onOpenOpeningNode={() => undefined}
        />
      );
    });
    const mountMs = performance.now() - tMount0;

    // Must render only first 20 game rows
    const uniqueGameRowIds = new Set(
      renderer.root
        .findAll(
          (node) =>
            typeof node.props?.testID === "string" &&
            /^game-row-https:\/\//.test(node.props.testID)
        )
        .map((node) => node.props.testID as string)
    );
    expect(uniqueGameRowIds.size).toBe(20);
    expect(listReviewQueueSpy).not.toHaveBeenCalled();

    // Cold Games mount MUST NOT perform unbounded full-corpus reads on the render path:
    // - No unbounded listImportedGames({ analysisStatus: "analyzed" })
    // - No full listUserPuzzles() scan
    // - No full listOpeningPuzzles() scan just to compute a badge count
    const unboundedListGamesCalls = listGamesSpy.mock.calls.filter(
      ([filter]) => filter?.limit === undefined || filter.limit > 50
    );
    expect(unboundedListGamesCalls).toEqual([]);
    expect(listUserPuzzlesSpy).not.toHaveBeenCalled();
    expect(listOpeningPuzzlesSpy).not.toHaveBeenCalled();
    expect(mountMs).toBeLessThan(300);

    // 2. Switch to Openings while Games Batch Analysis is running
    listGamesSpy.mockClear();
    listUserPuzzlesSpy.mockClear();
    const tOpenings0 = performance.now();
    await act(async () => {
      renderer.root.findByProps({ testID: "games-hub-view-openings" }).props.onPress();
    });
    const switchToOpeningsMs = performance.now() - tOpenings0;

    expect(listGamesSpy).not.toHaveBeenCalled();
    expect(listUserPuzzlesSpy).not.toHaveBeenCalled();
    expect(switchToOpeningsMs).toBeLessThan(200);
    expect(renderer.root.findByProps({ testID: "games-subtab-batch-strip" })).toBeTruthy();

    // 3. Batch completion tick while on Openings causes ZERO Games/Puzzles scans
    const nextBatch: GamesBatchAnalysisController = {
      ...runningBatch,
      state: { ...runningBatch.state, currentIndex: 13, completedGames: 12 }
    };
    await act(async () => {
      renderer.update(
        <GamesHubScreen
          batchController={nextBatch}
          initialHubView="openings"
          nowMs={BASE_NOW_MS}
          openingController={idleOpeningController}
          openingSnapshot={openingSnapshot}
          service={service}
          onOpenGameReview={() => undefined}
          onOpenOpeningNode={() => undefined}
        />
      );
    });
    expect(listGamesSpy).not.toHaveBeenCalled();
    expect(listUserPuzzlesSpy).not.toHaveBeenCalled();

    // 4. Switch back to Games while Opening Deep Scan is running:
    // Compact Opening Analysis strip MUST appear on Games sub-tab
    const runningOpeningController: OpeningNodeAnalysisController = {
      state: { status: "running", completed: 42, total: 300, targetColor: "b" },
      hasPolicyModel: false,
      start: jest.fn(),
      pause: jest.fn(),
      resume: jest.fn(),
      retry: jest.fn()
    };
    const idleBatch: GamesBatchAnalysisController = {
      ...runningBatch,
      state: { ...runningBatch.state, status: "idle" }
    };
    await act(async () => {
      renderer.update(
        <GamesHubScreen
          batchController={idleBatch}
          hubView="games"
          nowMs={BASE_NOW_MS}
          openingController={runningOpeningController}
          openingSnapshot={openingSnapshot}
          service={service}
          onOpenGameReview={() => undefined}
          onOpenOpeningNode={() => undefined}
        />
      );
    });
    const openingStrip = renderer.root.findByProps({ testID: "games-subtab-opening-strip" });
    expect(openingStrip).toBeTruthy();
    const stripText = renderer.root
      .findByProps({ testID: "games-subtab-opening-strip-status-text" })
      .props.children;
    expect(String(stripText)).toContain("42/300");

    await act(async () => {
      renderer.unmount();
    });
  }, 20_000);

  it("useOpeningRepertoireController commits Openings tab switch without synchronous SQLite snapshot parse in render or unconditional 450/700ms main-thread pre-hydration timers", async () => {
    jest.useFakeTimers();
    try {
      const store = new MemoryStore();
      const service = new PracticeService(store);
      seedHikaruMagnus1000Corpus(store, service, {
        analyzedGameCount: 50,
        pliesPerAnalyzedGame: 10,
        openingEvalCount: 400,
        openingPuzzleCount: 10,
        primeOpeningCache: true
      });
      // Simulate cold RAM after process launch (SQLite cache exists, RAM caches empty)
      const coldService = new PracticeService(store);
      const peekSpy = jest.spyOn(coldService, "peekCachedOpeningRepertoireSnapshot");
      const evalsSpy = jest.spyOn(coldService, "getOpeningNodeEvalsMap");

      let latestController!: ReturnType<typeof useOpeningRepertoireController>;
      function Harness({ isGamesTab }: { isGamesTab: boolean }) {
        latestController = useOpeningRepertoireController({
          service: coldService,
          isGamesTab,
          currentTimeMs: () => BASE_NOW_MS,
          onReviewMutated: () => undefined
        });
        return null;
      }

      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(<Harness isGamesTab />);
      });

      // Advancing 1,000ms while sitting on Games MUST NOT fire unconditional synchronous
      // SQLite pre-hydration timers (450ms / 700ms) that freeze subsequent taps on Hermes.
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      expect(peekSpy).not.toHaveBeenCalled();
      expect(evalsSpy).not.toHaveBeenCalled();

      // Switching hubView to Openings MUST NOT synchronously parse/hydrate the full SQLite
      // snapshot inside React render before the tab highlight commits.
      peekSpy.mockClear();
      await act(async () => {
        latestController.setGamesHubView("openings");
      });
      expect(latestController.gamesHubView).toBe("openings");
      expect(peekSpy).not.toHaveBeenCalled();

      await act(async () => {
        renderer.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  }, 20_000);

  it("OpeningAnalysisBanner displays color-scoped progress and wires Pause / Resume / Open callbacks", async () => {
    const onPause = jest.fn();
    const onResume = jest.fn();
    const onOpenOpenings = jest.fn();

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <OpeningAnalysisBanner
          state={{ status: "running", completed: 80, total: 300, targetColor: "w" }}
          testID="global-opening-analysis-strip"
          onOpenOpenings={onOpenOpenings}
          onPause={onPause}
          onResume={onResume}
        />
      );
    });

    const text = String(
      renderer.root.findByProps({ testID: "global-opening-analysis-strip-status-text" }).props
        .children
    );
    expect(text).toContain("White");
    expect(text).toContain("80/300");

    await act(async () => {
      renderer.root.findByProps({ testID: "global-opening-analysis-strip-pause" }).props.onPress();
      renderer.root.findByProps({ testID: "global-opening-analysis-strip-open" }).props.onPress();
    });
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onOpenOpenings).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  }, 20_000);
});
