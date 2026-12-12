import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { AppState, Pressable, Text, View } from "react-native";
import {
  parsePgnGame,
  type EngineAnalysisLine,
  type EngineSearchRequest,
  type ExtractedGamePuzzle
} from "../../../packages/core/src/index.ts";
import {
  MemoryStore,
  PracticeService,
  type StoredGamePlyEval,
  type StoredImportedGame
} from "../../../packages/storage/src/index.ts";
import {
  GameReviewScreen,
  reviewContextForUserPuzzle,
  type GameReviewBoardProps,
  type GameReviewLiveEngine
} from "../src/components/gameReview/index.tsx";
import { PracticeViewportProvider } from "../src/components/PracticeViewport.tsx";
import { I18nProvider, translate } from "../src/i18n/index.ts";
import { FakeMoveFeedbackClient } from "../src/platform/moveFeedback.ts";
import { ThemeProvider } from "../src/theme/index.ts";

const SAMPLE_PGN = [
  '[Event "Rated Blitz game"]',
  '[White "Alice"]',
  '[Black "Bob"]',
  '[Result "0-1"]',
  '[TimeControl "300+0"]',
  "",
  "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qf3 Nd4 5. Qc3 Nxe4 0-1"
].join("\n");

const PARSED_SAMPLE = parsePgnGame(SAMPLE_PGN);

// Board test double exposing the current FEN and flip state.
function MockReviewBoard(props: GameReviewBoardProps): React.JSX.Element {
  return (
    <View testID="mock-review-board">
      <Text testID="mock-board-fen">{props.fen}</Text>
      <Text testID="mock-board-flipped">{props.flipped ? "black" : "white"}</Text>
    </View>
  );
}

function createSampleGame(overrides: Partial<StoredImportedGame> = {}): StoredImportedGame {
  return {
    id: "game-767-1",
    platform: "lichess",
    username: "Alice",
    userColor: "w",
    playedAt: "2026-11-20T12:00:00.000Z",
    timeControl: "300+0",
    timeClass: "blitz",
    rated: true,
    white: { username: "Alice", rating: 1550, isAi: false },
    black: { username: "Bob", rating: 1540, isAi: false },
    winner: "b",
    termination: "resign",
    pgn: SAMPLE_PGN,
    analysisStatus: "complete",
    analysisCheckpointPly: PARSED_SAMPLE.plies.length,
    whiteAccuracy: 74,
    blackAccuracy: 86,
    puzzleCount: 2,
    createdAt: "2026-11-20T12:05:00.000Z",
    updatedAt: "2026-11-20T12:05:00.000Z",
    ...overrides
  };
}

function buildSamplePlyEvals(gameId: string): StoredGamePlyEval[] {
  const scoresByPly: Array<{ cp: number; cls: StoredGamePlyEval["classification"]; win: number }> = [
    { cp: 20, cls: "book", win: 52 },
    { cp: 15, cls: "book", win: 51 },
    { cp: -30, cls: "inaccuracy", win: 47 },
    { cp: -20, cls: "best", win: 48 },
    { cp: -25, cls: "good", win: 48 },
    { cp: 900, cls: "blunder", win: 96 }, // ply 6: 3... Nf6 allows Qxf7#
    { cp: -40, cls: "missed_win", win: 46 }, // ply 7: 4. Qf3 misses Qxf7#
    { cp: -60, cls: "best", win: 44 },
    { cp: -350, cls: "blunder", win: 21 }, // ply 9: 5. Qc3 drops e4
    { cp: -360, cls: "best", win: 20 }
  ];

  return PARSED_SAMPLE.plies.map((ply, index) => {
    const entry = scoresByPly[index] ?? { cp: 0, cls: "good", win: 50 };
    const prevWin = index > 0 ? (scoresByPly[index - 1]?.win ?? 50) : 50;
    const moverBefore = ply.color === "w" ? prevWin : 100 - prevWin;
    const moverAfter = ply.color === "w" ? entry.win : 100 - entry.win;
    return {
      gameId,
      ply: ply.ply,
      moveNumber: ply.moveNumber,
      color: ply.color,
      uci: ply.uci,
      san: ply.san,
      fenBefore: ply.fenBefore,
      fenAfter: ply.fenAfter,
      evalKind: "cp",
      whiteScore: entry.cp,
      sideToMoveScore: ply.color === "w" ? -entry.cp : entry.cp,
      whiteWinPercent: entry.win,
      moverWinPercentBefore: moverBefore,
      moverWinPercentAfter: moverAfter,
      winPercentLoss: Math.max(0, moverBefore - moverAfter),
      classification: entry.cls,
      clockBucket: "unknown",
      isKeyMomentCandidate: entry.cls === "blunder" || entry.cls === "missed_win",
      fromPreExistingEval: false,
      deepVerified: true
    };
  });
}

function buildSampleExtractedPuzzles(): ExtractedGamePuzzle[] {
  const ply6 = PARSED_SAMPLE.plies[5]!; // 3... Nf6
  const ply9 = PARSED_SAMPLE.plies[8]!; // 5. Qc3

  const linePuzzle: ExtractedGamePuzzle = {
    idSeed: "ply-6-line",
    ply: 6,
    moveNumber: 3,
    puzzleKind: "line",
    momentKind: "opponent_blunder_missed",
    userColor: "w",
    puzzleColor: "w",
    initialFen: ply6.fenBefore,
    solutionMoves: ["g8f6", "h5f7"],
    prevCp: -25,
    cp: 10000,
    winChanceSwing: 0.9,
    themes: ["mateIn1", "short"],
    lengthTag: "oneMove",
    phaseTag: "opening",
    caliberScore: 92
  };

  const arrowDuelPuzzle: ExtractedGamePuzzle = {
    idSeed: "ply-9-duel",
    ply: 9,
    moveNumber: 5,
    puzzleKind: "arrow_duel",
    momentKind: "own_blunder_escaped",
    userColor: "w",
    puzzleColor: "w",
    initialFen: ply9.fenBefore,
    solutionMoves: ["f3c3", "f6e4", "c3d3", "d7d5"],
    prevCp: -60,
    cp: -350,
    winChanceSwing: 0.45,
    arrowDuel: {
      bestMove: "f3d1",
      blunderMove: "f3c3",
      bestEvalWhite: -40,
      blunderEvalWhite: -350,
      punishmentLine: ["f6e4", "c3d3", "d7d5"],
      decisionFen: ply9.fenBefore
    },
    themes: ["hangingPiece", "fork"],
    lengthTag: "short",
    phaseTag: "opening",
    caliberScore: 84
  };

  return [linePuzzle, arrowDuelPuzzle];
}

