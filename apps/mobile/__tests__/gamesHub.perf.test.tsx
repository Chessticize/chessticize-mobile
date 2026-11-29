import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen.tsx";
import type { GamesBatchAnalysisController } from "../src/components/games/useGamesBatchAnalysis.ts";
import {
  OpeningAnalysisBanner,
  type OpeningNodeAnalysisController
} from "../src/components/openings/index.tsx";

const performance = (globalThis as unknown as { performance: { now(): number } }).performance;

const BASE_NOW_MS = Date.parse("2026-11-28T12:00:00.000Z");

const GM_OPENING_PGNS = [
  "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Nf6 5. Nxf6+ exf6 6. c3 Bd6 7. Bd3 O-O",
  "1. d4 Nf6 2. c4 g6 3. Nc3 d5 4. cxd5 Nxd5 5. e4 Nxc3 6. bxc3 Bg7 7. Nf3 c5",
  "1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O Nxe4 5. d4 Nd6 6. Bxc6 dxc6 7. dxe5 Nf5",
  "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6",
  "1. c4 e5 2. Nc3 Nf6 3. Nf3 Nc6 4. g3 d5 5. cxd5 Nxd5 6. Bg2 Nb6 7. O-O Be7"
] as const;

function buildHikaruMagnus1000Service(): PracticeService {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const syncedAt = new Date(BASE_NOW_MS).toISOString();

  service.upsertLinkedAccount({
    platform: "chess_com",
    username: "Hikaru",
    lastSyncedAt: syncedAt,
    createdAt: new Date(BASE_NOW_MS - 86_400_000).toISOString()
  });
  service.upsertLinkedAccount({
    platform: "lichess",
    username: "DrNykterstein",
    lastSyncedAt: syncedAt,
    createdAt: new Date(BASE_NOW_MS - 86_400_000).toISOString()
  });

  const drafts = [];
  for (let i = 0; i < 1000; i += 1) {
    const isHikaru = i < 600;
    const platform = isHikaru ? ("chess_com" as const) : ("lichess" as const);
    const username = isHikaru ? "Hikaru" : "DrNykterstein";
    const userColor = i % 2 === 0 ? ("w" as const) : ("b" as const);
    const winner =
      i % 5 === 0
        ? ("none" as const)
        : i % 3 === 0
          ? userColor === "w"
            ? ("b" as const)
            : ("w" as const)
          : userColor;
    const result = winner === "none" ? "1/2-1/2" : winner === "w" ? "1-0" : "0-1";
    drafts.push({
      id: `${platform}:${username}:g${i}`,
      platform,
      username,
      userColor,
      white: { username: userColor === "w" ? username : `GM_${i % 40}`, rating: 3180 + (i % 70), isAi: false },
      black: { username: userColor === "b" ? username : `GM_${i % 40}`, rating: 3150 + (i % 70), isAi: false },
      timeControl: i % 3 === 0 ? "180+0" : "600+0",
      timeClass: i % 3 === 0 ? ("blitz" as const) : ("rapid" as const),
      rated: true,
      winner,
      termination: "resign" as const,
      playedAt: new Date(BASE_NOW_MS - i * 3_600_000).toISOString(),
      pgn: `[Event "Titled Tuesday"]\n[Result "${result}"]\n\n${GM_OPENING_PGNS[i % GM_OPENING_PGNS.length]} ${result}\n`,
      openingName: ["Caro-Kann", "Grunfeld", "Ruy Lopez", "Sicilian Najdorf", "English"][i % 5]
    });
  }
  service.upsertImportedGames(drafts, syncedAt);

  // Seed 400 analyzed games + 800 user puzzles
  for (let i = 0; i < 400; i += 1) {
    const game = drafts[i]!;
    store.saveGamePlyEvaluations(game.id, [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 14,
      whiteAccuracy: 90,
      blackAccuracy: 88
    });
    store.replaceGameUserPuzzles(
      game.id,
      [
        {
          idSeed: `p1_${i}`,
          ply: 10,
          moveNumber: 5,
          puzzleKind: "line",
          momentKind: "own_blunder_punished",
          userColor: game.userColor,
          puzzleColor: "w",
          initialFen: "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 8",
          solutionMoves: ["c3d5", "e6d5", "d3h7"],
          prevCp: 20,
          cp: 280,
          winChanceSwing: 18,
          themes: i % 2 === 0 ? ["fork", "middlegame"] : ["pin", "opening"],
          lengthTag: "short",
          phaseTag: "middlegame",
          estimatedRating: 1700 + (i % 300),
          ratingSource: "sf_heuristic_v2",
          caliberScore: 0.85
        },
        {
          idSeed: `p2_${i}`,
          ply: 14,
          moveNumber: 7,
          puzzleKind: "arrow_duel",
          momentKind: "own_mistake_punished",
          userColor: game.userColor,
          puzzleColor: "w",
          initialFen: "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 8",
          solutionMoves: ["c3d5", "a2a3"],
          prevCp: 10,
          cp: 180,
          winChanceSwing: 12,
          themes: ["hangingPiece", "tactics"],
          lengthTag: "oneMove",
          phaseTag: "middlegame",
          estimatedRating: 1650 + (i % 300),
          ratingSource: "sf_heuristic_v2",
          caliberScore: 0.72
        }
      ],
      { timeClass: game.timeClass, playedAt: game.playedAt, nowIso: syncedAt }
    );
  }

  // Prime persistent opening snapshot cache
  service.getOpeningRepertoireSnapshot({ excludeBotGames: true });
  return service;
}

