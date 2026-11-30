import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { PracticePocScreen } from "../src/components/PracticePocScreen";
import { PracticeViewportProvider } from "../src/components/PracticeViewport";
import { WelcomeOnboardingSheet } from "../src/components/WelcomeOnboardingSheet";
import { WhatsNewSheet } from "../src/components/WhatsNewSheet";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen";
import { GameReviewScreen } from "../src/components/gameReview/GameReviewScreen";
import { MemoryStore } from "../../../packages/storage/src/memory-store";
import { PracticeService } from "../../../packages/storage/src/practice-service";
import type { Puzzle } from "../../../packages/core/src/index";
import { createMobilePracticeService } from "../src/platform/mobilePractice";
import {
  WHATS_NEW_RELEASE_VERSION,
  whatsNewContentFor
} from "../src/whatsNew/whatsNewContent";
import { createTestMobilePlatformCapabilities } from "../src/testing/testMobilePlatformCapabilities";

const renderers: TestRenderer.ReactTestRenderer[] = [];

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  for (const renderer of renderers.splice(0)) {
    act(() => {
      renderer.unmount();
    });
  }
  jest.useRealTimers();
});

describe("WhatsNewSheet (2.1)", () => {
  it("shows the 2.1 incremental title, three iOS highlights (with iCloud sync), and continues", () => {
    const onContinue = jest.fn();
    const renderer = create(
      <WhatsNewSheet content={whatsNewContentFor("ios")} visible onContinue={onContinue} />
    );

    expect(text(renderer, "whats-new-title")).toBe("What’s New in Chessticize 2.1");
    expect(text(renderer, "whats-new-highlight-opening-repertoire")).toContain("Opening Repertoire & Blind Spots");
    expect(text(renderer, "whats-new-highlight-faster-analysis")).toContain("Faster analysis");
    expect(text(renderer, "whats-new-highlight-puzzles-sync")).toContain("iCloud");
    expect(text(renderer, "whats-new-feedback-note")).toContain("Help & Feedback");

    expect(host(renderer, "whats-new-continue").props.accessibilityLabel).toBe("Continue");
    act(() => {
      find(renderer, "whats-new-continue").props.onPress();
    });
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("omits iCloud claims on Android for both incremental and catch-up variants", () => {
    const incremental = create(
      <WhatsNewSheet content={whatsNewContentFor("android")} visible onContinue={() => undefined} />
    );
    expect(text(incremental, "whats-new-sheet")).not.toContain("iCloud");
    expect(text(incremental, "whats-new-highlight-puzzles-sync")).toContain("Sharper personal & opening puzzles");

    const catchup = create(
      <WhatsNewSheet
        content={whatsNewContentFor("android", "en", { variant: "major_catchup" })}
        visible
        onContinue={() => undefined}
      />
    );
    expect(text(catchup, "whats-new-sheet")).not.toContain("iCloud");
    expect(text(catchup, "whats-new-highlight-games-review")).toContain("Games tab & offline Game Review");
    expect(text(catchup, "whats-new-highlight-opening-repertoire")).toContain("Opening Repertoire & Blind Spots");
    expect(text(catchup, "whats-new-highlight-personal-opening-puzzles")).toContain("Puzzles from your own games");
    expect(text(catchup, "whats-new-highlight-maia-speed")).toContain("Play Maia offline & faster engine");
  });

  it("shows the primary Games / Openings CTA when provided and triggers it", () => {
    const onContinue = jest.fn();
    const onOpenGames = jest.fn();
    const renderer = create(
      <WhatsNewSheet
        content={whatsNewContentFor("android")}
        visible
        onContinue={onContinue}
        onOpenGames={onOpenGames}
      />
    );

    expect(find(renderer, "whats-new-open-games")).toBeTruthy();
    press(renderer, "whats-new-open-games");
    expect(onOpenGames).toHaveBeenCalledTimes(1);
    expect(onContinue).not.toHaveBeenCalled();
  });

  it("renders nothing while hidden", () => {
    const renderer = create(
      <WhatsNewSheet content={whatsNewContentFor("ios")} visible={false} onContinue={() => undefined} />
    );

    expect(renderer.root.findAllByProps({ testID: "whats-new-sheet" })).toEqual([]);
  });

  it("moves footer actions inside the scroll view at AX3+ accessibility font scales so highlights stay readable", () => {
    const standard = create(
      <PracticeViewportProvider value={{ width: 393, height: 852, fontScale: 1 }}>
        <WhatsNewSheet
          content={whatsNewContentFor("ios")}
          visible
          onContinue={() => undefined}
          onOpenGames={() => undefined}
        />
      </PracticeViewportProvider>
    );
    expect(find(standard, "whats-new-scroll").findAllByProps({ testID: "whats-new-continue" })).toEqual([]);

    const ax5 = create(
      <PracticeViewportProvider value={{ width: 393, height: 852, fontScale: 3.571 }}>
        <WhatsNewSheet
          content={whatsNewContentFor("ios")}
          visible
          onContinue={() => undefined}
          onOpenGames={() => undefined}
        />
      </PracticeViewportProvider>
    );
    expect(find(ax5, "whats-new-scroll").findAllByProps({ testID: "whats-new-continue" }).length).toBeGreaterThan(0);

    const onboardingAx5 = create(
      <PracticeViewportProvider value={{ width: 393, height: 852, fontScale: 3.571 }}>
        <WelcomeOnboardingSheet
          content={{
            title: "Welcome to Chessticize",
            feedbackNote: "Feedback note",
            openGamesActionLabel: "Go to Games",
            startPracticingLabel: "Start Practicing",
            highlights: []
          }}
          visible
          onComplete={() => undefined}
          onOpenGames={() => undefined}
        />
      </PracticeViewportProvider>
    );
    expect(
      find(onboardingAx5, "welcome-onboarding-scroll").findAllByProps({ testID: "welcome-onboarding-skip" }).length
    ).toBeGreaterThan(0);
    expect(
      find(onboardingAx5, "welcome-onboarding-scroll").findAllByProps({ testID: "welcome-onboarding-open-games" })
        .length
    ).toBeGreaterThan(0);
  });
});

describe("What’s New on launch (upgrading users)", () => {
  it("shows incremental 2.1 notes once after updating from 2.0.0 and stays away afterwards", () => {
    const service = serviceWith({ lastSeen: "2.0.0", withProgress: true });
    const renderer = renderScreen(service);

    expect(find(renderer, "practice-home")).toBeTruthy();
    expect(text(renderer, "whats-new-title")).toBe("What’s New in Chessticize 2.1");
    expect(text(renderer, "whats-new-highlight-opening-repertoire")).toContain("Opening Repertoire & Blind Spots");
    expect(text(renderer, "whats-new-highlight-faster-analysis")).toContain("Faster analysis");
    expect(text(renderer, "whats-new-highlight-puzzles-sync")).toContain("iCloud");
    expect(renderer.root.findAllByProps({ testID: "whats-new-highlight-games-review" })).toEqual([]);
    expect(isOnboardingShown(renderer)).toBe(false);
    // Still pending until the user finishes: nothing is recorded yet.
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.0.0");

    press(renderer, "whats-new-continue");
    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe(WHATS_NEW_RELEASE_VERSION);

    const relaunched = renderScreen(service);
    expect(isShown(relaunched)).toBe(false);
    expect(isOnboardingShown(relaunched)).toBe(false);
  });

  it("shows a single combined 2.0 + 2.1 catch-up sheet when jumping directly from 1.7.0 to 2.1.0", () => {
    const service = serviceWith({ lastSeen: "1.7.0", withProgress: true });
    const renderer = renderScreen(service);

    expect(isShown(renderer)).toBe(true);
    expect(isOnboardingShown(renderer)).toBe(false);
    expect(text(renderer, "whats-new-title")).toBe("What’s New in Chessticize 2.1");
    expect(text(renderer, "whats-new-highlight-games-review")).toContain("Games tab & offline Game Review");
    expect(text(renderer, "whats-new-highlight-opening-repertoire")).toContain("Opening Repertoire & Blind Spots");
    expect(text(renderer, "whats-new-highlight-personal-opening-puzzles")).toContain("Puzzles from your own games");
    expect(text(renderer, "whats-new-highlight-maia-speed")).toContain("Play Maia offline & faster engine");
    expect(host(renderer, "whats-new-open-games").props.accessibilityLabel).toBe("Go to Games");

    press(renderer, "whats-new-continue");
    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");

    // Never stacks a second modal on relaunch.
    const relaunched = renderScreen(service);
    expect(isShown(relaunched)).toBe(false);
    expect(isOnboardingShown(relaunched)).toBe(false);
  });

  it("tapping Explore Openings for a 2.0 user with imported games opens Games straight to Openings", () => {
    const service = serviceWith({ lastSeen: "2.0.0", withProgress: true, withImportedGame: true });
    const renderer = renderScreen(service);

    expect(isShown(renderer)).toBe(true);
    expect(host(renderer, "whats-new-open-games").props.accessibilityLabel).toBe("Explore Openings");
    press(renderer, "whats-new-open-games");

    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe(WHATS_NEW_RELEASE_VERSION);
    expect(find(renderer, "games-hub-screen")).toBeTruthy();
    expect(find(renderer, "games-hub-view-openings").props.accessibilityState?.selected).toBe(true);
  });

  it("tapping Go to Games records 2.1 seen and switches straight to the Games tab without popping a separate modal", () => {
    const service = serviceWith({ lastSeen: "1.7.0", withProgress: true });
    const renderer = renderScreen(service);

    expect(isShown(renderer)).toBe(true);
    press(renderer, "whats-new-open-games");

    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe(WHATS_NEW_RELEASE_VERSION);
    expect(find(renderer, "games-hub-screen")).toBeTruthy();
    expect(renderer.root.findAllByProps({ testID: "games-import-modal" })).toEqual([]);
  });

  it("shows again on the next launch if the user left without finishing", () => {
    const service = serviceWith({ lastSeen: "2.0.0", withProgress: true });
    const first = renderScreen(service);
    expect(isShown(first)).toBe(true);
    act(() => {
      first.unmount();
    });

    expect(isShown(renderScreen(service))).toBe(true);
  });

  it("shows the catch-up sheet to an upgrading user with progress but no recorded version", () => {
    const renderer = renderScreen(serviceWith({ withProgress: true }));

    expect(isShown(renderer)).toBe(true);
    expect(text(renderer, "whats-new-highlight-games-review")).toContain("Games tab & offline Game Review");
    expect(isOnboardingShown(renderer)).toBe(false);
  });

  it("does not show on a build older than 2.1.0", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "1.7.0" });
    const renderer = renderScreen(service, { version: "2.0.0" });

    expect(isShown(renderer)).toBe(false);
    expect(isOnboardingShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe("1.7.0");
  });

  it("does not show again once 2.1.0 is already seen", () => {
    const renderer = renderScreen(serviceWith({ withProgress: true, lastSeen: "2.1.0" }));

    expect(isShown(renderer)).toBe(false);
    expect(isOnboardingShown(renderer)).toBe(false);
  });

  it("waits for an idle Practice home and never interrupts an active or resumable Run", () => {
    const service = createMobilePracticeService("familiar15");
    service.startSprint(
      { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 15, maxMistakes: 3 },
      new Date(Date.now()).toISOString()
    );
    service.saveSettings({ ...service.getSettings(), whatsNewSeenVersion: "2.0.0" });
    const renderer = renderScreen(service);

    // The Run is resumable from the Practice home.
    expect(find(renderer, "practice-resume-card")).toBeTruthy();
    expect(isShown(renderer)).toBe(false);

    // Resuming makes it the active Run.
    press(renderer, "practice-resume-card");
    expect(find(renderer, "session-board")).toBeTruthy();
    expect(isShown(renderer)).toBe(false);

    // Leaving the Run shows its summary, then an idle home, where the notes finally appear.
    press(renderer, "session-abandon");
    press(renderer, "session-abandon-confirm");
    expect(find(renderer, "sprint-summary-panel")).toBeTruthy();
    expect(isShown(renderer)).toBe(false);
    press(renderer, "back-practice-button");
    expect(find(renderer, "practice-home")).toBeTruthy();
    expect(isShown(renderer)).toBe(true);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.0.0");

    press(renderer, "whats-new-continue");
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");
  });

  it("waits while another tab is selected", () => {
    const service = serviceWith({ lastSeen: "2.0.0", withProgress: true });
    const renderer = renderScreen(service, { initialTab: "settings" });

    expect(find(renderer, "settings-panel")).toBeTruthy();
    expect(isShown(renderer)).toBe(false);

    press(renderer, "practice-tab");
    expect(isShown(renderer)).toBe(true);
  });
});

