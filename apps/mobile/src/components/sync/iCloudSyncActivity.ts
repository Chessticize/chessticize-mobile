import type { GamesV1ApplyResult } from "../../../../../packages/storage/src/games-sync-v1.ts";
import type { ProgressV2SyncResult } from "../../../../../packages/storage/src/progress-sync-v2.ts";
import { getActiveLocale, translate, type SupportedLocale } from "../../i18n/index.ts";

export const SYNC_BANNER_REVEAL_DELAY_MS = 3_000;
export const SYNC_ARRIVAL_DISPLAY_MS = 4_500;
export const SYNC_UPLOAD_COMPLETE_DISPLAY_MS = 3_000;
export const SYNC_BULK_PUSH_THRESHOLD = 5;
export const SYNC_BULK_PULL_THRESHOLD = 10;
export const TAB_SWITCH_ICLOUD_SYNC_COOLDOWN_MS = 20_000;

export type ICloudSyncPhase = "checking" | "pulling" | "applying" | "pushing";

export interface ICloudSyncArrivalSummary {
  newGames: number;
  analyzedGames: number;
  newPuzzles: number;
  openingNodeEvals: number;
  progressUpdates: number;
  pushedRecords: number;
}

export type ICloudSyncActivityState =
  | { status: "idle" }
  | {
      status: "syncing";
      phase: ICloudSyncPhase;
      pulledRecords: number;
      appliedItems: number;
      totalApplyItems: number;
      pushedRecords: number;
      remainingPushRecords: number;
      totalPushRecords: number;
      /**
       * True only once the sync is manual, has active multi-record transfer work,
       * or has been running longer than `SYNC_BANNER_REVEAL_DELAY_MS`.
       * Keeps fast background no-op checks completely invisible.
       */
      visible: boolean;
    }
  | {
      status: "arrived";
      summary: ICloudSyncArrivalSummary;
      completedAtMs: number;
    }
  | {
      status: "error";
      pendingUploadCount: number;
    };

export const IDLE_ICLOUD_SYNC_ACTIVITY: ICloudSyncActivityState = { status: "idle" };

export function createInitialSyncingActivity(visible: boolean): Extract<
  ICloudSyncActivityState,
  { status: "syncing" }
> {
  return {
    status: "syncing",
    phase: "checking",
    pulledRecords: 0,
    appliedItems: 0,
    totalApplyItems: 0,
    pushedRecords: 0,
    remainingPushRecords: 0,
    totalPushRecords: 0,
    visible
  };
}

export function buildICloudSyncArrivalSummary(params: {
  progressResult?: ProgressV2SyncResult | undefined;
  gamesApplied?: GamesV1ApplyResult | undefined;
  gamesPushedRecords?: number | undefined;
}): ICloudSyncArrivalSummary {
  const { progressResult, gamesApplied, gamesPushedRecords = 0 } = params;
  const progressUpdates = progressResult
    ? progressResult.imported.ratings +
      progressResult.imported.attempts +
      progressResult.imported.reviewQueue +
      progressResult.imported.sprintSessions +
      progressResult.imported.practiceRuns
    : 0;
  const progressPushed = progressResult?.pushedRecordCount ?? 0;

  return {
    newGames: gamesApplied?.newGames ?? 0,
    analyzedGames: gamesApplied?.analyzedGames ?? 0,
    newPuzzles: (gamesApplied?.newUserPuzzles ?? 0) + (gamesApplied?.newOpeningPuzzles ?? 0),
    openingNodeEvals: gamesApplied?.openingNodeEvals ?? 0,
    progressUpdates,
    pushedRecords: progressPushed + gamesPushedRecords
  };
}

export function hasMeaningfulRemoteArrival(summary: ICloudSyncArrivalSummary): boolean {
  return (
    summary.newGames > 0 ||
    summary.analyzedGames > 0 ||
    summary.newPuzzles > 0 ||
    summary.openingNodeEvals > 0 ||
    summary.progressUpdates > 0
  );
}

export function arrivalNavigationTarget(
  summary: ICloudSyncArrivalSummary
): "games" | "openings" | null {
  if (summary.newGames > 0 || summary.analyzedGames > 0 || summary.newPuzzles > 0) {
    return "games";
  }
  if (summary.openingNodeEvals > 0) {
    return "openings";
  }
  return null;
}

export function isICloudSyncBannerVisible(state: ICloudSyncActivityState): boolean {
  if (state.status === "idle") {
    return false;
  }
  if (state.status === "syncing") {
    return state.visible;
  }
  return true;
}

export function syncProgressFraction(state: ICloudSyncActivityState): number | null {
  if (state.status !== "syncing") {
    return null;
  }
  if (state.phase === "pushing" && state.totalPushRecords >= SYNC_BULK_PUSH_THRESHOLD) {
    return Math.min(1, Math.max(0, state.pushedRecords / state.totalPushRecords));
  }
  if (state.phase === "applying" && state.totalApplyItems >= SYNC_BULK_PULL_THRESHOLD) {
    return Math.min(1, Math.max(0, state.appliedItems / state.totalApplyItems));
  }
  return null;
}