describe("GamesHubScreen 1,000-game Hikaru + Magnus performance & cross-tab strips", () => {
  it("paginates initial Games render to 20 rows, skips Games/Puzzles SQLite scans on Openings even while Batch Analysis runs, and shows cross-subtab strips", async () => {
    const service = buildHikaruMagnus1000Service();
    const openingSnapshot = service.peekCachedOpeningRepertoireSnapshot({ excludeBotGames: true });
    expect(openingSnapshot).not.toBeNull();

    const listGamesSpy = jest.spyOn(service, "listImportedGames");
    const listPuzzlesSpy = jest.spyOn(service, "listUserPuzzles");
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

    // 1. Mount Games sub-view on 1,000 games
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

    // Must render only first 20 game rows (not 50 or 1,000!) and never touch review_queue on Games sub-view
    const uniqueGameRowIds = new Set(
      renderer.root
        .findAll(
          (node) =>
            typeof node.props?.testID === "string" &&
            /^game-row-(chess_com|lichess):/.test(node.props.testID)
        )
        .map((node) => node.props.testID as string)
    );
    expect(uniqueGameRowIds.size).toBe(20);
    expect(listReviewQueueSpy).not.toHaveBeenCalled();
    expect(mountMs).toBeLessThan(1500);

    // 2. Switch to Openings while Games Batch Analysis is running
    listGamesSpy.mockClear();
    listPuzzlesSpy.mockClear();
    const tOpenings0 = performance.now();
    await act(async () => {
      renderer.root.findByProps({ testID: "games-hub-view-openings" }).props.onPress();
    });
    const switchToOpeningsMs = performance.now() - tOpenings0;

    // Switching to Openings MUST make ZERO listImportedGames / listUserPuzzles calls
    expect(listGamesSpy).not.toHaveBeenCalled();
    expect(listPuzzlesSpy).not.toHaveBeenCalled();
    expect(switchToOpeningsMs).toBeLessThan(800);

    // Compact Games Batch strip MUST appear on the Openings sub-tab so user sees background progress
    expect(renderer.root.findByProps({ testID: "games-subtab-batch-strip" })).toBeTruthy();

    // 3. Simulate Games Batch Analysis completing another game while user is on Openings:
    // MUST STILL make ZERO listImportedGames / listUserPuzzles calls!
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
    expect(listPuzzlesSpy).not.toHaveBeenCalled();

    // 4. Switch back to Games while Opening Deep Scan is running:
    // Compact Opening Analysis strip MUST appear on the Games sub-tab!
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
  });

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
  });
});