describe("Welcome Onboarding on fresh 2.1 install", () => {
  it("shows Welcome Onboarding instead of What's New on a fresh 2.1 install and records seen on skip", () => {
    const service = serviceWith({});
    const renderer = renderScreen(service);

    expect(isShown(renderer)).toBe(false);
    expect(isOnboardingShown(renderer)).toBe(true);
    expect(text(renderer, "welcome-onboarding-title")).toBe("Welcome to Chessticize");
    expect(text(renderer, "welcome-onboarding-highlight-import-review")).toContain("Games, Review & Openings");
    expect(text(renderer, "welcome-onboarding-highlight-import-review")).toContain("explore your openings");
    expect(text(renderer, "welcome-onboarding-highlight-offline-tactics")).toContain("Sharpen tactics anywhere");
    expect(text(renderer, "welcome-onboarding-highlight-maia-play")).toContain("Practice against Maia offline");
    expect(text(renderer, "welcome-onboarding-feedback-note")).toContain("Help & Feedback");
    expect(text(renderer, "welcome-onboarding-feedback-note")).not.toContain("2.0");

    press(renderer, "welcome-onboarding-start-practicing");
    expect(isOnboardingShown(renderer)).toBe(false);
    expect(service.getSettings().onboarding?.welcomeSeen).toBe(true);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");

    // Relaunching shows neither Welcome Onboarding nor What's New.
    const relaunched = renderScreen(service);
    expect(isShown(relaunched)).toBe(false);
    expect(isOnboardingShown(relaunched)).toBe(false);
  });

  it("tapping Go to Games finishes onboarding and takes the user directly to the Games tab", () => {
    const service = serviceWith({});
    const renderer = renderScreen(service);
    expect(isOnboardingShown(renderer)).toBe(true);

    press(renderer, "welcome-onboarding-open-games");
    expect(isOnboardingShown(renderer)).toBe(false);
    expect(service.getSettings().onboarding?.welcomeSeen).toBe(true);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");
    expect(find(renderer, "games-hub-screen")).toBeTruthy();
    expect(renderer.root.findAllByProps({ testID: "games-import-modal" })).toEqual([]);
  });
});

