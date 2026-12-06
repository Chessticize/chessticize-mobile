import React from "react";
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { MemoryStore } from "../../../packages/storage/src/memory-store.ts";
import { PracticeService } from "../../../packages/storage/src/practice-service.ts";
import {
  GAMES_V1_ZONE_NAME,
  syncGamesV1
} from "../../../packages/storage/src/games-sync-v1.ts";
import {
  arrivalNavigationTarget,
  formatCombinedSettingsSyncStatus,
  formatICloudSyncBannerHeadline,
  formatSettingsSyncDetail,
  isICloudSyncBannerVisible,
  SYNC_BANNER_REVEAL_DELAY_MS,
  syncProgressFraction,
  type ICloudSyncActivityState
} from "../src/components/sync/iCloudSyncActivity.ts";
import { ICloudSyncBanner } from "../src/components/sync/ICloudSyncBanner.tsx";
import { GamesHubScreen } from "../src/components/games/GamesHubScreen.tsx";
import { PracticePocScreen } from "../src/components/PracticePocScreen.tsx";
import { FakeICloudProgressSyncClient } from "../src/platform/iCloudProgressSync.ts";
import { createTestMobilePlatformCapabilities } from "../src/testing/testMobilePlatformCapabilities.ts";

function findByTestId(
  renderer: ReactTestRenderer,
  testID: string
): ReactTestInstance | null {
  const matches = renderer.root.findAll(
    (node) => node.props?.testID === testID && typeof node.type === "string"
  );
  return matches[0] ?? null;
}

function textContent(node: ReactTestInstance | null): string {
  if (!node) {
    return "";
  }
  return node.children
    .map((child) => (typeof child === "string" ? child : textContent(child)))
    .join("");
}

