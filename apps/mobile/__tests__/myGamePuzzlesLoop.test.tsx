import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import {
  type ExtractedGamePuzzle,
  type ImportedGameDraft
} from "../../../packages/core/src/index.ts";
import { MemoryStore, PracticeService } from "../../../packages/storage/src/index.ts";
import {
  GamesHubScreen,
  type MyGamePuzzlesLaunchOptions
} from "../src/components/games/GamesHubScreen.tsx";
import { PracticePocScreen } from "../src/components/PracticePocScreen.tsx";
import { createTestMobilePlatformCapabilities } from "../src/testing/testMobilePlatformCapabilities.ts";
import { ThemeProvider } from "../src/theme/index.ts";

function makeDraft(index: number, timeClass: "blitz" | "rapid"): ImportedGameDraft {
  return {
    id: `https://www.chess.com/game/live/loop-${index}`,
    platform: "chess_com",
    username: "HeroUser",
    userColor: "w",
    playedAt: `2026-11-2${index}T12:00:00.000Z`,
    timeControl: timeClass === "blitz" ? "300+0" : "600+0",
    timeClass,
    rated: true,
    url: `https://www.chess.com/game/live/loop-${index}`,
    white: { username: "HeroUser", rating: 1550, isAi: false },
    black: { username: `Rival${index}`, rating: 1560, isAi: false },
    winner: "b",
    termination: "mate",
    eco: "A00",
    opening: "Fool's Opening",
    pgn: `[Event "Live"]\n[White "HeroUser"]\n[Black "Rival${index}"]\n[Result "0-1"]\n[TimeControl "${timeClass === "blitz" ? "300+0" : "600+0"}"]\n\n1. f3 e5 2. g4 Qh4# 0-1`
  };
}

const LOOP_ARROW_DUEL_FENS = [
  "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
  "rnbqkbnr/ppp1pppp/8/3p4/4P3/5P2/PPPP2PP/RNBQKBNR w KQkq - 0 2",
  "rnbqkbnr/pp1ppppp/8/2p5/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2"
] as const;

function makeArrowDuelPuzzle(index: number): ExtractedGamePuzzle {
  const fen = LOOP_ARROW_DUEL_FENS[(index - 1) % LOOP_ARROW_DUEL_FENS.length]!;
  return {
    idSeed: `loop-ad-${index}`,
    ply: 3,
    moveNumber: 2,
    puzzleKind: "arrow_duel",
    momentKind: "own_mistake_punished",
    userColor: "w",
    puzzleColor: "w",
    initialFen: fen,
    solutionMoves: ["g2g4", "d8h4"],
    prevCp: 0,
    cp: -10000,
    winChanceSwing: 0.95,
    arrowDuel: {
      bestMove: "e2e4",
      blunderMove: "g2g4",
      bestEvalWhite: 10,
      blunderEvalWhite: -10000,
      punishmentLine: ["d8h4"],
      decisionFen: fen
    },
    themes: ["fork", "mateIn1"],
    lengthTag: "oneMove",
    phaseTag: "opening",
    clockRemainingSec: 9,
    timeSpentSec: 1.5,
    caliberScore: 90
  };
}

function makeLinePuzzle(index: number): ExtractedGamePuzzle {
  return {
    idSeed: `loop-line-${index}`,
    ply: 2,
    moveNumber: 2,
    puzzleKind: "line",
    momentKind: "opponent_mistake_missed",
    userColor: "w",
    puzzleColor: "w",
    initialFen: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
    solutionMoves: ["d8h4"],
    prevCp: 0,
    cp: 10000,
    winChanceSwing: 0.95,
    themes: ["fork"],
    lengthTag: "oneMove",
    phaseTag: "opening",
    clockRemainingSec: 120,
    timeSpentSec: 12,
    caliberScore: 85
  };
}

function renderWithTheme(element: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<ThemeProvider>{element}</ThemeProvider>);
  });
  return renderer;
}

function findByTestID(root: ReactTestInstance, testID: string): ReactTestInstance | null {
  return root.findAll((node) => node.props?.testID === testID)[0] ?? null;
}