describe("Contextual 2.0 guides (Games & Game Review) and Settings reset", () => {
  it("shows and dismisses the Games Hub first-use tip once games exist", () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    service.upsertImportedGames(
      [
        {
          id: "chess_com:game-1",
          platform: "chess_com",
          username: "player1",
          pgn: '[White "player1"]\n[Black "rival"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
          white: { username: "player1", rating: 1500, isAi: false },
          black: { username: "rival", rating: 1490, isAi: false },
          userColor: "w",
          winner: "w",
          termination: "resign",
          rated: true,
          timeControl: "180",
          timeClass: "blitz",
          playedAt: "2026-11-20T10:00:00.000Z"
        }
      ],
      "2026-11-20T10:05:00.000Z"
    );

    const renderer = create(
      <GamesHubScreen service={service} onOpenGameReview={() => undefined} />
    );
    expect(find(renderer, "games-first-use-guide")).toBeTruthy();

    press(renderer, "games-guide-dismiss");
    expect(renderer.root.findAllByProps({ testID: "games-first-use-guide" })).toEqual([]);
    expect(service.getSettings().onboarding?.gamesGuideSeen).toBe(true);
  });

  it("shows and dismisses the Game Review first-use tip", () => {
    const store = new MemoryStore();
    const service = new PracticeService(store);
    service.upsertImportedGames(
      [
        {
          id: "chess_com:game-2",
          platform: "chess_com",
          username: "player1",
          pgn: '[White "player1"]\n[Black "rival"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
          white: { username: "player1", rating: 1500, isAi: false },
          black: { username: "rival", rating: 1490, isAi: false },
          userColor: "w",
          winner: "w",
          termination: "resign",
          rated: true,
          timeControl: "180",
          timeClass: "blitz",
          playedAt: "2026-11-20T10:00:00.000Z"
        }
      ],
      "2026-11-20T10:05:00.000Z"
    );
    const game = service.getImportedGame("chess_com:game-2")!;

    const renderer = create(
      <GameReviewScreen game={game} practiceService={service} store={store} />
    );
    expect(find(renderer, "game-review-first-use-guide")).toBeTruthy();

    press(renderer, "game-review-guide-dismiss");
    expect(renderer.root.findAllByProps({ testID: "game-review-first-use-guide" })).toEqual([]);
    expect(service.getSettings().onboarding?.gameReviewGuideSeen).toBe(true);
  });

  it("Settings Reset guides re-arms Games & Game Review tips while keeping welcomeSeen, and Welcome Guide reopens on demand", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "2.1.0" });
    service.saveSettings({
      ...service.getSettings(),
      onboarding: { welcomeSeen: true, gamesGuideSeen: true, gameReviewGuideSeen: true }
    });
    const renderer = renderScreen(service, { initialTab: "settings", sprintGuidanceEnabled: true });

    press(renderer, "settings-show-sprint-guide");
    expect(service.getSettings().onboarding).toEqual({
      welcomeSeen: true,
      gamesGuideSeen: false,
      gameReviewGuideSeen: false
    });

    press(renderer, "settings-welcome-guide");
    expect(isOnboardingShown(renderer)).toBe(true);
  });
});