export function formatICloudArrivalSummaryParts(
  summary: ICloudSyncArrivalSummary,
  locale: SupportedLocale = getActiveLocale()
): string | null {
  const parts: string[] = [];

  if (summary.analyzedGames > 0 && summary.newGames === 0) {
    parts.push(
      translate(locale, "sync.banner.analyzedGamesCount", { count: summary.analyzedGames })
    );
  } else if (summary.analyzedGames > 0 && summary.newGames <= summary.analyzedGames) {
    parts.push(
      translate(locale, "sync.banner.analyzedGamesCount", { count: summary.analyzedGames })
    );
  } else if (summary.analyzedGames > 0 && summary.newGames > summary.analyzedGames) {
    parts.push(
      translate(locale, "sync.banner.gamesWithAnalyzed", {
        games: translate(locale, "games.batch.gamesCount", { count: summary.newGames }),
        analyzed: summary.analyzedGames
      })
    );
  } else if (summary.newGames > 0) {
    parts.push(translate(locale, "games.batch.gamesCount", { count: summary.newGames }));
  }

  if (summary.newPuzzles > 0 && parts.length < 2) {
    parts.push(translate(locale, "common.puzzlesCount", { count: summary.newPuzzles }));
  }

  if (summary.openingNodeEvals > 0 && parts.length < 2) {
    parts.push(translate(locale, "sync.banner.openingAnalysis"));
  }

  if (parts.length === 0 && summary.progressUpdates > 0) {
    parts.push(translate(locale, "sync.banner.progressUpdates", { count: summary.progressUpdates }));
  }

  if (parts.length === 0) {
    return null;
  }
  return parts.join(" · ");
}

export function formatICloudSyncBannerHeadline(
  state: ICloudSyncActivityState,
  locale: SupportedLocale = getActiveLocale()
): string {
  if (state.status === "idle") {
    return "";
  }
  if (state.status === "syncing") {
    if (state.phase === "pushing" && state.remainingPushRecords > 0) {
      return translate(locale, "sync.banner.uploading", { count: state.remainingPushRecords });
    }
    if (state.phase === "applying" && state.totalApplyItems > 0) {
      return translate(locale, "sync.banner.applying", {
        applied: state.appliedItems,
        total: state.totalApplyItems
      });
    }
    if (state.phase === "pulling" && state.pulledRecords > 0) {
      return translate(locale, "sync.banner.downloading", { count: state.pulledRecords });
    }
    return translate(locale, "sync.banner.syncing");
  }
  if (state.status === "arrived") {
    const summaryText = formatICloudArrivalSummaryParts(state.summary, locale);
    if (summaryText) {
      return translate(locale, "sync.banner.syncedSummary", { summary: summaryText });
    }
    if (state.summary.pushedRecords > 1) {
      return translate(locale, "sync.banner.uploadedCount", {
        count: state.summary.pushedRecords
      });
    }
    return translate(locale, "sync.banner.uploaded");
  }
  if (state.pendingUploadCount > 0) {
    return translate(locale, "sync.banner.failedPending", { count: state.pendingUploadCount });
  }
  return translate(locale, "sync.banner.failed");
}

export function formatCombinedSettingsSyncStatus(params: {
  progressResult: ProgressV2SyncResult;
  gamesApplied?: GamesV1ApplyResult;
  gamesPushedRecords?: number;
  pendingUploadCount?: number;
  locale?: SupportedLocale;
}): string {
  const {
    progressResult,
    gamesApplied,
    gamesPushedRecords = 0,
    pendingUploadCount = 0,
    locale = getActiveLocale()
  } = params;
  if (progressResult.status === "disabled") {
    return translate(locale, "settings.sync.statusIsOff");
  }
  const summary = buildICloudSyncArrivalSummary({
    progressResult,
    gamesApplied,
    gamesPushedRecords
  });
  const arrivalText = formatICloudArrivalSummaryParts(summary, locale);
  let base: string;
  if (arrivalText) {
    // Preserve exact legacy ProgressV2-only string when only ProgressV2 records arrived.
    if (
      summary.newGames === 0 &&
      summary.analyzedGames === 0 &&
      summary.newPuzzles === 0 &&
      summary.openingNodeEvals === 0 &&
      summary.progressUpdates > 0
    ) {
      base = translate(locale, "settings.sync.statusSyncedUpdates", {
        count: summary.progressUpdates
      });
    } else {
      base = `${translate(locale, "settings.sync.statusSynced")} · ${arrivalText}`;
    }
  } else {
    base = translate(locale, "settings.sync.statusSynced");
  }
  if (pendingUploadCount > 0) {
    return `${base} · ${translate(locale, "settings.sync.pendingUploads", { count: pendingUploadCount })}`;
  }
  return base;
}

export function formatSettingsSyncDetail(params: {
  status: string;
  lastSyncedAtMs: number | null;
  pendingUploadCount: number;
  nowMs: number;
  locale?: SupportedLocale;
}): string {
  const { status, lastSyncedAtMs, pendingUploadCount, nowMs, locale = getActiveLocale() } = params;
  const parts: string[] = [status];
  if (pendingUploadCount > 0 && !status.includes(String(pendingUploadCount))) {
    parts.push(translate(locale, "settings.sync.pendingUploads", { count: pendingUploadCount }));
  }
  if (lastSyncedAtMs !== null && Number.isFinite(lastSyncedAtMs)) {
    const elapsedSec = Math.max(0, Math.floor((nowMs - lastSyncedAtMs) / 1000));
    const timeLabel =
      elapsedSec < 60
        ? translate(locale, "settings.sync.justNow")
        : elapsedSec < 3600
          ? translate(locale, "settings.sync.minutesAgo", {
              count: Math.floor(elapsedSec / 60)
            })
          : elapsedSec < 86_400
            ? translate(locale, "settings.sync.hoursAgo", {
                count: Math.floor(elapsedSec / 3600)
              })
            : translate(locale, "settings.sync.daysAgo", {
                count: Math.floor(elapsedSec / 86_400)
              });
    parts.push(translate(locale, "settings.sync.lastSyncedAt", { time: timeLabel }));
  }
  return parts.join(" · ");
}