function setupAnalyzedStore(): {
  store: MemoryStore;
  service: PracticeService;
  game: StoredImportedGame;
} {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const draft = createSampleGame();
  store.upsertImportedGames([draft], draft.createdAt);
  store.saveGamePlyEvaluations(draft.id, buildSamplePlyEvals(draft.id), {
    analysisStatus: "complete",
    analysisCheckpointPly: PARSED_SAMPLE.plies.length,
    whiteAccuracy: 74,
    blackAccuracy: 86,
    updatedAt: draft.updatedAt
  });
  store.replaceGameUserPuzzles(draft.id, buildSampleExtractedPuzzles(), {
    opponentName: "Bob",
    playedAt: draft.playedAt,
    timeClass: draft.timeClass,
    ratingAnchor: 1550
  });
  const storedGame = store.getImportedGame(draft.id)!;
  return { store, service, game: storedGame };
}

function findByTestId(
  renderer: TestRenderer.ReactTestRenderer,
  testID: string
): TestRenderer.ReactTestInstance {
  const matches = renderer.root.findAll((node) => node.props?.testID === testID);
  if (matches.length === 0) {
    throw new Error(`Could not find node with testID="${testID}"`);
  }
  return matches[0]!;
}

function queryByTestId(
  renderer: TestRenderer.ReactTestRenderer,
  testID: string
): TestRenderer.ReactTestInstance | null {
  const matches = renderer.root.findAll((node) => node.props?.testID === testID);
  return matches[0] ?? null;
}

function textContent(node: TestRenderer.ReactTestInstance): string {
  return node.findAllByType(Text)
    .map((textNode) => {
      const children = textNode.props.children;
      return Array.isArray(children) ? children.join("") : String(children ?? "");
    })
    .join(" ")
    .trim();
}