describe("What’s New in Settings", () => {
  it("reopens the latest 2.1 notes at any time without changing what is recorded", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "2.1.0" });
    const renderer = renderScreen(service);
    expect(isShown(renderer)).toBe(false);

    press(renderer, "settings-tab");
    expect(host(renderer, "settings-whats-new").props.accessibilityLabel).toBe("What’s New");
    press(renderer, "settings-whats-new");
    expect(text(renderer, "whats-new-title")).toBe("What’s New in Chessticize 2.1");
    expect(text(renderer, "whats-new-highlight-opening-repertoire")).toContain("Opening Repertoire & Blind Spots");
    expect(find(renderer, "settings-panel")).toBeTruthy();

    press(renderer, "whats-new-continue");
    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");
  });

  it("reopens the notes even on a build older than 2.1.0", () => {
    const renderer = renderScreen(serviceWith({ withProgress: true }), { version: "2.0.0" });

    press(renderer, "settings-tab");
    press(renderer, "settings-whats-new");

    expect(isShown(renderer)).toBe(true);
  });
});

describe("What’s New & Onboarding Dev controls", () => {
  it("shows the notes on demand, whatever the version", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "2.0.0" });
    const renderer = renderScreen(service, { version: "2.0.0", devControls: true });
    expect(isShown(renderer)).toBe(false);

    press(renderer, "test-whats-new-show");
    expect(isShown(renderer)).toBe(true);
    expect(text(renderer, "whats-new-highlight-opening-repertoire")).toContain("Opening Repertoire & Blind Spots");

    press(renderer, "whats-new-continue");
    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.0.0");
  });

  it("simulates the first launch after an incremental update from 2.0.0 to 2.1.0", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "2.1.0" });
    const renderer = renderScreen(service, { version: "2.0.0", devControls: true });
    expect(isShown(renderer)).toBe(false);

    press(renderer, "test-whats-new-simulate-update");
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.0.0");
    expect(isShown(renderer)).toBe(true);
    expect(text(renderer, "whats-new-highlight-faster-analysis")).toContain("Faster analysis");

    press(renderer, "whats-new-continue");
    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");
  });

  it("simulates a direct jump from 1.7.0 to 2.1.0 showing the combined catch-up sheet", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "2.1.0" });
    const renderer = renderScreen(service, { version: "2.1.0", devControls: true });
    expect(isShown(renderer)).toBe(false);

    press(renderer, "test-whats-new-simulate-major-update");
    expect(service.getSettings().whatsNewSeenVersion).toBe("1.7.0");
    expect(isShown(renderer)).toBe(true);
    expect(text(renderer, "whats-new-highlight-games-review")).toContain("Games tab & offline Game Review");
    expect(text(renderer, "whats-new-highlight-maia-speed")).toContain("Play Maia offline & faster engine");

    press(renderer, "whats-new-continue");
    expect(isShown(renderer)).toBe(false);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");
  });

  it("simulates a fresh 2.1 install from Dev controls", () => {
    const service = serviceWith({ withProgress: true, lastSeen: "2.1.0" });
    const renderer = renderScreen(service, { version: "2.1.0", devControls: true });
    expect(isOnboardingShown(renderer)).toBe(false);

    press(renderer, "test-onboarding-simulate-fresh");
    expect(isOnboardingShown(renderer)).toBe(true);

    press(renderer, "welcome-onboarding-skip");
    expect(isOnboardingShown(renderer)).toBe(false);
    expect(service.getSettings().onboarding?.welcomeSeen).toBe(true);
    expect(service.getSettings().whatsNewSeenVersion).toBe("2.1.0");
  });
});