describe("Wave 4 My Game Puzzles closed-loop experience (#768)", () => {
  test("InGameDiagnosisCard stays hidden for <3 analyzed games and appears with blindspot drill for >=3", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const launches: Array<MyGamePuzzlesLaunchOptions | undefined> = [];

    // Seed 2 analyzed games -> diagnosis card must remain hidden
    service.upsertImportedGames([makeDraft(1, "blitz"), makeDraft(2, "rapid")]);
    for (const id of [
      "https://www.chess.com/game/live/loop-1",
      "https://www.chess.com/game/live/loop-2"
    ]) {
      service.saveGamePlyEvaluations(id, [], {
        analysisStatus: "complete",
        analysisCheckpointPly: 4,
        whiteAccuracy: 74,
        blackAccuracy: 88
      });
    }

    const rendererSmall = renderWithTheme(
      <GamesHubScreen
        service={service}
        onOpenGameReview={jest.fn()}
        onPracticeMyGamePuzzles={(opts) => launches.push(opts)}
      />
    );
    expect(findByTestID(rendererSmall.root, "games-diagnosis-card")).toBeNull();
    act(() => rendererSmall.unmount());

    // Add a 3rd analyzed game with Arrow Duel + Line puzzles -> diagnosis & mode buttons appear
    service.upsertImportedGames([makeDraft(3, "blitz")]);
    service.saveGamePlyEvaluations("https://www.chess.com/game/live/loop-3", [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 4,
      whiteAccuracy: 68,
      blackAccuracy: 91
    });
    service.replaceGameUserPuzzles(
      "https://www.chess.com/game/live/loop-1",
      [makeArrowDuelPuzzle(1), makeLinePuzzle(1)],
      { opponentName: "Rival1", timeClass: "blitz" }
    );
    service.replaceGameUserPuzzles(
      "https://www.chess.com/game/live/loop-2",
      [makeArrowDuelPuzzle(2)],
      { opponentName: "Rival2", timeClass: "rapid" }
    );
    service.replaceGameUserPuzzles(
      "https://www.chess.com/game/live/loop-3",
      [makeArrowDuelPuzzle(3)],
      { opponentName: "Rival3", timeClass: "blitz" }
    );

    const rendererFull = renderWithTheme(
      <GamesHubScreen
        service={service}
        onOpenGameReview={jest.fn()}
        onPracticeMyGamePuzzles={(opts) => launches.push(opts)}
      />
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(findByTestID(rendererFull.root, "games-diagnosis-card")).not.toBeNull();
    expect(findByTestID(rendererFull.root, "games-diagnosis-clock")).not.toBeNull();
    expect(findByTestID(rendererFull.root, "games-diagnosis-time-classes")).toBeNull();

    // Tapping a blindspot motif chip on Games view launches theme-filtered My Game Puzzles
    const forkChip = findByTestID(rendererFull.root, "games-diagnosis-blindspot-fork");
    expect(forkChip).not.toBeNull();
    act(() => {
      forkChip!.props.onPress();
    });
    expect(launches[0]).toEqual({ themes: ["fork"] });

    // Switch to the Puzzles view: redundant quick-launch mode buttons are omitted;
    // mode filtering lives in the filter drawer and feeds the primary Practice CTA.
    const puzzlesTabBtn = findByTestID(rendererFull.root, "games-hub-view-puzzles");
    expect(puzzlesTabBtn).not.toBeNull();
    act(() => {
      puzzlesTabBtn!.props.onPress();
    });

    expect(findByTestID(rendererFull.root, "games-practice-arrow-duel")).toBeNull();
    expect(findByTestID(rendererFull.root, "games-practice-lines")).toBeNull();

    // Expand filter drawer, filter to Arrow Duel, and tap primary CTA
    const filterToggle = findByTestID(rendererFull.root, "games-filter-toggle");
    expect(filterToggle).not.toBeNull();
    act(() => {
      filterToggle!.props.onPress();
    });
    const arrowDuelFilter = findByTestID(rendererFull.root, "games-filter-puzzle-kind-arrow_duel");
    expect(arrowDuelFilter).not.toBeNull();
    act(() => {
      arrowDuelFilter!.props.onPress();
    });
    const practiceCta = findByTestID(rendererFull.root, "games-practice-puzzles-cta");
    expect(practiceCta).not.toBeNull();
    act(() => {
      practiceCta!.props.onPress();
    });
    expect(launches[1]?.puzzleIds).toHaveLength(3);

    // Filter to Standard and tap primary CTA
    const lineFilter = findByTestID(rendererFull.root, "games-filter-puzzle-kind-line");
    expect(lineFilter).not.toBeNull();
    act(() => {
      lineFilter!.props.onPress();
    });
    act(() => {
      findByTestID(rendererFull.root, "games-practice-puzzles-cta")!.props.onPress();
    });
    expect(launches[2]?.puzzleIds).toHaveLength(1);

    act(() => rendererFull.unmount());
  });

  test("Practice Home surfaces From Your Games entry when user puzzles exist and session provenance jumps to Game Review", () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const game = makeDraft(1, "blitz");
    service.upsertImportedGames([game]);
    service.saveGamePlyEvaluations(game.id, [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 4,
      whiteAccuracy: 71,
      blackAccuracy: 90
    });
    service.replaceGameUserPuzzles(game.id, [makeArrowDuelPuzzle(1)], {
      opponentName: "Rival1",
      timeClass: "blitz"
    });

    const capabilities = createTestMobilePlatformCapabilities({ practiceService: service });
    const renderer = renderWithTheme(<PracticePocScreen platformCapabilities={capabilities} />);

    // Quick entry appears inside Practice Home's primary column when user puzzles > 0
    const primaryColumn = findByTestID(renderer.root, "practice-home-primary-column");
    expect(primaryColumn).not.toBeNull();
    const quickEntry = findByTestID(primaryColumn!, "practice-home-my-game-puzzles");
    expect(quickEntry).not.toBeNull();

    // Launch My Game Puzzles session directly from Practice Home
    act(() => {
      quickEntry!.props.onPress();
    });

    // Opens open-ended Replay session (not a timed Sprint) with source-game provenance link
    const provenance = findByTestID(renderer.root, "review-open-source-game");
    expect(provenance).not.toBeNull();

    // Tapping the provenance pill opens the exact source game in Game Review
    act(() => {
      provenance!.props.onPress();
    });

    expect(findByTestID(renderer.root, "game-review-screen")).not.toBeNull();
    act(() => renderer.unmount());
  });

  test("line replay explains switching sides to punish your own mistake", () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const game = makeDraft(1, "blitz");
    service.upsertImportedGames([game]);
    service.saveGamePlyEvaluations(game.id, [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 4,
      whiteAccuracy: 71,
      blackAccuracy: 90
    });
    service.replaceGameUserPuzzles(game.id, [{
      ...makeLinePuzzle(1), momentKind: "own_blunder_punished", puzzleColor: "b",
      initialFen: LOOP_ARROW_DUEL_FENS[0]!, solutionMoves: ["g2g4", "d8h4"]
    }], {
      opponentName: "Rival1",
      timeClass: "blitz"
    });

    const capabilities = createTestMobilePlatformCapabilities({ practiceService: service });
    const renderer = renderWithTheme(<PracticePocScreen platformCapabilities={capabilities} />);

    act(() => {
      findByTestID(renderer.root, "practice-home-my-game-puzzles")!.props.onPress();
    });
    expect(findByTestID(renderer.root, "practice-prompt-hint")?.props.children).toContain("as the opponent");
    act(() => renderer.unmount());
  });

  test("exiting a My Game Puzzle returns to Puzzles sub-tab when launched from Puzzles and to Practice Home when launched from Practice Home", () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const game = makeDraft(1, "blitz");
    service.upsertImportedGames([game]);
    service.saveGamePlyEvaluations(game.id, [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 4,
      whiteAccuracy: 71,
      blackAccuracy: 90
    });
    const storedPuzzles = service.replaceGameUserPuzzles(game.id, [makeArrowDuelPuzzle(1)], {
      opponentName: "Rival1",
      timeClass: "blitz"
    });

    const capabilities = createTestMobilePlatformCapabilities({ practiceService: service });
    const renderer = renderWithTheme(<PracticePocScreen platformCapabilities={capabilities} />);

    // 1. Launch from Practice Home -> exit Replay -> returns to Practice Home.
    act(() => {
      findByTestID(renderer.root, "practice-home-my-game-puzzles")!.props.onPress();
    });
    expect(findByTestID(renderer.root, "review-exit")).not.toBeNull();
    act(() => {
      findByTestID(renderer.root, "review-exit")!.props.onPress();
    });
    expect(findByTestID(renderer.root, "practice-home-my-game-puzzles")).not.toBeNull();

    // 2. Navigate to Games tab -> switch to Puzzles sub-tab -> open puzzle -> exit Replay -> stays on Puzzles sub-tab.
    act(() => {
      findByTestID(renderer.root, "games-tab")!.props.onPress();
    });
    act(() => {
      findByTestID(renderer.root, "games-hub-view-puzzles")!.props.onPress();
    });
    expect(findByTestID(renderer.root, "games-puzzles-view")).not.toBeNull();

    act(() => {
      findByTestID(renderer.root, `games-puzzle-play-${storedPuzzles[0]!.id}`)!.props.onPress();
    });
    expect(findByTestID(renderer.root, "review-exit")).not.toBeNull();

    act(() => {
      findByTestID(renderer.root, "review-exit")!.props.onPress();
    });
    expect(findByTestID(renderer.root, "games-puzzles-view")).not.toBeNull();
    act(() => renderer.unmount());
  });

  test("wrong choice on a 1-ply punishment Arrow Duel in Replay shows Solved after opponent punishment plays", async () => {
    jest.useFakeTimers();
    try {
      const store = new MemoryStore();
      const service = new PracticeService(store);
      const game = makeDraft(1, "blitz");
      service.upsertImportedGames([game]);
      service.replaceGameUserPuzzles(game.id, [makeArrowDuelPuzzle(1)], {
        opponentName: "Rival1",
        timeClass: "blitz"
      });

      const capabilities = createTestMobilePlatformCapabilities({ practiceService: service });
      const renderer = renderWithTheme(<PracticePocScreen platformCapabilities={capabilities} />);

      act(() => {
        findByTestID(renderer.root, "practice-home-my-game-puzzles")!.props.onPress();
      });

      const board = findByTestID(renderer.root, "mock-chessboard");
      expect(board).not.toBeNull();

      // Play the wrong Arrow Duel move (g2g4); punishment is 1 ply (d8h4#)
      await act(async () => {
        board!.props.onMove({
          move: { from: "g2", to: "g4" },
          state: { fen: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2" }
        });
        await jest.advanceTimersByTimeAsync(5000);
      });

      expect(findByTestID(renderer.root, "practice-prompt-solved-overlay")).not.toBeNull();
      act(() => renderer.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  test("wrong choice on a 3-ply multi-solution Arrow Duel (Nxc6 bxc6 Bxd6) continues guided punishment through Bxd6 before completing", async () => {
    jest.useFakeTimers();
    try {
      const store = new MemoryStore();
      const service = new PracticeService(store);
      const game = makeDraft(2, "blitz");
      service.upsertImportedGames([game]);
      const decisionFen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
      service.replaceGameUserPuzzles(
        game.id,
        [
          {
            idSeed: "move13-3ply-multi-solution",
            ply: 25,
            moveNumber: 13,
            puzzleKind: "arrow_duel",
            momentKind: "own_blunder_punished",
            userColor: "b",
            puzzleColor: "b",
            initialFen: decisionFen,
            solutionMoves: ["b8c6", "d4c6", "b7c6", "g3d6"],
            prevCp: -10,
            cp: 500,
            winChanceSwing: 0.65,
            arrowDuel: {
              bestMove: "d6g3",
              blunderMove: "b8c6",
              bestEvalWhite: 10,
              blunderEvalWhite: 500,
              punishmentLine: ["d4c6", "b7c6", "g3d6"],
              decisionFen
            },
            themes: ["hangingPiece"],
            lengthTag: "short",
            phaseTag: "middlegame",
            caliberScore: 90,
            estimatedRating: 1450,
            ratingSource: "sf_heuristic_v1"
          }
        ],
        {
          opponentName: "1MohitVerma",
          timeClass: "blitz"
        }
      );

      const capabilities = createTestMobilePlatformCapabilities({ practiceService: service });
      const renderer = renderWithTheme(<PracticePocScreen platformCapabilities={capabilities} />);

      act(() => {
        findByTestID(renderer.root, "practice-home-my-game-puzzles")!.props.onPress();
      });

      const board = findByTestID(renderer.root, "mock-chessboard");
      expect(board).not.toBeNull();

      // 1. Play wrong arrow (13...Nc6); White auto-plays Nxc6, but puzzle MUST NOT complete yet!
      await act(async () => {
        board!.props.onMove({
          move: { from: "b8", to: "c6" },
          state: { fen: "r2q1rk1/pp3ppp/2nbp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R w KQ - 1 14" }
        });
        await jest.advanceTimersByTimeAsync(5000);
      });

      expect(findByTestID(renderer.root, "practice-prompt-solved-overlay")).toBeNull();

      // Guided blue arrow should highlight 14...bxc6 so the user doesn't have to guess the defender reply!
      expect(renderer.root.findAllByProps({ move: "b7c6" }).length).toBeGreaterThan(0);

      // 2. Follow guided blue arrow (14...bxc6); White auto-plays 15. Bxd6 and completes punishment line!
      const boardAfterNxc6 = findByTestID(renderer.root, "mock-chessboard");
      await act(async () => {
        boardAfterNxc6!.props.onMove({
          move: { from: "b7", to: "c6" },
          state: { fen: "r2q1rk1/p4ppp/2pbp1b1/8/4p3/P3P1B1/1PPQBPPP/R3K2R w KQ - 0 15" }
        });
        await jest.advanceTimersByTimeAsync(5000);
      });

      expect(findByTestID(renderer.root, "practice-prompt-solved-overlay")).not.toBeNull();
      const finalBoard = findByTestID(renderer.root, "mock-chessboard");
      expect(finalBoard?.props.fen).toBe(
        "r2q1rk1/p4ppp/2pBp1b1/8/4p3/P3P3/1PPQBPPP/R3K2R b KQ - 0 15"
      );
      act(() => renderer.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  test("correct choice on a 3-ply own_mistake Arrow Duel with Opponent Reply ON completes cleanly after the 1st unique reply (Nxc6)", async () => {
    jest.useFakeTimers();
    try {
      const store = new MemoryStore();
      const service = new PracticeService(store);
      service.saveSettings({
        ...service.getSettings(),
        arrowDuel: { opponentReplyEnabled: true }
      });
      const game = makeDraft(3, "blitz");
      service.upsertImportedGames([game]);
      const decisionFen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
      service.replaceGameUserPuzzles(
        game.id,
        [
          {
            idSeed: "move13-3ply-own-mistake",
            ply: 25,
            moveNumber: 13,
            puzzleKind: "arrow_duel",
            momentKind: "own_mistake_punished",
            userColor: "b",
            puzzleColor: "b",
            initialFen: decisionFen,
            solutionMoves: ["b8c6", "d4c6", "b7c6", "g3d6"],
            prevCp: -10,
            cp: 500,
            winChanceSwing: 0.65,
            arrowDuel: {
              bestMove: "d6g3",
              blunderMove: "b8c6",
              bestEvalWhite: 10,
              blunderEvalWhite: 500,
              punishmentLine: ["d4c6", "b7c6", "g3d6"],
              decisionFen
            },
            themes: ["hangingPiece"],
            lengthTag: "short",
            phaseTag: "middlegame",
            caliberScore: 90,
            estimatedRating: 1450,
            ratingSource: "sf_heuristic_v1"
          }
        ],
        {
          opponentName: "1MohitVerma",
          timeClass: "blitz"
        }
      );

      const capabilities = createTestMobilePlatformCapabilities({ practiceService: service });
      const renderer = renderWithTheme(<PracticePocScreen platformCapabilities={capabilities} />);

      act(() => {
        findByTestID(renderer.root, "practice-home-my-game-puzzles")!.props.onPress();
      });

      const board = findByTestID(renderer.root, "mock-chessboard");
      expect(board).not.toBeNull();

      // 1. Play the correct Arrow Duel choice (13...Bxg3) -> enters Opponent Reply handoff on blunder board (13...Nc6).
      await act(async () => {
        board!.props.onMove({
          move: { from: "d6", to: "g3" },
          state: { fen: "rn1q1rk1/pp3ppp/4p1b1/8/3Np3/P3P1b1/1PPQBPPP/R3K2R w KQ - 0 14" }
        });
        await jest.advanceTimersByTimeAsync(2000);
      });

      // 2. Play the unique 1st punishing reply (14. Nxc6) -> MUST solve immediately without forcing an exact non-unique follow-up (Bxd6 vs Qxd6)!
      const replyBoard = findByTestID(renderer.root, "mock-chessboard");
      await act(async () => {
        replyBoard!.props.onMove({
          move: { from: "d4", to: "c6" },
          state: { fen: "r2q1rk1/pp3ppp/2Nbp1b1/8/4p3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 14" }
        });
        await jest.advanceTimersByTimeAsync(3000);
      });

      expect(findByTestID(renderer.root, "practice-prompt-solved-overlay")).not.toBeNull();
      const solvedReplyBoard = findByTestID(renderer.root, "mock-chessboard");
      expect(solvedReplyBoard?.props.fen).toBe(
        "r2q1rk1/pp3ppp/2Nbp1b1/8/4p3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 14"
      );
      expect(solvedReplyBoard?.props.gestureEnabled).toBe(false);
      act(() => renderer.unmount());
    } finally {
      jest.useRealTimers();
    }
  });
});