describe("iCloud sync visibility helpers", () => {
  it("stays invisible when idle or before a background check crosses the reveal threshold", () => {
    expect(SYNC_BANNER_REVEAL_DELAY_MS).toBe(3_000);
    expect(isICloudSyncBannerVisible({ status: "idle" })).toBe(false);
    expect(
      isICloudSyncBannerVisible({
        status: "syncing",
        phase: "checking",
        pulledRecords: 0,
        appliedItems: 0,
        totalApplyItems: 0,
        pushedRecords: 0,
        remainingPushRecords: 0,
        totalPushRecords: 0,
        visible: false
      })
    ).toBe(false);
  });

  it("formats uploading, applying, arrival, and error states cleanly in English and Simplified Chinese", () => {
    const uploading: ICloudSyncActivityState = {
      status: "syncing",
      phase: "pushing",
      pulledRecords: 0,
      appliedItems: 0,
      totalApplyItems: 0,
      pushedRecords: 24,
      remainingPushRecords: 18,
      totalPushRecords: 42,
      visible: true
    };
    expect(formatICloudSyncBannerHeadline(uploading, "en")).toBe("Uploading to iCloud · 18 left");
    expect(formatICloudSyncBannerHeadline(uploading, "zh-Hans")).toBe(
      "正在上传至 iCloud · 剩余 18 项"
    );
    expect(syncProgressFraction(uploading)).toBeCloseTo(24 / 42, 4);

    // Short syncs below the bulk threshold do not show a determinate progress bar.
    expect(
      syncProgressFraction({
        ...uploading,
        pushedRecords: 1,
        remainingPushRecords: 2,
        totalPushRecords: 3
      })
    ).toBeNull();
    expect(
      syncProgressFraction({
        status: "syncing",
        phase: "applying",
        pulledRecords: 4,
        appliedItems: 2,
        totalApplyItems: 4,
        pushedRecords: 0,
        remainingPushRecords: 0,
        totalPushRecords: 0,
        visible: true
      })
    ).toBeNull();

    const analysisArrived: ICloudSyncActivityState = {
      status: "arrived",
      summary: {
        newGames: 0,
        analyzedGames: 15,
        newPuzzles: 22,
        openingNodeEvals: 0,
        progressUpdates: 0,
        pushedRecords: 0
      },
      completedAtMs: 1_000
    };
    expect(formatICloudSyncBannerHeadline(analysisArrived, "en")).toBe(
      "iCloud synced · 15 analyzed games · 22 puzzles"
    );
    expect(formatICloudSyncBannerHeadline(analysisArrived, "zh-Hans")).toBe(
      "iCloud 已同步 · 15 局已分析对局 · 22 题"
    );
    expect(arrivalNavigationTarget(analysisArrived.summary)).toBe("games");

    const allIncomingAlreadyAnalyzed: ICloudSyncActivityState = {
      status: "arrived",
      summary: {
        newGames: 10,
        analyzedGames: 10,
        newPuzzles: 0,
        openingNodeEvals: 0,
        progressUpdates: 0,
        pushedRecords: 0
      },
      completedAtMs: 1_000
    };
    expect(formatICloudSyncBannerHeadline(allIncomingAlreadyAnalyzed, "en")).toBe(
      "iCloud synced · 10 analyzed games"
    );

    const mixedNewAndAnalyzed: ICloudSyncActivityState = {
      status: "arrived",
      summary: {
        newGames: 40,
        analyzedGames: 12,
        newPuzzles: 0,
        openingNodeEvals: 0,
        progressUpdates: 0,
        pushedRecords: 0
      },
      completedAtMs: 1_000
    };
    expect(formatICloudSyncBannerHeadline(mixedNewAndAnalyzed, "en")).toBe(
      "iCloud synced · 40 games (12 analyzed)"
    );

    const openingsOnly: ICloudSyncActivityState = {
      status: "arrived",
      summary: {
        newGames: 0,
        analyzedGames: 0,
        newPuzzles: 0,
        openingNodeEvals: 18,
        progressUpdates: 0,
        pushedRecords: 0
      },
      completedAtMs: 1_000
    };
    expect(formatICloudSyncBannerHeadline(openingsOnly, "en")).toBe(
      "iCloud synced · opening analysis"
    );
    expect(arrivalNavigationTarget(openingsOnly.summary)).toBe("openings");

    const uploadedOnly: ICloudSyncActivityState = {
      status: "arrived",
      summary: {
        newGames: 0,
        analyzedGames: 0,
        newPuzzles: 0,
        openingNodeEvals: 0,
        progressUpdates: 0,
        pushedRecords: 18
      },
      completedAtMs: 1_000
    };
    expect(formatICloudSyncBannerHeadline(uploadedOnly, "en")).toBe(
      "Uploaded 18 updates to iCloud"
    );

    const errorPending: ICloudSyncActivityState = {
      status: "error",
      pendingUploadCount: 12
    };
    expect(formatICloudSyncBannerHeadline(errorPending, "en")).toBe(
      "iCloud sync failed · 12 pending"
    );
  });

  it("formats Settings sync detail with relative timestamp and pending upload counts", () => {
    const nowMs = Date.parse("2026-12-05T12:10:00.000Z");
    expect(
      formatSettingsSyncDetail({
        status: "Synced",
        lastSyncedAtMs: nowMs - 3 * 60_000,
        pendingUploadCount: 0,
        nowMs,
        locale: "en"
      })
    ).toBe("Synced · Last synced 3m ago");

    expect(
      formatSettingsSyncDetail({
        status: "iCloud sync failed",
        lastSyncedAtMs: nowMs - 10 * 60_000,
        pendingUploadCount: 7,
        nowMs,
        locale: "en"
      })
    ).toBe("iCloud sync failed · 7 pending to upload · Last synced 10m ago");

    expect(
      formatSettingsSyncDetail({
        status: "Sign in to iCloud to sync",
        lastSyncedAtMs: null,
        pendingUploadCount: 7,
        nowMs,
        locale: "en"
      })
    ).toBe("Sign in to iCloud to sync");

    expect(
      formatCombinedSettingsSyncStatus({
        progressResult: {
          status: "synced",
          phase: "sealed",
          pulledRecordCount: 0,
          pushedRecordCount: 0,
          imported: {
            ratings: 0,
            attempts: 0,
            reviewQueue: 0,
            sprintSessions: 0,
            practiceRuns: 0
          },
          legacy: { status: "skipped_sealed" }
        },
        gamesApplied: {
          linkedAccounts: 0,
          importedGames: 3,
          newGames: 0,
          analyzedGames: 3,
          userPuzzles: 5,
          newUserPuzzles: 5,
          openingPuzzles: 0,
          newOpeningPuzzles: 0,
          openingNodeEvals: 0,
          ugAttempts: 0,
          ugReviewQueue: 0,
          maiaRatedGames: 0,
          tombstonesApplied: 0
        },
        gamesPushedRecords: 0,
        pendingUploadCount: 0,
        locale: "en"
      })
    ).toBe("Synced · 3 analyzed games · 5 puzzles");
  });
});