function create(element: React.ReactElement): TestRenderer.ReactTestRenderer {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  renderers.push(renderer!);
  return renderer!;
}

function renderScreen(
  service: PracticeService,
  options: {
    initialTab?: "practice" | "settings";
    platform?: "android" | "ios";
    version?: string;
    devControls?: boolean;
    sprintGuidanceEnabled?: boolean;
  } = {}
): TestRenderer.ReactTestRenderer {
  return create(
    <PracticePocScreen
      initialTab={options.initialTab}
      sprintGuidanceEnabled={options.sprintGuidanceEnabled}
      platformCapabilities={createTestMobilePlatformCapabilities({
        practiceService: service,
        reminderPlatform: options.platform ?? "ios",
        applicationMetadata: { versionName: options.version ?? "2.1.0" },
        ...(options.devControls ? { configurePuzzleSource: () => undefined } : {})
      })}
    />
  );
}

// A service holding the state an install would have: an optional recorded
// last-seen version, optional earlier practice, and optional imported game.
function serviceWith({
  lastSeen,
  withProgress = false,
  withImportedGame = false
}: {
  lastSeen?: string;
  withProgress?: boolean;
  withImportedGame?: boolean;
}): PracticeService {
  const store = new MemoryStore();
  store.seedPuzzles([historyPuzzle()]);
  const service = new PracticeService(store);
  if (withProgress) {
    store.recordAttempt({
      id: "earlier-attempt",
      source: "sprint",
      sessionId: "earlier-session",
      puzzleId: "history-puzzle",
      mode: "standard",
      ratingKey: "standard 5/20",
      result: "correct",
      submittedMove: "e2e4",
      expectedMove: "e2e4",
      startedAt: "2026-07-07T00:00:00.000Z",
      completedAt: "2026-07-07T00:00:05.000Z",
      ratingBefore: 600
    });
  }
  if (withImportedGame) {
    service.upsertImportedGames(
      [
        {
          id: "chess_com:imported-1",
          platform: "chess_com",
          username: "player1",
          pgn: '[White "player1"]\n[Black "rival"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
          white: { username: "player1", rating: 1500, isAi: false },
          black: { username: "rival", rating: 1490, isAi: false },
          userColor: "w",
          winner: "w",
          termination: "resign",
          rated: true,
          timeControl: "180",
          timeClass: "blitz",
          playedAt: "2026-11-20T10:00:00.000Z"
        }
      ],
      "2026-11-20T10:05:00.000Z"
    );
  }
  if (lastSeen !== undefined) {
    service.saveSettings({ ...service.getSettings(), whatsNewSeenVersion: lastSeen });
  }
  return service;
}

