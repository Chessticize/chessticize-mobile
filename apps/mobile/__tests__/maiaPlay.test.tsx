import React from "react";
import { View } from "react-native";
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import {
  type HumanPolicyModel
} from "../../../packages/core/src/index.ts";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen.tsx";
import {
  MaiaPlayScreen,
  type MaiaPlayBoardComponent,
  type MaiaPlayBoardProps
} from "../src/components/maiaPlay/index.tsx";

function findByTestId(root: ReactTestInstance, testID: string): ReactTestInstance {
  return root.find((node) => node.props?.testID === testID);
}

function queryByTestId(root: ReactTestInstance, testID: string): ReactTestInstance | null {
  const matches = root.findAll((node) => node.props?.testID === testID);
  return matches[0] ?? null;
}

describe("Play with Maia UI", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test("setup enforces Rated/Unrated Maia rating rules, remembers 5+3 time control, plays a game with Instant toggle, resigns, saves to Games, and opens Game Review", async () => {
    jest.useFakeTimers();
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const reviewCalls: string[] = [];

    let capturedOnMove:
      | ((result: { move: { from: string; to: string; promotion?: string } }) => void)
      | null = null;
    const MockBoard: MaiaPlayBoardComponent = (props) => {
      capturedOnMove = props.onMove as unknown as typeof capturedOnMove;
      return React.createElement(View, { testID: "mock-maia-board", accessibilityLabel: props.fen });
    };

    const fakePolicy: HumanPolicyModel = {
      async scoreMoves(requests) {
        return requests.map((req) => {
          const probs: Record<string, number> = {};
          for (const move of req.moves) {
            probs[move] = move === "e7e5" ? 0.92 : 0.08 / Math.max(1, req.moves.length - 1);
          }
          return {
            byElo: Object.fromEntries(
              req.elos.map((elo) => [elo, { probs, top1Prob: 0.92, entropy: 0.35 }])
            )
          };
        });
      }
    };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={MockBoard}
          policyModel={fakePolicy}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={(id) => reviewCalls.push(id)}
        />
      );
    });

    // Open Time Control modal -> verify Blitz 5+3 & Classical Unlimited exist, no Bullet
    await act(async () => {
      findByTestId(renderer.root, "maia-setup-time-control").props.onPress();
    });
    expect(queryByTestId(renderer.root, "maia-tc-5+3")).not.toBeNull();
    expect(queryByTestId(renderer.root, "maia-tc-unlimited")).not.toBeNull();
    expect(queryByTestId(renderer.root, "maia-tc-1+0")).toBeNull();

    // Pick 5+3 Blitz
    await act(async () => {
      findByTestId(renderer.root, "maia-tc-5+3").props.onPress();
    });
    expect(service.getMaiaSetupPreferences().timeControl).toEqual({
      initialMinutes: 5,
      incrementSeconds: 3,
      unlimited: false
    });

    // Rating cards strip is removed; Maia rating defaults to matching the user's rating,
    // supports tapping "Matches yours", snapping +/- to 100s, and direct numeric input.
    expect(queryByTestId(renderer.root, "maia-rating-strip")).toBeNull();
    expect(queryByTestId(renderer.root, "maia-opponent-rating-stepper")).not.toBeNull();
    const userBlitzRating = service.getMaiaRating("blitz").rating;
    expect(findByTestId(renderer.root, "maia-opponent-rating-value").props.value).toBe(
      String(userBlitzRating)
    );
    expect(findByTestId(renderer.root, "maia-match-user-rating").props.accessibilityState).toEqual({
      selected: true
    });

    // Direct numeric input accepts arbitrary integers (e.g. 1450) and +/- snaps to 100s (1500)
    await act(async () => {
      const input = findByTestId(renderer.root, "maia-opponent-rating-value");
      input.props.onFocus();
      input.props.onChangeText("1450");
      input.props.onEndEditing();
    });
    expect(service.getMaiaSetupPreferences().opponentRating).toBe(1450);
    expect(findByTestId(renderer.root, "maia-match-user-rating").props.accessibilityState).toEqual({
      selected: false
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-opponent-rating-inc").props.onPress();
    });
    expect(service.getMaiaSetupPreferences().opponentRating).toBe(1500);

    // Tapping "Matches yours" snaps back to the user's current rating; stepping + from 1200 -> 1300
    await act(async () => {
      findByTestId(renderer.root, "maia-match-user-rating").props.onPress();
    });
    expect(findByTestId(renderer.root, "maia-opponent-rating-value").props.value).toBe(
      String(userBlitzRating)
    );
    expect(findByTestId(renderer.root, "maia-match-user-rating").props.accessibilityState).toEqual({
      selected: true
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-opponent-rating-inc").props.onPress();
    });
    expect(service.getMaiaSetupPreferences().opponentRating).toBe(1300);
    await act(async () => {
      findByTestId(renderer.root, "maia-mode-unrated").props.onPress();
    });
    expect(queryByTestId(renderer.root, "maia-opponent-rating-stepper")).not.toBeNull();

    // Switch back to Rated, pick White, pick Human-like pace, and start game
    await act(async () => {
      findByTestId(renderer.root, "maia-mode-rated").props.onPress();
      findByTestId(renderer.root, "maia-color-w").props.onPress();
      findByTestId(renderer.root, "maia-pace-human").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-start-game").props.onPress();
    });

    // Live game uses the chosen custom Maia rating even in Rated mode
    expect(service.getActiveMaiaGame()?.maiaRating).toBe(1300);

    // Live game view renders board, Abort (before 2 plies), and no Undo button
    expect(queryByTestId(renderer.root, "maia-play-game")).not.toBeNull();
    expect(queryByTestId(renderer.root, "maia-action-abort")).not.toBeNull();
    expect(queryByTestId(renderer.root, "maia-action-undo")).toBeNull();

    // User plays e2e4 -> Maia starts thinking in Human pace
    await act(async () => {
      capturedOnMove?.({ move: { from: "e2", to: "e4" } });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Mid-game toggle to Instant immediately cancels Maia's thinking delay and plays e7e5!
    await act(async () => {
      findByTestId(renderer.root, "maia-live-pace-instant").props.onPress();
      jest.advanceTimersByTime(200);
      await Promise.resolve();
    });

    expect(service.getMaiaSetupPreferences().thinkingPace).toBe("instant");
    expect(queryByTestId(renderer.root, "maia-action-abort")).toBeNull();
    expect(queryByTestId(renderer.root, "maia-action-draw")).not.toBeNull();
    expect(queryByTestId(renderer.root, "maia-action-resign")).not.toBeNull();

    // Resign -> confirmation modal -> saves to Games and updates Blitz rating
    const blitzBefore = service.getMaiaRating("blitz").rating;
    await act(async () => {
      findByTestId(renderer.root, "maia-action-resign").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-resign-confirm").props.onPress();
    });

    expect(queryByTestId(renderer.root, "maia-game-result")).not.toBeNull();
    expect(service.getMaiaRating("blitz").games).toBe(1);
    expect(service.getMaiaRating("blitz").rating).toBeLessThan(blitzBefore);
    const savedGames = service.listImportedGames({ platform: "maia" });
    expect(savedGames.length).toBe(1);
    expect(savedGames[0]?.timeClass).toBe("blitz");

    // Tap Review Game -> invokes onOpenGameReview with exact savedGameId
    await act(async () => {
      findByTestId(renderer.root, "maia-result-review").props.onPress();
    });
    expect(reviewCalls).toEqual([savedGames[0]!.id]);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("GamesHubScreen empty state exposes Play with Maia CTA when callback is provided", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    let playTapped = 0;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          service={service}
          onOpenGameReview={() => undefined}
          onPlayWithMaia={() => {
            playTapped += 1;
          }}
        />
      );
    });

    const playBtn = findByTestId(renderer.root, "games-empty-play-maia");
    await act(async () => {
      playBtn.props.onPress();
    });
    expect(playTapped).toBe(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("MaiaPlayGameView slides Maia moves via ChessboardRef.move and suppresses programmatic onMove echoes", async () => {
    jest.useFakeTimers();
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const animatedMoves: Array<{ from: string; to: string; promotion?: string }> = [];
    const resetFens: string[] = [];
    let latestOnMove:
      | ((result: { move: { from: string; to: string; promotion?: string } }) => void)
      | null = null;
    let latestHighlights: unknown;

    const RefMockBoard = React.forwardRef<
      { move: (args: { from: string; to: string; promotion?: string }) => Promise<unknown>; resetBoard: (fen: string) => void },
      React.ComponentProps<MaiaPlayBoardComponent>
    >((props, ref) => {
      latestOnMove = props.onMove as unknown as typeof latestOnMove;
      latestHighlights = props.squareHighlights;
      React.useImperativeHandle(ref, () => ({
        async move(args) {
          animatedMoves.push(args);
          // Simulate react-native-chessboard firing onMove during programmatic slide.
          latestOnMove?.({ move: args });
          return { from: args.from, to: args.to };
        },
        resetBoard(fen: string) {
          resetFens.push(fen);
        }
      }));
      return React.createElement(View, { testID: "mock-maia-ref-board", accessibilityLabel: props.fen });
    });

    const fakePolicy: HumanPolicyModel = {
      async scoreMoves(requests) {
        return requests.map((req) => {
          const probs: Record<string, number> = {};
          for (const move of req.moves) {
            probs[move] = move === "e7e5" ? 0.92 : 0.08 / Math.max(1, req.moves.length - 1);
          }
          return {
            byElo: Object.fromEntries(
              req.elos.map((elo) => [elo, { probs, top1Prob: 0.92, entropy: 0.35 }])
            )
          };
        });
      }
    };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={RefMockBoard as unknown as MaiaPlayBoardComponent}
          policyModel={fakePolicy}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });

    await act(async () => {
      findByTestId(renderer.root, "maia-color-w").props.onPress();
      findByTestId(renderer.root, "maia-pace-instant").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-start-game").props.onPress();
    });

    // User plays 1. e4 -> Maia selects a book/policy reply and animates it via boardRef.move
    await act(async () => {
      latestOnMove?.({ move: { from: "e2", to: "e4" } });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(150);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(animatedMoves.length).toBe(1);
    expect(resetFens.length).toBe(1);
    expect(Array.isArray(latestHighlights) && (latestHighlights as unknown[]).length).toBe(2);
    const activeGame = service.getActiveMaiaGame();
    expect(activeGame?.moves.length).toBe(2);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("setup defaults Maia rating to the player's current time-class rating and starts matched when unchanged", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    service.setInitialMaiaRating("rapid", 1392);
    service.setInitialMaiaRating("blitz", 1520);
    // Simulate legacy persisted opponentRating=1200 in preferences
    service.saveMaiaSetupPreferences({
      ...service.getMaiaSetupPreferences(),
      opponentRating: 1200
    });

    const MockBoard: MaiaPlayBoardComponent = (props) =>
      React.createElement(View, { testID: "mock-maia-board", accessibilityLabel: props.fen });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={MockBoard}
          policyModel={null}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });

    // Rapid is default -> displays exact 1392 rather than legacy 1200
    expect(findByTestId(renderer.root, "maia-opponent-rating-value").props.value).toBe("1392");

    // Switching time class to Blitz automatically follows Blitz rating (1520)
    await act(async () => {
      findByTestId(renderer.root, "maia-setup-time-control").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-tc-5+3").props.onPress();
    });
    expect(findByTestId(renderer.root, "maia-opponent-rating-value").props.value).toBe("1520");

    // Starting without overriding uses exact matched 1520
    await act(async () => {
      findByTestId(renderer.root, "maia-start-game").props.onPress();
    });
    expect(service.getActiveMaiaGame()?.maiaRating).toBe(1520);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("scales Maia portrait board for regular-width tablets while keeping compact phones bounded", async () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    const observedSizes: number[] = [];
    const MockBoard: MaiaPlayBoardComponent = (props) => {
      observedSizes.push(props.boardSize);
      return React.createElement(View, { testID: "mock-maia-board" });
    };

    const { PracticeViewportProvider } = require("../src/components/PracticeViewport.tsx") as typeof import("../src/components/PracticeViewport.tsx");

    let tabletRenderer!: ReactTestRenderer;
    await act(async () => {
      tabletRenderer = TestRenderer.create(
        <PracticeViewportProvider value={{ width: 1032, height: 1376, fontScale: 1 }}>
          <MaiaPlayScreen
            BoardComponent={MockBoard}
            policyModel={null}
            service={service}
            onBack={() => undefined}
            onOpenGameReview={() => undefined}
          />
        </PracticeViewportProvider>
      );
    });
    await act(async () => {
      findByTestId(tabletRenderer.root, "maia-start-game").props.onPress();
    });
    const tabletBoardSize = observedSizes[observedSizes.length - 1] ?? 0;
    expect(tabletBoardSize).toBeGreaterThan(600);
    expect(tabletBoardSize).toBeLessThanOrEqual(720);
    await act(async () => {
      tabletRenderer.unmount();
    });

    const phoneStore = new MemoryStore();
    const phoneService = new PracticeService(phoneStore);
    observedSizes.length = 0;
    let phoneRenderer!: ReactTestRenderer;
    await act(async () => {
      phoneRenderer = TestRenderer.create(
        <PracticeViewportProvider value={{ width: 402, height: 874, fontScale: 1 }}>
          <MaiaPlayScreen
            BoardComponent={MockBoard}
            policyModel={null}
            service={phoneService}
            onBack={() => undefined}
            onOpenGameReview={() => undefined}
          />
        </PracticeViewportProvider>
      );
    });
    await act(async () => {
      findByTestId(phoneRenderer.root, "maia-start-game").props.onPress();
    });
    const phoneBoardSize = observedSizes[observedSizes.length - 1] ?? 0;
    expect(phoneBoardSize).toBeGreaterThanOrEqual(340);
    expect(phoneBoardSize).toBeLessThanOrEqual(480);
    await act(async () => {
      phoneRenderer.unmount();
    });
  });

  test("supports single premove replacement, instant execution with 0 clock cost, and manual cancel", async () => {
    jest.useFakeTimers();
    const store = new MemoryStore();
    const service = new PracticeService(store);
    expect(service.getSettings().premoveMode).toBe("single");

    const latestBoard = { current: null as MaiaPlayBoardProps | null };
    const MockBoard: MaiaPlayBoardComponent = (props) => {
      latestBoard.current = props;
      return React.createElement(View, { testID: "mock-maia-board", accessibilityLabel: props.fen });
    };

    const fakePolicy: HumanPolicyModel = {
      async scoreMoves(requests) {
        return requests.map((req) => {
          const probs: Record<string, number> = {};
          const preferred = req.moves.includes("e7e5") ? "e7e5" : (req.moves[0] ?? "");
          for (const move of req.moves) {
            probs[move] = move === preferred ? 0.92 : 0.08 / Math.max(1, req.moves.length - 1);
          }
          return {
            byElo: Object.fromEntries(
              req.elos.map((elo) => [elo, { probs, top1Prob: 0.92, entropy: 0.3 }])
            )
          };
        });
      }
    };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={MockBoard}
          policyModel={fakePolicy}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });

    await act(async () => {
      findByTestId(renderer.root, "maia-color-w").props.onPress();
      findByTestId(renderer.root, "maia-pace-human").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-start-game").props.onPress();
    });

    // User plays 1. e4 -> now Maia's turn; board stays interactive for premove
    await act(async () => {
      latestBoard.current?.onMove({ move: { from: "e2", to: "e4" } } as never);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(latestBoard.current?.gestureEnabled).toBe(true);
    expect(latestBoard.current?.premoveColor).toBe("w");
    expect(latestBoard.current?.pieceOverrides).toBeNull();
    expect(latestBoard.current?.getPremoveTargets?.("d2" as never)).toEqual(
      expect.arrayContaining(["c3", "d3", "d4", "e3"])
    );

    // Queue 1st premove g1->f3, then cancel it
    await act(async () => {
      latestBoard.current?.onPremove?.({ from: "g1" as never, to: "f3" as never });
    });
    expect(latestBoard.current?.squareHighlights?.map((h) => h.square)).toEqual(
      expect.arrayContaining(["g1", "f3"])
    );
    await act(async () => {
      latestBoard.current?.onPremoveCancel?.();
    });
    expect(latestBoard.current?.squareHighlights?.map((h) => h.square)).not.toEqual(
      expect.arrayContaining(["g1", "f3"])
    );

    // Queue g1->f3, then replace with d2->d4 (Single mode replaces)
    await act(async () => {
      latestBoard.current?.onPremove?.({ from: "g1" as never, to: "f3" as never });
    });
    await act(async () => {
      latestBoard.current?.onPremove?.({ from: "d2" as never, to: "d4" as never });
    });
    expect(latestBoard.current?.pieceOverrides).toBeNull();
    expect(latestBoard.current?.squareHighlights?.map((h) => h.square)).toEqual(
      expect.arrayContaining(["d2", "d4"])
    );
    expect(latestBoard.current?.squareHighlights?.map((h) => h.square)).not.toContain("f3");

    // Maia plays 1... <reply> -> premove 2. d4 executes immediately with 0ms user think time!
    await act(async () => {
      findByTestId(renderer.root, "maia-live-pace-instant").props.onPress();
      jest.advanceTimersByTime(10);
      await Promise.resolve();
    });

    const active = service.getActiveMaiaGame();
    expect(active?.moves.length).toBe(3);
    expect(active?.moves[0]?.uci).toBe("e2e4");
    expect(active?.moves[1]?.color).toBe("b");
    expect(active?.moves[2]?.uci).toBe("d2d4");
    expect(active?.moves[2]?.thinkTimeMs).toBe(0);

    await act(async () => {
      renderer.unmount();
    });
  });

  test("supports multiple chained premoves with speculative piece overrides and clears on illegal head", async () => {
    jest.useFakeTimers();
    const store = new MemoryStore();
    const service = new PracticeService(store);
    service.saveSettings({
      ...service.getSettings(),
      premoveMode: "multiple"
    });

    const latestBoard = { current: null as MaiaPlayBoardProps | null };
    const MockBoard: MaiaPlayBoardComponent = (props) => {
      latestBoard.current = props;
      return React.createElement(View, { testID: "mock-maia-board", accessibilityLabel: props.fen });
    };

    let maiaTurnIdx = 0;
    const scriptedReplies = ["e7e5", "b8c6", "g8f6"];
    const fakePolicy: HumanPolicyModel = {
      async scoreMoves(requests) {
        const reply = scriptedReplies[maiaTurnIdx] ?? requests[0]?.moves[0] ?? "";
        maiaTurnIdx += 1;
        return requests.map((req) => {
          const probs: Record<string, number> = {};
          const chosen = req.moves.includes(reply) ? reply : (req.moves[0] ?? "");
          for (const move of req.moves) {
            probs[move] = move === chosen ? 0.95 : 0.05 / Math.max(1, req.moves.length - 1);
          }
          return {
            byElo: Object.fromEntries(
              req.elos.map((elo) => [elo, { probs, top1Prob: 0.95, entropy: 0.2 }])
            )
          };
        });
      }
    };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={MockBoard}
          policyModel={fakePolicy}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });

    await act(async () => {
      findByTestId(renderer.root, "maia-color-w").props.onPress();
      findByTestId(renderer.root, "maia-pace-human").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-start-game").props.onPress();
    });

    // User plays 1. e4
    await act(async () => {
      latestBoard.current?.onMove({ move: { from: "e2", to: "e4" } } as never);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Chain 2 premoves: 2. Nf3 then 3. Ng5
    await act(async () => {
      latestBoard.current?.onPremove?.({ from: "g1" as never, to: "f3" as never });
    });
    expect(latestBoard.current?.pieceOverrides?.f3).toBe("wn");
    expect(latestBoard.current?.pieceOverrides?.g1).toBeNull();
    await act(async () => {
      latestBoard.current?.onPremove?.({ from: "f3" as never, to: "g5" as never });
    });
    expect(latestBoard.current?.pieceOverrides?.g5).toBe("wn");
    expect(latestBoard.current?.pieceOverrides?.f3).toBeNull();
    expect(latestBoard.current?.squareHighlights?.map((h) => h.square)).toEqual(
      expect.arrayContaining(["g1", "f3", "g5"])
    );

    // Maia plays 1... <reply> -> 2. Nf3 executes immediately, 3. Ng5 stays queued!
    await act(async () => {
      findByTestId(renderer.root, "maia-live-pace-instant").props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });
    const afterReply1 = service.getActiveMaiaGame();
    expect(afterReply1?.moves.length).toBe(3);
    expect(afterReply1?.moves[0]?.uci).toBe("e2e4");
    expect(afterReply1?.moves[2]?.uci).toBe("g1f3");
    expect(latestBoard.current?.pieceOverrides?.g5).toBe("wn");

    // Maia plays 2... <reply> (instant timer 120ms) -> 3. Ng5 executes immediately!
    await act(async () => {
      jest.advanceTimersByTime(150);
      await Promise.resolve();
      await Promise.resolve();
    });
    const afterReply2 = service.getActiveMaiaGame();
    expect(afterReply2?.moves.length).toBe(5);
    expect(afterReply2?.moves[4]?.uci).toBe("f3g5");

    // Queue an illegal premove (a2->b3 diagonal pawn capture on empty b3) + follow-up
    await act(async () => {
      latestBoard.current?.onPremove?.({ from: "a2" as never, to: "b3" as never });
      latestBoard.current?.onPremove?.({ from: "d2" as never, to: "d4" as never });
    });
    // Maia plays 3... <reply> -> a2b3 is illegal so entire queue cancels and it's White's turn!
    await act(async () => {
      jest.advanceTimersByTime(150);
      await Promise.resolve();
      await Promise.resolve();
    });
    const afterReply3 = service.getActiveMaiaGame();
    expect(afterReply3?.moves.length).toBe(6);
    expect(latestBoard.current?.premoveColor).toBeNull();
    expect(latestBoard.current?.pieceOverrides).toBeNull();

    await act(async () => {
      renderer.unmount();
    });
  });

  test("locks board during Maia turn when premove setting is off", async () => {
    jest.useFakeTimers();
    const store = new MemoryStore();
    const service = new PracticeService(store);
    service.saveSettings({
      ...service.getSettings(),
      premoveMode: "off"
    });

    const latestBoard = { current: null as MaiaPlayBoardProps | null };
    const MockBoard: MaiaPlayBoardComponent = (props) => {
      latestBoard.current = props;
      return React.createElement(View, { testID: "mock-maia-board" });
    };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <MaiaPlayScreen
          BoardComponent={MockBoard}
          policyModel={null}
          service={service}
          onBack={() => undefined}
          onOpenGameReview={() => undefined}
        />
      );
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-color-w").props.onPress();
      findByTestId(renderer.root, "maia-pace-human").props.onPress();
    });
    await act(async () => {
      findByTestId(renderer.root, "maia-start-game").props.onPress();
    });
    await act(async () => {
      latestBoard.current?.onMove({ move: { from: "e2", to: "e4" } } as never);
      await Promise.resolve();
    });

    expect(latestBoard.current?.gestureEnabled).toBe(false);
    expect(latestBoard.current?.premoveColor).toBeNull();

    await act(async () => {
      renderer.unmount();
    });
  });
});