describe("ICloudSyncBanner component", () => {
  it("renders nothing when idle and renders actions cleanly for arrived and error states", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<ICloudSyncBanner state={{ status: "idle" }} />);
    });
    expect(findByTestId(renderer, "icloud-sync-banner")).toBeNull();
    await act(async () => {
      renderer.unmount();
    });

    const onOpenTarget = jest.fn();
    const onDismiss = jest.fn();
    await act(async () => {
      renderer = TestRenderer.create(
        <ICloudSyncBanner
          state={{
            status: "arrived",
            summary: {
              newGames: 0,
              analyzedGames: 6,
              newPuzzles: 9,
              openingNodeEvals: 0,
              progressUpdates: 0,
              pushedRecords: 0
            },
            completedAtMs: 1_000
          }}
          onDismiss={onDismiss}
          onOpenTarget={onOpenTarget}
        />
      );
    });
    expect(textContent(findByTestId(renderer, "icloud-sync-banner-status-text"))).toBe(
      "iCloud synced · 6 analyzed games · 9 puzzles"
    );
    expect(findByTestId(renderer, "icloud-sync-banner-dismiss")).toBeNull();
    await act(async () => {
      findByTestId(renderer, "icloud-sync-banner-open")?.props.onPress();
    });
    expect(onOpenTarget).toHaveBeenCalledWith("games");
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer.unmount();
    });

    const onRetry = jest.fn();
    const onOpenSettings = jest.fn();
    await act(async () => {
      renderer = TestRenderer.create(
        <ICloudSyncBanner
          state={{ status: "error", pendingUploadCount: 4 }}
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
        />
      );
    });
    expect(textContent(findByTestId(renderer, "icloud-sync-banner-status-text"))).toBe(
      "iCloud sync failed · 4 pending"
    );
    await act(async () => {
      findByTestId(renderer, "icloud-sync-banner-retry")?.props.onPress();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    await act(async () => {
      findByTestId(renderer, "icloud-sync-banner-open")?.props.onPress();
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer.unmount();
    });
  });
});

describe("GamesHubScreen iCloud sync affordances", () => {
  it("shows empty-state iCloud checking hint without duplicating the syncing banner", async () => {
    const service = new PracticeService(new MemoryStore());
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          iCloudSyncActivity={{
            status: "syncing",
            phase: "pulling",
            pulledRecords: 0,
            appliedItems: 0,
            totalApplyItems: 0,
            pushedRecords: 0,
            remainingPushRecords: 0,
            totalPushRecords: 0,
            visible: true
          }}
          iCloudSyncInProgress
          service={service}
          onOpenGameReview={() => {}}
        />
      );
    });
    expect(findByTestId(renderer, "games-empty-icloud-checking")).not.toBeNull();
    expect(findByTestId(renderer, "games-icloud-sync-banner")).toBeNull();
    await act(async () => {
      renderer.unmount();
    });
  });

  it("exposes header refresh button for iCloud sync even without linked external accounts", async () => {
    const service = new PracticeService(new MemoryStore());
    service.upsertImportedGames(
      [
        {
          id: "pgn:local-1",
          platform: "pgn",
          username: "Player",
          userColor: "w",
          playedAt: "2026-12-01T10:00:00.000Z",
          timeControl: "600+0",
          timeClass: "rapid",
          rated: false,
          white: { username: "Player", rating: 1500, isAi: false },
          black: { username: "Opponent", rating: 1500, isAi: false },
          winner: "w",
          termination: "resign",
          pgn: "1. e4 e5 2. Nf3 Nc6 1-0"
        }
      ],
      "2026-12-01T10:00:00.000Z"
    );
    const onSyncICloud = jest.fn(async () => "Synced");
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <GamesHubScreen
          service={service}
          onOpenGameReview={() => {}}
          onSyncICloud={onSyncICloud}
        />
      );
    });
    await act(async () => {
      await findByTestId(renderer, "games-sync-button")?.props.onPress();
    });
    expect(onSyncICloud).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer.unmount();
    });
  });
});