async function flushAsync(ticks = 6): Promise<void> {
  for (let index = 0; index < ticks; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("GameReviewScreen (#767)", () => {
  beforeEach(() => {
    (AppState as unknown as { __reset?: () => void }).__reset?.();
  });

  it("loads an already-analyzed game offline with zero engine calls and renders summary & eval graph", () => {
    const { store, service, game } = setupAnalyzedStore();
    const analyzeSpy = jest.fn<Promise<EngineAnalysisLine[]>, [EngineSearchRequest]>();
    const engine: GameReviewLiveEngine = { analyze: analyzeSpy };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              engine={engine}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(queryByTestId(renderer, "game-review-scan-banner")).toBeNull();
    expect(queryByTestId(renderer, "game-review-key-moment-card")).toBeNull();
    expect(findByTestId(renderer, "game-review-eval-graph")).toBeTruthy();
    expect(findByTestId(renderer, "game-review-summary-card")).toBeTruthy();
    expect(textContent(findByTestId(renderer, "game-review-accuracy-white-value"))).toBe("74%");
    expect(textContent(findByTestId(renderer, "game-review-accuracy-black-value"))).toBe("86%");
    expect(textContent(findByTestId(renderer, "game-review-eval-bar-label"))).not.toBe("—");
    expect(textContent(findByTestId(renderer, "mock-board-flipped"))).toBe("white");

    act(() => renderer.unmount());
  });

  it("streams Pass-1 evaluations, runs Pass-2 extraction, saves puzzles, and transitions to complete", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const shortPgn = [
      '[Event "Blitz"]',
      '[White "Alice"]',
      '[Black "Bob"]',
      '[Result "*"]',
      '[TimeControl "300+0"]',
      "",
      "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 *"
    ].join("\n");
    const draft = createSampleGame({
      id: "game-streaming-1",
      pgn: shortPgn,
      analysisStatus: "none",
      analysisCheckpointPly: 0,
      whiteAccuracy: undefined,
      blackAccuracy: undefined,
      puzzleCount: 0
    });
    store.upsertImportedGames([draft], draft.createdAt);
    const unanalyzedGame = store.getImportedGame(draft.id)!;

    const analyzeSpy = jest.fn(async (req: EngineSearchRequest): Promise<EngineAnalysisLine[]> => {
      // Return realistic evaluations; after 3... Nf6, White has mate in 1 (h5f7).
      if (req.fen.includes("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3")) {
        return [
          {
            move: "h5f7",
            pv: ["h5f7"],
            multipv: 1,
            depth: 12,
            score: { kind: "mate", sideToMoveMate: 1, whiteMate: 1 }
          }
        ];
      }
      return [
        {
          move: "e2e4",
          pv: ["e2e4"],
          multipv: 1,
          depth: 12,
          score: { kind: "cp", sideToMoveCentipawns: 20, whiteCentipawns: 20 }
        }
      ];
    });
    const engine: GameReviewLiveEngine = { analyze: analyzeSpy };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              checkpointIntervalPlies={2}
              engine={engine}
              game={unanalyzedGame}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    await flushAsync(20);

    expect(analyzeSpy).toHaveBeenCalled();
    const updatedGame = store.getImportedGame(draft.id);
    expect(updatedGame?.analysisStatus).toBe("complete");
    expect(store.listGamePlyEvaluations(draft.id)).toHaveLength(6);
    expect(queryByTestId(renderer, "game-review-scan-banner")).toBeNull();
    expect(findByTestId(renderer, "eval-graph-point-6")).toBeTruthy();

    act(() => renderer.unmount());
  });

  it("jumps directly to the tapped ply when tapping the interactive Eval Graph and supports move navigation + flip", () => {
    const { store, service, game } = setupAnalyzedStore();

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Tap ply 5 on Eval Graph
    act(() => {
      findByTestId(renderer, "eval-graph-point-5").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
      PARSED_SAMPLE.plies[4]!.fenAfter
    );

    // Step forward to ply 6
    act(() => {
      findByTestId(renderer, "game-review-step-next").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
      PARSED_SAMPLE.plies[5]!.fenAfter
    );

    // Flip board
    act(() => {
      findByTestId(renderer, "game-review-flip-board").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-flipped"))).toBe("black");

    act(() => renderer.unmount());
  });

  it("supports per-puzzle and Add All to Review enrollment and jumps to puzzle ply from Game Summary without inline quizzing", () => {
    const { store, service, game } = setupAnalyzedStore();
    const puzzles = store.listUserPuzzles({ gameId: game.id });
    const linePuzzle = puzzles.find((p) => p.puzzleKind === "line")!;
    const duelPuzzle = puzzles.find((p) => p.puzzleKind === "arrow_duel")!;
    const lineCtx = reviewContextForUserPuzzle(linePuzzle);
    const duelCtx = reviewContextForUserPuzzle(duelPuzzle);

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              animateKeyMomentJump={false}
              BoardComponent={MockReviewBoard}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Pure review: no inline quiz card and eval bar is always visible.
    expect(queryByTestId(renderer, "game-review-key-moment-card")).toBeNull();
    expect(queryByTestId(renderer, "game-review-arrow-duel-overlay")).toBeNull();
    expect(textContent(findByTestId(renderer, "game-review-eval-bar-label"))).not.toBe("—");

    // Tap a puzzle row in Game Summary to inspect that move on the board.
    act(() => {
      findByTestId(renderer, `summary-puzzle-open-${duelPuzzle.id}`).props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
      PARSED_SAMPLE.plies[duelPuzzle.gamePly - 1]!.fenAfter
    );

    // Individual Add to Review toggle works cleanly.
    act(() => {
      findByTestId(renderer, `summary-puzzle-review-toggle-${linePuzzle.id}`).props.onPress();
    });
    expect(service.getReviewQueueState(lineCtx)).toBeDefined();
    expect(service.getReviewQueueState(duelCtx)).toBeUndefined();

    // Remove back out, then test one-tap Add All to Review.
    act(() => {
      findByTestId(renderer, `summary-puzzle-review-toggle-${linePuzzle.id}`).props.onPress();
    });
    expect(service.getReviewQueueState(lineCtx)).toBeUndefined();

    act(() => {
      findByTestId(renderer, "game-review-add-all-review").props.onPress();
    });
    expect(service.getReviewQueueState(lineCtx)).toBeDefined();
    expect(service.getReviewQueueState(duelCtx)).toBeDefined();

    act(() => renderer.unmount());
  });

  it("runs Live Free Stockfish Analysis at interactive priority (MultiPV=3) and snaps back from exploration", async () => {
    const { store, service, game } = setupAnalyzedStore();
    const requests: EngineSearchRequest[] = [];
    const engine: GameReviewLiveEngine = {
      analyze: async (req) => {
        requests.push(req);
        const lines: EngineAnalysisLine[] = [
          {
            move: "g1f3",
            pv: ["g1f3", "b8c6", "f1b5"],
            multipv: 1,
            depth: 18,
            score: { kind: "cp", sideToMoveCentipawns: 35, whiteCentipawns: 35 }
          },
          {
            move: "f1c4",
            pv: ["f1c4", "g8f6"],
            multipv: 2,
            depth: 18,
            score: { kind: "cp", sideToMoveCentipawns: 20, whiteCentipawns: 20 }
          },
          {
            move: "d2d4",
            pv: ["d2d4", "e5d4"],
            multipv: 3,
            depth: 18,
            score: { kind: "cp", sideToMoveCentipawns: 10, whiteCentipawns: 10 }
          }
        ];
        req.onUpdate?.(lines);
        return lines;
      }
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              engine={engine}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Jump to ply 2 (after 1. e4 e5, White to move)
    act(() => {
      findByTestId(renderer, "move-strip-ply-2").props.onPress();
    });
    const ply2Fen = PARSED_SAMPLE.plies[1]!.fenAfter;
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(ply2Fen);

    // Toggle Engine on
    act(() => {
      findByTestId(renderer, "game-review-engine-toggle").props.onPress();
    });
    await flushAsync(8);

    expect(requests.length).toBeGreaterThanOrEqual(1);
    expect(requests[0]).toEqual(
      expect.objectContaining({
        fen: ply2Fen,
        multiPv: 3,
        depth: 16,
        priority: "interactive"
      })
    );
    expect(findByTestId(renderer, "game-review-engine-line-1")).toBeTruthy();
    expect(findByTestId(renderer, "game-review-engine-line-3")).toBeTruthy();
    // Engine arrows are shown by default upon entering analysis mode.
    expect(findByTestId(renderer, "game-review-arrow-engine-g1f3")).toBeTruthy();
    expect(findByTestId(renderer, "game-review-arrow-engine-f1c4")).toBeTruthy();
    // Toggling Show Arrows hides them, and toggling again restores them.
    act(() => {
      findByTestId(renderer, "game-review-show-arrows-toggle").props.onPress();
    });
    expect(queryByTestId(renderer, "game-review-arrow-engine-g1f3")).toBeNull();
    act(() => {
      findByTestId(renderer, "game-review-show-arrows-toggle").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-arrow-engine-g1f3")).toBeTruthy();
    expect(findByTestId(renderer, "game-review-arrow-engine-f1c4")).toBeTruthy();

    // Tap first engine candidate line to explore off-line
    act(() => {
      findByTestId(renderer, "game-review-engine-line-1").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).not.toBe(ply2Fen);
    expect(findByTestId(renderer, "game-review-back-to-game")).toBeTruthy();

    // Tap "Back to game" to snap back to ply 2
    act(() => {
      findByTestId(renderer, "game-review-back-to-game").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(ply2Fen);
    expect(queryByTestId(renderer, "game-review-back-to-game")).toBeNull();

    act(() => renderer.unmount());
  });

  it("aborts active Pass-1 scan cleanly on app background and persists partial checkpoint", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const draft = createSampleGame({
      id: "game-background-1",
      analysisStatus: "none",
      analysisCheckpointPly: 0,
      whiteAccuracy: undefined,
      blackAccuracy: undefined,
      puzzleCount: 0
    });
    store.upsertImportedGames([draft], draft.createdAt);
    const unanalyzed = store.getImportedGame(draft.id)!;

    let callCount = 0;
    let releaseBlockedCall: (() => void) | undefined;
    const abortedSignals: boolean[] = [];

    const engine: GameReviewLiveEngine = {
      analyze: (req) => {
        callCount += 1;
        req.signal?.addEventListener("abort", () => {
          abortedSignals.push(true);
        });
        // Resolve first 3 positions immediately (2 plies evaluated), then stall on the 4th.
        if (callCount <= 3) {
          return Promise.resolve([
            {
              move: "e2e4",
              pv: ["e2e4"],
              multipv: 1,
              depth: 12,
              score: { kind: "cp", sideToMoveCentipawns: 15, whiteCentipawns: 15 }
            }
          ]);
        }
        return new Promise<EngineAnalysisLine[]>((resolve, reject) => {
          releaseBlockedCall = () => resolve([]);
          req.signal?.addEventListener("abort", () => {
            const abortError = new Error("Aborted");
            abortError.name = "AbortError";
            reject(abortError);
          });
        });
      }
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              checkpointIntervalPlies={10}
              engine={engine}
              game={unanalyzed}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    await flushAsync(10);
    expect(callCount).toBe(4);

    // Emit AppState background transition
    act(() => {
      (AppState as unknown as { __emit: (state: string) => void }).__emit("background");
    });
    await flushAsync(8);

    expect(abortedSignals.length).toBeGreaterThanOrEqual(1);
    const persisted = store.getImportedGame(draft.id);
    expect(persisted?.analysisStatus).toBe("partial");
    expect(persisted?.analysisCheckpointPly).toBeGreaterThanOrEqual(2);
    expect(store.listGamePlyEvaluations(draft.id).length).toBeGreaterThanOrEqual(2);
    expect(findByTestId(renderer, "game-review-scan-paused")).toBeTruthy();

    const release = releaseBlockedCall as (() => void) | undefined;
    release?.();
    act(() => renderer.unmount());
  });

  it("renders two-column rail layout on tablet landscape and fires Practice CTA callback", () => {
    const { store, service, game } = setupAnalyzedStore();
    const onPractice = jest.fn();

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="dark">
          <PracticeViewportProvider value={{ width: 1024, height: 768, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              game={game}
              onPracticeGamePuzzles={onPractice}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    expect(findByTestId(renderer, "game-review-rail-layout")).toBeTruthy();
    act(() => {
      findByTestId(renderer, "game-review-practice-puzzles-cta").props.onPress();
    });
    expect(onPractice).toHaveBeenCalledWith(game.id);

    // Tapping a specific puzzle row in Game Summary opens that exact puzzle with all game puzzles ordered for prev/next navigation.
    const storedPuzzles = store.listUserPuzzles({ gameId: game.id });
    expect(storedPuzzles.length).toBeGreaterThanOrEqual(2);
    const secondPuzzle = storedPuzzles[1]!;
    onPractice.mockClear();
    act(() => {
      findByTestId(renderer, `summary-puzzle-open-${secondPuzzle.id}`).props.onPress();
    });
    expect(onPractice).toHaveBeenCalledWith(game.id, {
      puzzleIds: storedPuzzles.map((p) => p.id),
      initialIndex: 1
    });

    // Ensure Pressable buttons exist cleanly
    expect(renderer.root.findAllByType(Pressable).length).toBeGreaterThan(4);
    act(() => renderer.unmount());
  });

  it("renders move classification square badge, verdict strip, best-move arrow in Moves mode, and jumps across critical plies", () => {
    const { store, service, game } = setupAnalyzedStore();
    // Attach a bestMove to ply 7 (4. Qf3 missed_win -> h5f7#) to verify best-move arrow & verdict text.
    const existingEvals = store.listGamePlyEvaluations(game.id);
    const updatedEvals = existingEvals.map((item) =>
      item.ply === 7 ? { ...item, bestMove: "h5f7" } : item
    );
    store.saveGamePlyEvaluations(game.id, updatedEvals, {
      analysisStatus: "complete",
      analysisCheckpointPly: PARSED_SAMPLE.plies.length
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              animateKeyMomentJump={false}
              BoardComponent={MockReviewBoard}
              game={store.getImportedGame(game.id)!}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Top Key Moments | Moves segmented control is removed in unified flow.
    expect(queryByTestId(renderer, "game-review-mode-toggle")).toBeNull();

    // Starting at ply 1: verdict bar shows move verdict, Key › jumps to first critical ply (ply 6 blunder).
    expect(findByTestId(renderer, "game-review-verdict-bar")).toBeTruthy();
    act(() => {
      findByTestId(renderer, "game-review-next-critical").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
      PARSED_SAMPLE.plies[5]!.fenAfter
    );
    expect(findByTestId(renderer, "game-review-square-badge-blunder")).toBeTruthy();
    expect(queryByTestId(renderer, "game-review-key-moment-card")).toBeNull();

    // Key › again jumps to ply 7 (missed_win): shows square badge & Why? without spoiling Best move.
    act(() => {
      findByTestId(renderer, "game-review-next-critical").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
      PARSED_SAMPLE.plies[6]!.fenAfter
    );
    expect(findByTestId(renderer, "game-review-square-badge-missed_win")).toBeTruthy();
    expect(queryByTestId(renderer, "game-review-arrow-best-h5f7")).toBeNull();
    expect(textContent(findByTestId(renderer, "game-review-verdict-bar"))).toContain("Missed Win");
    expect(textContent(findByTestId(renderer, "game-review-verdict-bar"))).not.toContain("Qxf7#");
    expect(findByTestId(renderer, "game-review-why-button")).toBeTruthy();

    // Jump to ply 9 (blunder with cached Arrow Duel punishmentLine) and tap Why? to inspect opponent's refutation.
    jest.useFakeTimers();
    try {
      act(() => {
        findByTestId(renderer, "game-review-next-critical").props.onPress();
      });
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[8]!.fenAfter
      );
      act(() => {
        findByTestId(renderer, "game-review-why-button").props.onPress();
      });
      expect(findByTestId(renderer, "game-review-why-panel")).toBeTruthy();
      expect(textContent(findByTestId(renderer, "game-review-why-san"))).toContain("Nxe4");
      const fenAtStep1 = textContent(findByTestId(renderer, "mock-board-fen"));
      expect(fenAtStep1).not.toBe(PARSED_SAMPLE.plies[8]!.fenAfter);

      // Automatically plays through remaining punishment moves at Chess.com-style cadence.
      act(() => {
        jest.advanceTimersByTime(900);
      });
      const fenAtStep2 = textContent(findByTestId(renderer, "mock-board-fen"));
      expect(fenAtStep2).not.toBe(fenAtStep1);

      // Tapping any move chip in the punishment strip jumps straight to that position.
      act(() => {
        findByTestId(renderer, "game-review-why-step-1").props.onPress();
      });
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(fenAtStep1);

      act(() => {
        findByTestId(renderer, "game-review-why-step-0").props.onPress();
      });
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[8]!.fenAfter
      );

      // Close Why? panel snaps back to the blunder ply.
      act(() => {
        findByTestId(renderer, "game-review-why-close").props.onPress();
      });
      expect(queryByTestId(renderer, "game-review-why-panel")).toBeNull();
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[8]!.fenAfter
      );
    } finally {
      jest.useRealTimers();
    }

    // Single Next Key › button replaces ‹ Key / Key › and disables at the last key move (never wraps backwards).
    expect(queryByTestId(renderer, "game-review-prev-critical")).toBeNull();
    const nextCriticalBtn = findByTestId(renderer, "game-review-next-critical");
    expect(nextCriticalBtn.props.disabled).toBe(true);
    act(() => {
      nextCriticalBtn.props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
      PARSED_SAMPLE.plies[8]!.fenAfter
    );

    act(() => renderer.unmount());
  });

  it("emits move haptics on each move step when enabled and stays silent when disabled globally", () => {
    const { store, service, game } = setupAnalyzedStore();
    const moveFeedback = new FakeMoveFeedbackClient();
    service.saveSettings({
      ...service.getSettings(),
      moveFeedback: { hapticsEnabled: true, soundEnabled: false }
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              animateKeyMomentJump={false}
              BoardComponent={MockReviewBoard}
              game={game}
              moveFeedbackClient={moveFeedback}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Initial render does not trigger a move haptic.
    expect(moveFeedback.requests).toHaveLength(0);

    // Stepping forward fires a haptic for each move.
    act(() => {
      findByTestId(renderer, "game-review-step-next").props.onPress();
    });
    expect(moveFeedback.requests).toHaveLength(1);
    expect(moveFeedback.requests[0]).toEqual({
      cue: "move",
      playHaptic: true,
      playSound: false
    });

    // Disabling global Haptic feedback silences subsequent moves immediately.
    service.saveSettings({
      ...service.getSettings(),
      moveFeedback: { hapticsEnabled: false, soundEnabled: false }
    });
    act(() => {
      findByTestId(renderer, "game-review-step-next").props.onPress();
    });
    expect(moveFeedback.requests).toHaveLength(1);

    act(() => renderer.unmount());
  });

  it("fast-forwards step-by-step through intermediate moves on Key › and cancels immediately on manual step", () => {
    jest.useFakeTimers();
    try {
      const { store, service, game } = setupAnalyzedStore();
      let renderer!: TestRenderer.ReactTestRenderer;
      act(() => {
        renderer = TestRenderer.create(
          <ThemeProvider appearance="light">
            <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
              <GameReviewScreen
                animateKeyMomentJump={true}
                BoardComponent={MockReviewBoard}
                game={game}
                practiceService={service}
                store={store}
              />
            </PracticeViewportProvider>
          </ThemeProvider>
        );
      });

      // Starts at ply 1; tapping Key › begins fast-forwarding to ply 6 (first critical ply).
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[0]!.fenAfter
      );

      act(() => {
        findByTestId(renderer, "game-review-next-critical").props.onPress();
      });
      // Immediately steps 1 ply forward (ply 2) for instant visual feedback.
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[1]!.fenAfter
      );

      // Advance one tick -> ply 3
      act(() => {
        jest.advanceTimersByTime(110);
      });
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[2]!.fenAfter
      );

      // Advance remaining ticks -> arrives at ply 6 with square badge & pure review (no inline quiz)!
      act(() => {
        jest.runAllTimers();
      });
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[5]!.fenAfter
      );
      expect(findByTestId(renderer, "game-review-square-badge-blunder")).toBeTruthy();
      expect(queryByTestId(renderer, "game-review-key-moment-card")).toBeNull();

      // Now jump backwards from ply 6 to ply 1 via step-first after starting a jump to ply 9:
      // verify manual step cancels fast-forward immediately.
      act(() => {
        findByTestId(renderer, "game-review-next-critical").props.onPress();
      });
      act(() => {
        findByTestId(renderer, "game-review-step-first").props.onPress();
      });
      act(() => {
        jest.runAllTimers();
      });
      expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(
        PARSED_SAMPLE.plies[0]!.fenBefore
      );

      act(() => renderer.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not show Analysis paused · 99% when backgrounding after analysis has already completed", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const shortPgn = [
      '[Event "Blitz"]',
      '[White "Alice"]',
      '[Black "Bob"]',
      '[Result "*"]',
      '[TimeControl "300+0"]',
      "",
      "1. e4 e5 2. Nf3 Nc6 *"
    ].join("\n");
    const draft = createSampleGame({
      id: "game-complete-then-bg-1",
      pgn: shortPgn,
      analysisStatus: "none",
      analysisCheckpointPly: 0,
      whiteAccuracy: undefined,
      blackAccuracy: undefined,
      puzzleCount: 0
    });
    store.upsertImportedGames([draft], draft.createdAt);

    const engine: GameReviewLiveEngine = {
      analyze: async () => [
        {
          move: "e2e4",
          pv: ["e2e4"],
          multipv: 1,
          depth: 10,
          score: { kind: "cp", sideToMoveCentipawns: 15, whiteCentipawns: 15 }
        }
      ]
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              engine={engine}
              game={store.getImportedGame(draft.id)!}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    await flushAsync(20);
    expect(store.getImportedGame(draft.id)?.analysisStatus).toBe("complete");
    expect(queryByTestId(renderer, "game-review-scan-banner")).toBeNull();
    expect(queryByTestId(renderer, "game-review-scan-paused")).toBeNull();

    // Locking screen / backgrounding AFTER analysis finished must NOT flip to paused 99%.
    act(() => {
      (AppState as unknown as { __emit: (state: string) => void }).__emit("background");
    });
    await flushAsync(6);
    expect(queryByTestId(renderer, "game-review-scan-paused")).toBeNull();

    act(() => renderer.unmount());
  });

  it("ignores transient AppState inactive transitions and auto-resumes when returning active from background", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const shortPgn = [
      '[Event "Blitz"]',
      '[White "Alice"]',
      '[Black "Bob"]',
      '[Result "*"]',
      '[TimeControl "300+0"]',
      "",
      "1. e4 e5 2. Nf3 Nc6 *"
    ].join("\n");
    const draft = createSampleGame({
      id: "game-inactive-resume-1",
      pgn: shortPgn,
      analysisStatus: "none",
      analysisCheckpointPly: 0,
      whiteAccuracy: undefined,
      blackAccuracy: undefined,
      puzzleCount: 0
    });
    store.upsertImportedGames([draft], draft.createdAt);
    const unanalyzed = store.getImportedGame(draft.id)!;

    let callCount = 0;
    let blockedResolve: (() => void) | null = null;
    const engine: GameReviewLiveEngine = {
      analyze: (req) => {
        callCount += 1;
        if (callCount === 2) {
          return new Promise<EngineAnalysisLine[]>((resolve, reject) => {
            blockedResolve = () =>
              resolve([
                {
                  move: "e7e5",
                  pv: ["e7e5"],
                  multipv: 1,
                  depth: 10,
                  score: { kind: "cp", sideToMoveCentipawns: 15, whiteCentipawns: 15 }
                }
              ]);
            req.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        return Promise.resolve([
          {
            move: "e2e4",
            pv: ["e2e4"],
            multipv: 1,
            depth: 10,
            score: { kind: "cp", sideToMoveCentipawns: 15, whiteCentipawns: 15 }
          }
        ]);
      }
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              checkpointIntervalPlies={10}
              engine={engine}
              game={unanalyzed}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    await flushAsync(8);
    expect(callCount).toBe(2);

    // Transient iOS "inactive" (e.g. screenshot / Notification Center) must NOT pause the scan.
    act(() => {
      (AppState as unknown as { __emit: (state: string) => void }).__emit("inactive");
    });
    await flushAsync(6);
    expect(queryByTestId(renderer, "game-review-scan-paused")).toBeNull();

    // Real "background" pauses cleanly.
    act(() => {
      (AppState as unknown as { __emit: (state: string) => void }).__emit("background");
    });
    await flushAsync(8);
    expect(findByTestId(renderer, "game-review-scan-paused")).toBeTruthy();

    // Returning "active" auto-resumes and finishes the scan.
    act(() => {
      (AppState as unknown as { __emit: (state: string) => void }).__emit("active");
    });
    await flushAsync(20);
    expect(store.getImportedGame(draft.id)?.analysisStatus).toBe("complete");
    expect(queryByTestId(renderer, "game-review-scan-paused")).toBeNull();

    const release = blockedResolve as (() => void) | null;
    release?.();
    act(() => renderer.unmount());
  });

  it("requires inline confirmation before invoking onDeleteGame", () => {
    const { store, service, game } = setupAnalyzedStore();
    const onDeleteGame = jest.fn();

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              game={game}
              onDeleteGame={onDeleteGame}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    expect(queryByTestId(renderer, "game-review-delete-confirm")).toBeNull();
    act(() => {
      findByTestId(renderer, "game-review-delete-game").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-delete-confirm")).toBeTruthy();
    expect(onDeleteGame).not.toHaveBeenCalled();

    act(() => {
      findByTestId(renderer, "game-review-delete-confirm-submit").props.onPress();
    });
    expect(onDeleteGame).toHaveBeenCalledWith(game.id);
    act(() => renderer.unmount());
  });

  it("shows Recommended badge, criteria popover, and Add Recommended vs Add All in GameReviewSummaryCard", () => {
    const { store, service, game } = setupAnalyzedStore();
    const puzzles = store.listUserPuzzles({ gameId: game.id });
    expect(puzzles.length).toBeGreaterThan(0);

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    expect(findByTestId(renderer, "game-review-add-recommended-review")).toBeTruthy();
    expect(queryByTestId(renderer, "game-review-recommended-criteria")).toBeNull();
    act(() => {
      findByTestId(renderer, "game-review-recommended-info").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-recommended-criteria")).toBeTruthy();
    act(() => {
      findByTestId(renderer, "game-review-add-recommended-review").props.onPress();
    });
    expect(service.listReviewQueue().length).toBeGreaterThan(0);
    act(() => renderer.unmount());
  });

  it("counts distinct evaluated positions visited before leaving Game Review", () => {
    const { store, service, game } = setupAnalyzedStore();
    const onStudyFinished = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <GameReviewScreen BoardComponent={MockReviewBoard} game={game} initialPly={0}
            onBack={jest.fn()} onStudyFinished={onStudyFinished}
            practiceService={service} store={store} />
        </ThemeProvider>
      );
    });
    expect(onStudyFinished).not.toHaveBeenCalled();
    for (const ply of [1, 2, 3, 2]) {
      act(() => { findByTestId(renderer, `move-strip-ply-${ply}`).props.onPress(); });
    }
    act(() => { findByTestId(renderer, "game-review-back").props.onPress(); });
    expect(onStudyFinished).toHaveBeenCalledWith(3);
    act(() => renderer.unmount());
  });

  it("uses Puzzle-style centered full-height landscape rail with header inside the rail on iPad landscape", () => {
    const { store, service, game } = setupAnalyzedStore();

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 1366, height: 960, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              game={game}
              onBack={jest.fn()}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    const rail = findByTestId(renderer, "game-review-rail-layout");
    expect(rail).toBeTruthy();
    // Back button and engine toggle live inside the right rail in landscape (no full-width top bar).
    const backInRail = rail.findAll((node) => node.props.testID === "game-review-back");
    expect(backInRail.length).toBeGreaterThan(0);
    // Board utilizes full iPad landscape height (well above the old 540px cap).
    const boardFrame = findByTestId(renderer, "game-review-board-frame");
    const frameStyles = Array.isArray(boardFrame.props.style)
      ? Object.assign({}, ...boardFrame.props.style.filter(Boolean))
      : boardFrame.props.style;
    expect(frameStyles.width).toBeGreaterThanOrEqual(760);
    expect(frameStyles.height).toBe(frameStyles.width);

    act(() => renderer.unmount());
  });

  it("gates dev Re-analyze in GameReviewSummaryCard behind devToolsEnabled and reruns analysis from ply 0", async () => {
    const { store, service, game } = setupAnalyzedStore();
    expect(store.listGamePlyEvaluations(game.id).length).toBeGreaterThan(0);

    // Release mode (devToolsEnabled=false): Re-analyze button must not render.
    let releaseRenderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      releaseRenderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              devToolsEnabled={false}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });
    // Without an engine, Re-analyze is hidden.
    expect(queryByTestId(releaseRenderer, "game-review-dev-reanalyze")).toBeNull();
    act(() => releaseRenderer.unmount());

    // Normal release mode (devToolsEnabled=false) WITH an engine: manual single-game Re-analyze IS available to users (#880).
    let analyzeCalls = 0;
    const engine: GameReviewLiveEngine = {
      analyze: jest.fn(async (_request: EngineSearchRequest): Promise<EngineAnalysisLine[]> => {
        analyzeCalls += 1;
        return [
          {
            multipv: 1,
            depth: 10,
            move: "e2e4",
            pv: ["e2e4", "e7e5"],
            score: { kind: "cp", whiteCentipawns: 25, sideToMoveCentipawns: 25 }
          }
        ];
      })
    };

    let devRenderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      devRenderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              devToolsEnabled={false}
              engine={engine}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Already analyzed game should not call engine on mount.
    await flushAsync(4);
    expect(analyzeCalls).toBe(0);

    const reanalyzeButton = findByTestId(devRenderer, "game-review-dev-reanalyze");
    expect(reanalyzeButton).toBeTruthy();

    act(() => {
      reanalyzeButton.props.onPress();
    });

    // Wait for fresh Pass-1 -> Pass-2 pipeline to complete across all plies.
    await flushAsync(30);
    expect(analyzeCalls).toBeGreaterThanOrEqual(PARSED_SAMPLE.plies.length);
    expect(store.getImportedGame(game.id)?.analysisStatus).toBe("complete");
    expect(store.listGamePlyEvaluations(game.id).length).toBe(PARSED_SAMPLE.plies.length);

    act(() => devRenderer.unmount());
  });

  it("disables built-in Chessboard coordinates so BoardCoordinateOverlay does not draw doubled labels", async () => {
    const { store, service, game } = setupAnalyzedStore();

    let capturedProps: GameReviewBoardProps | null = null;
    function CapturingBoard(props: GameReviewBoardProps): React.JSX.Element {
      capturedProps = props;
      return <MockReviewBoard {...props} />;
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={CapturingBoard}
              game={game}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });
    await flushAsync(4);

    expect(capturedProps).not.toBeNull();
    expect(capturedProps!.withLetters).toBe(false);
    expect(capturedProps!.withNumbers).toBe(false);
    // BoardCoordinateOverlay renders each rank and file label once inside the board frame.
    const boardFrame = findByTestId(renderer, "game-review-board-frame");
    const boardTexts = boardFrame.findAllByType(Text).map((node) => node.props.children);
    expect(boardTexts.filter((label) => label === "a")).toHaveLength(1);
    expect(boardTexts.filter((label) => label === "8")).toHaveLength(1);

    act(() => renderer.unmount());
  });

  it("renders localized Game Review error states instead of raw English engine/parse errors", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const badPgnGame = createSampleGame({
      id: "game-bad-pgn",
      pgn: "1. Zz9 ??? invalid",
      analysisStatus: "none"
    });
    store.upsertImportedGames([badPgnGame], badPgnGame.createdAt);

    let badRenderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      badRenderer = TestRenderer.create(
        <I18nProvider languagePreference="zh-Hans" preferredLanguages={["zh-Hans-CN"]}>
          <ThemeProvider appearance="light">
            <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
              <GameReviewScreen
                BoardComponent={MockReviewBoard}
                game={store.getImportedGame(badPgnGame.id)!}
                practiceService={service}
                store={store}
              />
            </PracticeViewportProvider>
          </ThemeProvider>
        </I18nProvider>
      );
    });
    await flushAsync(4);
    expect(textContent(findByTestId(badRenderer, "game-review-parse-error"))).toBe(
      translate("zh-Hans", "games.error.invalidPgn")
    );
    act(() => badRenderer.unmount());

    const failingEngine: GameReviewLiveEngine = {
      analyze: () => Promise.reject(new Error("Raw English Stockfish failure"))
    };
    const { store: okStore, service: okService, game: okGame } = setupAnalyzedStore();
    let engineRenderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      engineRenderer = TestRenderer.create(
        <I18nProvider languagePreference="zh-Hans" preferredLanguages={["zh-Hans-CN"]}>
          <ThemeProvider appearance="light">
            <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
              <GameReviewScreen
                BoardComponent={MockReviewBoard}
                engine={failingEngine}
                game={okGame}
                initialFreeAnalysisOpen
                practiceService={okService}
                store={okStore}
              />
            </PracticeViewportProvider>
          </ThemeProvider>
        </I18nProvider>
      );
    });
    await flushAsync(8);
    expect(textContent(findByTestId(engineRenderer, "game-review-engine-panel-error"))).toBe(
      translate("zh-Hans", "gameReview.engine.unavailable")
    );
    act(() => engineRenderer.unmount());
  });

  it("preserves pass1_done status when foreground analysis is interrupted during Pass-2 (#872)", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const rawGame = createSampleGame({
      id: "chess_com:pass2-interrupt",
      analysisStatus: "pass1_done"
    });
    store.upsertImportedGames([rawGame], "2026-12-06T12:00:00.000Z");
    const game = store.getImportedGame(rawGame.id)!;

    // Seed Pass-1 evaluations as complete (pass1_done), then hang Pass-2 until unmount aborts it:
    const storedEvals = buildSamplePlyEvals(game.id);
    store.saveGamePlyEvaluations(game.id, storedEvals, {
      analysisStatus: "pass1_done",
      analysisCheckpointPly: storedEvals[storedEvals.length - 1]!.ply,
      whiteAccuracy: 80,
      blackAccuracy: 75
    });

    const hangingPass2Engine: GameReviewLiveEngine = {
      analyze: (request) =>
        new Promise<EngineAnalysisLine[]>((_resolve, reject) => {
          request.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        })
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              engine={hangingPass2Engine}
              game={store.getImportedGame(game.id)!}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });
    await flushAsync(6);
    expect(queryByTestId(renderer, "game-review-summary-puzzles")).toBeNull();
    act(() => renderer.unmount());
    await flushAsync(4);

    // Interrupting Pass-2 must NEVER downgrade pass1_done back to partial!
    expect(store.getImportedGame(game.id)?.analysisStatus).toBe("pass1_done");
  });

  it("renders book (B) and great (!) classifications in MoveListStrip, MoveVerdictStrip, and Summary (#877)", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const rawGame = createSampleGame({
      id: "chess_com:great-book-render",
      analysisStatus: "complete"
    });
    store.upsertImportedGames([rawGame], "2026-12-06T12:00:00.000Z");
    const game = store.getImportedGame(rawGame.id)!;

    const evals = buildSamplePlyEvals(game.id).map((item, idx) =>
      idx === 0
        ? { ...item, classification: "book" as const }
        : idx === 2
          ? { ...item, classification: "great" as const, deepVerified: true }
          : item
    );
    store.saveGamePlyEvaluations(game.id, evals, {
      analysisStatus: "complete",
      analysisCheckpointPly: evals[evals.length - 1]!.ply,
      whiteAccuracy: 91,
      blackAccuracy: 82
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              BoardComponent={MockReviewBoard}
              game={store.getImportedGame(game.id)!}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });
    await flushAsync(4);

    // Select ply 1 (book) and ply 3 (great) to verify verdict strip & summary counts render cleanly
    const ply1Chip = findByTestId(renderer, "move-strip-ply-1");
    act(() => ply1Chip.props.onPress());
    await flushAsync(2);
    expect(textContent(findByTestId(renderer, "game-review-verdict-bar"))).toContain(
      translate("en", "gameReview.classification.book")
    );

    const ply3Chip = findByTestId(renderer, "move-strip-ply-3");
    act(() => ply3Chip.props.onPress());
    await flushAsync(2);
    expect(textContent(findByTestId(renderer, "game-review-verdict-bar"))).toContain(
      translate("en", "gameReview.classification.great")
    );

    act(() => renderer.unmount());
  });

  it("retains a verified Best verdict when the ongoing puzzle scan completes", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const draft = createSampleGame({ id: "lichess:best-during-scan" });
    store.upsertImportedGames([draft], draft.playedAt);
    store.saveGamePlyEvaluations(draft.id, buildSamplePlyEvals(draft.id), {
      analysisStatus: "pass1_done", analysisCheckpointPly: PARSED_SAMPLE.plies.length
    });
    const game = store.getImportedGame(draft.id)!;
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const engine: GameReviewLiveEngine = {
      async analyze(req) {
        if (req.priority !== "interactive") {
          await gate;
          return [];
        }
        return [{ move: "g8f6", pv: ["g8f6"], multipv: 1, depth: req.depth ?? 16,
          score: { kind: "cp", sideToMoveCentipawns: 25, whiteCentipawns: -25 } }];
      }
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen BoardComponent={MockReviewBoard} initialPly={6}
              engine={engine} game={game} practiceService={service} store={store} />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });
    await flushAsync(4);
    act(() => { findByTestId(renderer, "game-review-best-button").props.onPress(); });
    await flushAsync(4);
    expect(store.getImportedGame(game.id)?.analysisStatus).toBe("pass1_done");
    expect(queryByTestId(renderer, "game-review-best-button")).toBeNull();
    finish();
    await flushAsync(12);
    expect(store.getImportedGame(game.id)?.analysisStatus).toBe("complete");
    expect(store.listGamePlyEvaluations(game.id).find(row => row.ply === 6)).toMatchObject({
      classification: "best", bestMove: "g8f6", deepVerified: true
    });
    act(() => renderer.unmount());
  });

  it.each([["g7g6", "g6"], ["g8f6", "Nf6"]])("looks up missing Best %s, retries and reuses the position", async (move, san) => {
    const { store, service, game } = setupAnalyzedStore();
    const analyze = jest.fn(async (req: EngineSearchRequest): Promise<EngineAnalysisLine[]> => {
      expect(req.fen).toBe(PARSED_SAMPLE.plies[5]!.fenBefore);
      return [{ move, pv: [move], multipv: 1, depth: 16,
        score: { kind: "cp", sideToMoveCentipawns: 25, whiteCentipawns: -25 } }];
    }).mockRejectedValueOnce(new Error("interrupted"));
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen BoardComponent={MockReviewBoard} initialPly={6}
              engine={{ analyze }} game={game} practiceService={service} store={store} />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });
    const tap = () => act(() => { findByTestId(renderer, "game-review-best-button").props.onPress(); });
    expect(analyze).not.toHaveBeenCalled();
    tap();
    await flushAsync(4);
    expect(textContent(findByTestId(renderer, "game-review-best-button"))).toContain("Retry");
    tap();
    await flushAsync(4);
    if (move === "g8f6") {
      expect(analyze).toHaveBeenCalledTimes(3);
      expect(analyze.mock.calls[2]?.[0]).toMatchObject({ depth: 22, nodes: 1500000, multiPv: 2 });
      expect(textContent(findByTestId(renderer, "game-review-verdict-bar"))).toContain(
        translate("en", "gameReview.classification.best")
      );
      expect(queryByTestId(renderer, "game-review-best-button")).toBeNull();
      expect(queryByTestId(renderer, "game-review-why-button")).toBeNull();
      expect(store.listGamePlyEvaluations(game.id).find(row => row.ply === 6)?.classification).toBe("best");
      act(() => renderer.unmount());
      return;
    }
    expect(textContent(findByTestId(renderer, "game-review-best-move-label"))).toContain(san);
    expect(findByTestId(renderer, "game-review-eval-bar").props.accessibilityLabel).toContain("48");
    tap();
    expect(findByTestId(renderer, "game-review-eval-bar").props.accessibilityLabel).toContain("96");
    tap();
    await flushAsync(4);
    expect(analyze).toHaveBeenCalledTimes(2);
    act(() => renderer.unmount());
  });

  it("reveals stored Best move with contrastive green/red board arrows on tap at zero engine cost (#879)", async () => {
    const { store, service, game } = setupAnalyzedStore();
    const existingEvals = store.listGamePlyEvaluations(game.id);
    const updatedEvals = existingEvals.map((item) => {
      if (item.ply === 7) {
        return { ...item, bestMove: "h5f7" };
      }
      if (item.ply === 9) {
        return { ...item, bestMove: "f3d1" };
      }
      return item;
    });
    store.saveGamePlyEvaluations(game.id, updatedEvals, {
      analysisStatus: "complete",
      analysisCheckpointPly: PARSED_SAMPLE.plies.length
    });

    let analyzeCalls = 0;
    const trackingEngine: GameReviewLiveEngine = {
      analyze: async () => {
        analyzeCalls += 1;
        return [];
      }
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider appearance="light">
          <PracticeViewportProvider value={{ width: 390, height: 844, fontScale: 1 }}>
            <GameReviewScreen
              animateKeyMomentJump={false}
              BoardComponent={MockReviewBoard}
              engine={trackingEngine}
              game={store.getImportedGame(game.id)!}
              practiceService={service}
              store={store}
            />
          </PracticeViewportProvider>
        </ThemeProvider>
      );
    });

    // Ply 1 is "best": Best reveal button is hidden.
    expect(queryByTestId(renderer, "game-review-best-button")).toBeNull();
    expect(queryByTestId(renderer, "game-review-best-move-label")).toBeNull();

    // Ply 6 is "blunder" without a stored bestMove: offer a lazy lookup.
    act(() => {
      findByTestId(renderer, "move-strip-ply-6").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-best-button")).toBeTruthy();

    // Ply 9 is "blunder" (Qc3) with bestMove "f3d1" (Qd1): non-spoiler default hides answer & arrows.
    act(() => {
      findByTestId(renderer, "move-strip-ply-9").props.onPress();
    });
    const ply9 = PARSED_SAMPLE.plies[8]!;
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(ply9.fenAfter);
    expect(findByTestId(renderer, "game-review-best-button")).toBeTruthy();
    expect(queryByTestId(renderer, "game-review-best-move-label")).toBeNull();
    expect(queryByTestId(renderer, "game-review-arrow-overlay")).toBeNull();
    expect(findByTestId(renderer, "game-review-square-badge-blunder")).toBeTruthy();

    // Tap Best -> shows fenBefore, green best arrow (f3d1), red blunder arrow (f3c3), Best: Qd1, zero engine calls.
    act(() => {
      findByTestId(renderer, "game-review-best-button").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-eval-bar").props.accessibilityLabel).toContain("44");
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(ply9.fenBefore);
    expect(textContent(findByTestId(renderer, "game-review-best-move-label"))).toContain("Qd1");
    expect(findByTestId(renderer, "game-review-arrow-best-f3d1")).toBeTruthy();
    expect(findByTestId(renderer, "game-review-arrow-blunder-f3c3")).toBeTruthy();
    expect(queryByTestId(renderer, "game-review-square-badge-blunder")).toBeNull();
    expect(queryByTestId(renderer, "game-review-engine-panel")).toBeNull();
    expect(analyzeCalls).toBe(0);

    // Tap Best again -> collapses back to fenAfter and removes arrows.
    act(() => {
      findByTestId(renderer, "game-review-best-button").props.onPress();
    });
    expect(textContent(findByTestId(renderer, "mock-board-fen"))).toBe(ply9.fenAfter);
    expect(queryByTestId(renderer, "game-review-best-move-label")).toBeNull();
    expect(queryByTestId(renderer, "game-review-arrow-overlay")).toBeNull();
    expect(findByTestId(renderer, "game-review-square-badge-blunder")).toBeTruthy();

    // Mutual exclusivity with Why?: opening Why? dismisses Best, and opening Best dismisses Why?.
    act(() => {
      findByTestId(renderer, "game-review-best-button").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-arrow-best-f3d1")).toBeTruthy();
    act(() => {
      findByTestId(renderer, "game-review-why-button").props.onPress();
    });
    expect(findByTestId(renderer, "game-review-why-panel")).toBeTruthy();
    expect(queryByTestId(renderer, "game-review-best-move-label")).toBeNull();
    expect(queryByTestId(renderer, "game-review-arrow-best-f3d1")).toBeNull();

    act(() => {
      findByTestId(renderer, "game-review-best-button").props.onPress();
    });
    expect(queryByTestId(renderer, "game-review-why-panel")).toBeNull();
    expect(findByTestId(renderer, "game-review-arrow-best-f3d1")).toBeTruthy();

    // Stepping to another ply resets Best reveal cleanly.
    act(() => {
      findByTestId(renderer, "game-review-step-prev").props.onPress();
    });
    expect(queryByTestId(renderer, "game-review-best-move-label")).toBeNull();
    expect(queryByTestId(renderer, "game-review-arrow-overlay")).toBeNull();
    expect(analyzeCalls).toBe(0);

    act(() => renderer.unmount());
  });
});