function historyPuzzle(): Puzzle {
  return {
    id: "history-puzzle",
    initialFen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
    solutionMoves: ["e2e4"],
    rating: 900,
    themes: ["fork"],
    source: "lichess",
    stockfishBestMove: "e2e3"
  };
}

function find(renderer: TestRenderer.ReactTestRenderer, testID: string): TestRenderer.ReactTestInstance {
  return renderer.root.findByProps({ testID });
}

// The host element (Pressable, View) that carries a testID, below any shared
// primitive that forwards the same testID.
function host(renderer: TestRenderer.ReactTestRenderer, testID: string): TestRenderer.ReactTestInstance {
  const hosts = renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
  if (hosts.length === 0) {
    throw new Error(`No host element with testID ${testID}`);
  }
  return hosts[0]!;
}

function isShown(renderer: TestRenderer.ReactTestRenderer): boolean {
  return renderer.root.findAllByProps({ testID: "whats-new-sheet" }).length > 0;
}

function isOnboardingShown(renderer: TestRenderer.ReactTestRenderer): boolean {
  return renderer.root.findAllByProps({ testID: "welcome-onboarding-sheet" }).length > 0;
}

function press(renderer: TestRenderer.ReactTestRenderer, testID: string): void {
  act(() => {
    find(renderer, testID).props.onPress();
  });
}

function text(renderer: TestRenderer.ReactTestRenderer, testID: string): string {
  return collectText(find(renderer, testID));
}

function collectText(node: TestRenderer.ReactTestInstance): string {
  const own = node.children.filter((child): child is string => typeof child === "string").join("");
  const nested = node.children
    .filter((child): child is TestRenderer.ReactTestInstance => typeof child !== "string")
    .map((child) => collectText(child))
    .join(" ");
  return `${own}${nested}`.replace(/\s+/g, " ").trim();
}