describe("PracticePocScreen end-to-end iCloud arrival visibility", () => {
  it("shows a transient arrival strip when analyzed games arrive from another device", async () => {
    const cloudClient = new FakeICloudProgressSyncClient({ legacy: "missing" }, "available");
    const zone = cloudClient.getZoneTransport(GAMES_V1_ZONE_NAME);

    // Seed Device A (iPad) with one analyzed game and push it to the shared fake cloud.
    const ipadService = new PracticeService(new MemoryStore());
    ipadService.saveSettings({
      ...ipadService.getSettings(),
      sync: { iCloudEnabled: true }
    });
    ipadService.upsertImportedGames(
      [
        {
          id: "lichess:ipad-analyzed-1",
          platform: "lichess",
          username: "shuz",
          userColor: "w",
          playedAt: "2026-12-05T10:00:00.000Z",
          timeControl: "600+0",
          timeClass: "rapid",
          rated: true,
          white: { username: "shuz", rating: 1550, isAi: false },
          black: { username: "rival", rating: 1540, isAi: false },
          winner: "w",
          termination: "resign",
          pgn: "1. e4 e5 2. Nf3 Nc6 1-0"
        }
      ],
      "2026-12-05T10:00:00.000Z"
    );
    ipadService.saveGamePlyEvaluations(
      "lichess:ipad-analyzed-1",
      [],
      {
        analysisStatus: "complete",
        analysisCheckpointPly: 4,
        whiteAccuracy: 91,
        blackAccuracy: 78,
        updatedAt: "2026-12-05T10:01:00.000Z"
      }
    );
    await syncGamesV1(ipadService, zone, { now: () => "2026-12-05T10:02:00.000Z" });

    // Device B (iPhone) starts with iCloud enabled and pulls on startup.
    const iphoneService = new PracticeService(new MemoryStore());
    iphoneService.saveSettings({
      ...iphoneService.getSettings(),
      sync: { iCloudEnabled: true }
    });
    const capabilities = createTestMobilePlatformCapabilities({
      practiceService: iphoneService,
      iCloudProgressSyncClient: cloudClient
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<PracticePocScreen platformCapabilities={capabilities} />);
    });
    // Flush async microtasks for startup iCloud sync.
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }

    const statusNode = findByTestId(renderer, "global-icloud-sync-strip-status-text");
    expect(statusNode).not.toBeNull();
    expect(textContent(statusNode)).toBe("iCloud synced · 1 analyzed game");

    await act(async () => {
      renderer.unmount();
    });
  });

  it("keeps syncs shorter than 3 seconds completely silent during upload and reveals after 3 seconds", async () => {
    jest.useFakeTimers();
    try {
      const cloudClient = new FakeICloudProgressSyncClient({ legacy: "missing" }, "available");
      let resolveFetch!: () => void;
      const slowFetchGate = new Promise<void>((resolve) => {
        resolveFetch = resolve;
      });
      const baseZone = cloudClient.getZoneTransport(GAMES_V1_ZONE_NAME);
      cloudClient.createZoneTransport = () => ({
        ensureZone: () => baseZone.ensureZone(),
        fetchZoneChanges: async (token) => {
          await slowFetchGate;
          return baseZone.fetchZoneChanges(token);
        },
        modifyRecords: (input) => baseZone.modifyRecords(input)
      });

      const service = new PracticeService(new MemoryStore());
      service.saveSettings({
        ...service.getSettings(),
        sync: { iCloudEnabled: true }
      });
      const capabilities = createTestMobilePlatformCapabilities({
        practiceService: service,
        iCloudProgressSyncClient: cloudClient
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(<PracticePocScreen platformCapabilities={capabilities} />);
      });
      await act(async () => {
        jest.advanceTimersByTime(2_900);
        await Promise.resolve();
      });
      // Still under 3s -> syncing strip remains completely hidden.
      expect(findByTestId(renderer, "global-icloud-sync-strip")).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(150);
        await Promise.resolve();
      });
      // Crossed 3s -> syncing strip appears.
      expect(findByTestId(renderer, "global-icloud-sync-strip")).not.toBeNull();

      resolveFetch();
      for (let i = 0; i < 6; i += 1) {
        await act(async () => {
          await Promise.resolve();
        });
      }
      // After a >3s sync with initial uploads, shows brief upload completion (no Dismiss button)
      // and auto-dismisses after 3 seconds.
      expect(findByTestId(renderer, "global-icloud-sync-strip-dismiss")).toBeNull();
      await act(async () => {
        jest.advanceTimersByTime(3_100);
        await Promise.resolve();
      });
      expect(findByTestId(renderer, "global-icloud-sync-strip")).toBeNull();

      await act(async () => {
        renderer.unmount();
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
