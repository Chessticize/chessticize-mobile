import type React from "react";
import { useEffect, useRef, useState } from "react";
import type { PremoveMode, ReviewReminderDecision } from "../../../../../../packages/core/src/index.ts";
import { DEFAULT_PREMOVE_MODE } from "../../../../../../packages/core/src/index.ts";
import type { ReviewReminderPreference } from "../../../../../../packages/storage/src/practice-store.ts";
import {
  fingerprintOpaqueToken,
  ProgressV2SyncCancelledError,
  syncPracticeProgressV2
} from "../../../../../../packages/storage/src/progress-sync-v2.ts";
import {
  GAMES_V1_ZONE_NAME,
  hasGamesV1RemoteChanges,
  syncGamesV1,
  type GamesV1ApplyResult,
  type GamesV1SyncProgress
} from "../../../../../../packages/storage/src/games-sync-v1.ts";
import {
  captureProgressForSupport,
  PROGRESS_V2_RELEASE_PHASE,
  resolveProgressV2ActivePhase,
  type ICloudAccountStatus
} from "../../../platform/iCloudProgressSync.ts";
import {
  captureICloudSyncFailure,
  formatAndroidSupportOverviewDiagnostic,
  formatICloudSyncFailureDiagnostic,
  formatICloudSyncOverviewDiagnostic,
  iCloudSyncAttemptLabel,
  type ICloudSyncDiagnosticMetadata,
  type ICloudSyncFailureDiagnostic,
  type SupportDiagnosticMetadata
} from "../../../platform/iCloudSyncDiagnostics.ts";
import type { MobilePlatformCapabilities } from "../../../platform/mobilePlatformCapabilities.ts";
import {
  computeReviewReminderDecision,
  reminderScheduleKey,
  type ReviewReminderPermissionStatus,
  type ReviewReminderScheduleResult
} from "../../../platform/reviewReminderScheduler.ts";
import {
  useAppearance,
  useBoardAppearance,
  type AppearancePreference,
  type BoardThemeId,
  type ChessPieceSetId
} from "../../../theme/index.ts";
import {
  getActiveLocale,
  resolvePreferredLocale,
  translate,
  useI18n,
  type LanguagePreference
} from "../../../i18n/index.ts";
import type {
  ICloudSyncErrorDetailsPresentation,
  ICloudSyncSupportBundlePresentation
} from "../../ICloudSyncErrorDetails.tsx";
import type { MoveFeedbackPreferences } from "../../MoveFeedbackSettingsSection.tsx";
import { errorMessage } from "../shared/practiceUtils.ts";
import {
  buildICloudSyncArrivalSummary,
  createInitialSyncingActivity,
  formatCombinedSettingsSyncStatus,
  hasMeaningfulRemoteArrival,
  IDLE_ICLOUD_SYNC_ACTIVITY,
  SYNC_ARRIVAL_DISPLAY_MS,
  SYNC_BANNER_REVEAL_DELAY_MS,
  SYNC_BULK_PULL_THRESHOLD,
  SYNC_BULK_PUSH_THRESHOLD,
  SYNC_UPLOAD_COMPLETE_DISPLAY_MS,
  type ICloudSyncActivityState
} from "../../sync/iCloudSyncActivity.ts";
import {
  iCloudAccountStatusMessage,
  localReminderTarget,
  reviewReminderScheduleStatusLabel
} from "./SettingsPanel.tsx";

// Settings-owned state and actions for PracticePocScreen (#685 phase 2):
// review reminders, iCloud progress sync and its support diagnostics,
// appearance, move feedback and the advanced ratings disclosure. The screen
// passes in the orchestration it still owns (state refresh, back-gesture
// deferral, tracing and the clock) and keeps rendering SettingsPanel.
export type SettingsControllerTraceEvent = {
  type: "move-ignored";
  reason: string;
};

export type SettingsControllerInput = {
  currentTimeMs: () => number;
  deferBackRelevantTransition: (key: string, resumeAfterCancel: () => void) => boolean;
  emitTrace: (event: SettingsControllerTraceEvent) => void;
  iCloudSyncErrorDetails: ICloudSyncErrorDetailsPresentation | undefined;
  iCloudSyncSupportBundle: ICloudSyncSupportBundlePresentation | undefined;
  nowIso: () => string;
  nowMsRef: React.RefObject<number>;
  onGamesV1RemoteApplied?: (applied: GamesV1ApplyResult) => void;
  platformCapabilities: MobilePlatformCapabilities;
  refreshState: () => void;
  setSettingsRevision: React.Dispatch<React.SetStateAction<number>>;
};

export function useSettingsController({
  currentTimeMs,
  deferBackRelevantTransition,
  emitTrace,
  iCloudSyncErrorDetails,
  iCloudSyncSupportBundle,
  nowIso,
  nowMsRef,
  onGamesV1RemoteApplied,
  platformCapabilities,
  refreshState,
  setSettingsRevision
}: SettingsControllerInput) {
  const service = platformCapabilities.storage.practiceService;
  const scheduler = platformCapabilities.reminders.scheduler;
  const notificationClient = platformCapabilities.reminders.notificationClient;
  const progressProtection = platformCapabilities.progressProtection;
  const iCloudSyncClient = platformCapabilities.progressSync.client;
  const iCloudSyncDiagnosticsClient = platformCapabilities.progressSync.diagnostics;
  const reminderScheduleKeyRef = useRef<string | null>(null);

  const reviewReminderPromptDismissedRef = useRef(false);
  const iCloudSyncInFlightRef = useRef<Promise<string> | null>(null);
  const iCloudSyncGenerationRef = useRef(0);
  const lastICloudSyncCompletedAtMsRef = useRef<number>(0);
  const pendingFollowUpSyncReasonRef = useRef<string | null>(null);
  const onGamesV1RemoteAppliedRef = useRef(onGamesV1RemoteApplied);
  onGamesV1RemoteAppliedRef.current = onGamesV1RemoteApplied;

  const [reviewReminderPreference, setReviewReminderPreference] = useState<ReviewReminderPreference>(() => service.getReviewReminderPreference());
  const [notificationPermissionStatus, setNotificationPermissionStatus] = useState<ReviewReminderPermissionStatus>("unavailable");
  const [reviewReminderScheduleStatus, setReviewReminderScheduleStatus] = useState("unavailable");
  const [reviewReminderPermissionPromptVisible, setReviewReminderPermissionPromptVisible] = useState(false);

  const [settingsAdvancedRatingsOpen, setSettingsAdvancedRatingsOpen] = useState(false);

  const [iCloudSyncEnabled, setICloudSyncEnabled] = useState(() => service.getSettings().sync.iCloudEnabled);
  const [iCloudSyncStatus, setICloudSyncStatus] = useState(() => (
    service.getSettings().sync.iCloudEnabled
      ? translate(getActiveLocale(), "settings.sync.statusReady")
      : translate(getActiveLocale(), "settings.sync.statusOff")
  ));
  const [iCloudSyncInProgress, setICloudSyncInProgress] = useState(false);
  const [iCloudSyncActivity, setICloudSyncActivity] = useState<ICloudSyncActivityState>(
    IDLE_ICLOUD_SYNC_ACTIVITY
  );
  const [iCloudLastSyncedAtMs, setICloudLastSyncedAtMs] = useState<number | null>(() => {
    const gamesState = service.gamesV1.readState();
    const latestIso = gamesState.lastPushAt && gamesState.lastPullAt
      ? (gamesState.lastPushAt > gamesState.lastPullAt ? gamesState.lastPushAt : gamesState.lastPullAt)
      : (gamesState.lastPullAt ?? gamesState.lastPushAt);
    if (!latestIso) {
      return null;
    }
    const parsed = Date.parse(latestIso);
    return Number.isFinite(parsed) ? parsed : null;
  });
  const [iCloudPendingUploadCount, setICloudPendingUploadCount] = useState<number>(() =>
    service.gamesV1.getOutboxStats().pendingCount +
    service.getProgressV2Diagnostics().pendingOutboxCount
  );
  const syncBannerRevealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncArrivalDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncBannerWasVisibleRef = useRef(false);

  const clearSyncActivityTimers = () => {
    if (syncBannerRevealTimerRef.current !== null) {
      clearTimeout(syncBannerRevealTimerRef.current);
      syncBannerRevealTimerRef.current = null;
    }
    if (syncArrivalDismissTimerRef.current !== null) {
      clearTimeout(syncArrivalDismissTimerRef.current);
      syncArrivalDismissTimerRef.current = null;
    }
  };

  const dismissICloudSyncActivity = () => {
    clearSyncActivityTimers();
    setICloudSyncActivity((current) =>
      current.status === "syncing" ? current : IDLE_ICLOUD_SYNC_ACTIVITY
    );
  };

  useEffect(() => () => {
    clearSyncActivityTimers();
  }, []);

  const iCloudAccountStatusRef =
    useRef<ICloudAccountStatus | "not_checked">("not_checked");
  const [lastICloudSyncFailure, setLastICloudSyncFailure] =
    useState<ICloudSyncFailureDiagnostic | undefined>();
  const [moveFeedbackPreferences, setMoveFeedbackPreferences] = useState<MoveFeedbackPreferences>(
    () => service.getSettings().moveFeedback
  );
  const [premoveMode, setPremoveModePreference] = useState<PremoveMode>(
    () => service.getSettings().premoveMode ?? DEFAULT_PREMOVE_MODE
  );
  const [appearance, setAppearancePreference] = useState<AppearancePreference>(
    () => service.getSettings().appearance
  );
  const [lightBoardTheme, setLightBoardThemePreference] = useState<BoardThemeId>(
    () => service.getSettings().lightBoardTheme
  );
  const [darkBoardTheme, setDarkBoardThemePreference] = useState<BoardThemeId>(
    () => service.getSettings().darkBoardTheme
  );
  const [pieceSet, setPieceSetPreference] = useState<ChessPieceSetId>(
    () => service.getSettings().pieceSet
  );
  const { setAppearance } = useAppearance();
  const {
    setLightBoardTheme,
    setDarkBoardTheme,
    setPieceSet
  } = useBoardAppearance();
  const [language, setLanguageState] = useState<LanguagePreference>(
    () => service.getSettings().language ?? "system"
  );
  const { locale, preferredLanguages, setLanguagePreference, t } = useI18n();

  const progressV2Diagnostics = service.getProgressV2Diagnostics();
  const activeProgressV2Phase = resolveProgressV2ActivePhase(progressV2Diagnostics.phase);
  const syncDiagnosticMetadata = {
    appVersion: platformCapabilities.applicationMetadata.versionName,
    ...(platformCapabilities.applicationMetadata.buildNumber
      ? { buildNumber: platformCapabilities.applicationMetadata.buildNumber }
      : {}),
    iCloudAccountStatus: iCloudAccountStatusRef.current,
    iCloudSyncEnabled,
    latestSyncStatus: iCloudSyncStatus,
    progressV2: {
      phase: activeProgressV2Phase,
      zoneInitialized: progressV2Diagnostics.zoneInitialized,
      ...(progressV2Diagnostics.serverChangeTokenFingerprint === undefined
        ? {}
        : { serverChangeTokenFingerprint: progressV2Diagnostics.serverChangeTokenFingerprint }),
      pendingOutboxCount: progressV2Diagnostics.pendingOutboxCount,
      ...(progressV2Diagnostics.oldestPendingOutboxAt === undefined
        ? {}
        : { oldestPendingOutboxAt: progressV2Diagnostics.oldestPendingOutboxAt }),
      ...(progressV2Diagnostics.lastPullAt === undefined
        ? {}
        : { lastPullAt: progressV2Diagnostics.lastPullAt }),
      ...(progressV2Diagnostics.lastPushAt === undefined
        ? {}
        : { lastPushAt: progressV2Diagnostics.lastPushAt }),
      legacyImportPending: progressV2Diagnostics.pendingV1ChangeTag !== undefined,
      ...(progressV2Diagnostics.lastV1ChangeTag === undefined
        ? {}
        : {
            lastV1ChangeTagFingerprint: fingerprintOpaqueToken(
              progressV2Diagnostics.lastV1ChangeTag
            )
          }),
      ...(progressV2Diagnostics.lastV1ImportAt === undefined
        ? {}
        : { lastV1ImportAt: progressV2Diagnostics.lastV1ImportAt }),
      ...(progressV2Diagnostics.lastV1CheckAt === undefined
        ? {}
        : { lastV1CheckAt: progressV2Diagnostics.lastV1CheckAt }),
      ...(progressV2Diagnostics.lastV1CheckStatus === undefined
        ? {}
        : { lastV1CheckStatus: progressV2Diagnostics.lastV1CheckStatus })
    }
  };
  const supportDiagnosticMetadata: SupportDiagnosticMetadata =
    progressProtection.kind === "android_managed_backup"
      ? {
          appVersion: platformCapabilities.applicationMetadata.versionName,
          ...(platformCapabilities.applicationMetadata.buildNumber
            ? { buildNumber: platformCapabilities.applicationMetadata.buildNumber }
            : {}),
          platform: "android",
          progressProtection: "android_managed_backup"
        }
      : syncDiagnosticMetadata;
  const generatedSupportBundle = iCloudSyncDiagnosticsClient
    ? {
        onDiscard: async (result) => {
          if (result.bundleUrl) {
            await iCloudSyncDiagnosticsClient.discardSupportBundle(result.bundleUrl);
          }
        },
        onPrepare: async () => {
          const createdAt = new Date(currentTimeMs()).toISOString();
          const cloudCapture = progressProtection.kind === "android_managed_backup"
            ? undefined
            : iCloudSyncClient
              ? await captureProgressForSupport(
                  iCloudSyncClient,
                  activeProgressV2Phase
                )
              : {
                  formatVersion: 2 as const,
                  accountStatus: "unavailable" as const,
                  v2: {
                    status: "unavailable" as const,
                    ndjson: "",
                    recordCount: 0,
                    deletionCount: 0,
                    familyCounts: {},
                    bytes: 0,
                    startedAt: createdAt,
                    completedAt: createdAt,
                    unavailableReason: "icloud_v2_transport_unavailable"
                  },
                  v1: {
                    status: activeProgressV2Phase === "sealed"
                      ? "skipped_sealed" as const
                      : "unavailable" as const,
                    ...(activeProgressV2Phase === "sealed"
                      ? {}
                      : { unavailableReason: "icloud_v1_transport_unavailable" })
                  }
                };
          const preparedMetadata: SupportDiagnosticMetadata =
            progressProtection.kind === "android_managed_backup"
              ? supportDiagnosticMetadata
              : {
                  ...syncDiagnosticMetadata,
                  iCloudAccountStatus: cloudCapture?.accountStatus ?? "unavailable"
                };
          const prepared = await iCloudSyncDiagnosticsClient.prepareSupportBundle({
            ...(cloudCapture === undefined ? {} : { cloudCapture }),
            diagnosticText: progressProtection.kind === "android_managed_backup"
              ? formatAndroidSupportOverviewDiagnostic(
                  preparedMetadata,
                  createdAt
                )
              : formatICloudSyncOverviewDiagnostic(
                  preparedMetadata as ICloudSyncDiagnosticMetadata,
                  createdAt,
                  lastICloudSyncFailure
                ),
            metadata: preparedMetadata
          });
          return prepared;
        },
        onShare: async (result) => {
          if (!result.bundleUrl) {
            throw new Error("The prepared support bundle is unavailable.");
          }
          await iCloudSyncDiagnosticsClient.shareSupportBundle(result.bundleUrl);
        },
        platform: progressProtection.kind === "android_managed_backup"
          ? "android"
          : "ios"
      } satisfies ICloudSyncSupportBundlePresentation
    : undefined;
  const effectiveSupportBundle = iCloudSyncSupportBundle ?? generatedSupportBundle;
  const generatedErrorDetails = lastICloudSyncFailure && iCloudSyncStatus === t("settings.sync.statusFailed")
    ? {
        copyText: formatICloudSyncFailureDiagnostic(
          lastICloudSyncFailure,
          syncDiagnosticMetadata
        ),
        message: lastICloudSyncFailure.message,
        occurredAtLabel: new Date(lastICloudSyncFailure.occurredAt).toLocaleString(),
        onCopy: async (text: string) => {
          if (!iCloudSyncDiagnosticsClient) {
            throw new Error("Clipboard access is unavailable.");
          }
          await iCloudSyncDiagnosticsClient.copyText(text);
        },
        supportBundle: effectiveSupportBundle
      } satisfies ICloudSyncErrorDetailsPresentation
    : undefined;
  const effectiveErrorDetails = iCloudSyncErrorDetails ?? generatedErrorDetails;

  useEffect(() => {
    const enabled = service.getSettings().sync.iCloudEnabled;
    setICloudSyncEnabled(enabled);
    if (!enabled) {
      setICloudSyncStatus(t("settings.sync.statusOff"));
      return;
    }
    if (!iCloudSyncClient) {
      setICloudSyncStatus(t("settings.sync.statusUnavailable"));
      return;
    }
    setICloudSyncStatus(t("settings.sync.statusReady"));
    void runICloudProgressSync("startup");
    // Sync is intentionally triggered only when the client or backing service changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iCloudSyncClient, service]);

  function saveReviewReminderPreference(preference: ReviewReminderPreference): void {
    const saved = service.saveReviewReminderPreference(preference);
    setReviewReminderPreference(saved);
    setSettingsRevision((current) => current + 1);
    refreshReviewReminder("settings", true);
  }

  async function requestReviewReminderPermission(): Promise<ReviewReminderPermissionStatus> {
    if (!notificationClient) {
      setNotificationPermissionStatus("unavailable");
      return "unavailable";
    }
    try {
      const status = await notificationClient.requestAuthorization();
      setNotificationPermissionStatus(status);
      const finishPermissionPrompt = () => {
        setReviewReminderPermissionPromptVisible(false);
        reviewReminderPromptDismissedRef.current = true;
      };
      if (!deferBackRelevantTransition("review-reminder-permission", finishPermissionPrompt)) {
        finishPermissionPrompt();
      }
      if (status === "authorized") {
        refreshReviewReminder("permission", true);
      }
      return status;
    } catch {
      setNotificationPermissionStatus("unavailable");
      return "unavailable";
    }
  }

  async function openReviewReminderSystemSettings(): Promise<void> {
    if (!notificationClient) {
      return;
    }
    await notificationClient.openSystemSettings();
    try {
      setNotificationPermissionStatus(await notificationClient.getAuthorizationStatus());
    } catch {
      setNotificationPermissionStatus("unavailable");
    }
  }

  function saveICloudSyncEnabled(enabled: boolean): void {
    iCloudSyncGenerationRef.current += 1;
    iCloudSyncInFlightRef.current = null;
    pendingFollowUpSyncReasonRef.current = null;
    clearSyncActivityTimers();
    setICloudSyncInProgress(false);
    setICloudSyncActivity(IDLE_ICLOUD_SYNC_ACTIVITY);
    service.saveSettings({
      ...service.getSettings(),
      sync: {
        iCloudEnabled: enabled
      }
    });
    setICloudSyncEnabled(enabled);
    setSettingsRevision((current) => current + 1);
    if (!enabled) {
      setICloudSyncStatus(t("settings.sync.statusOff"));
      return;
    }
    setICloudSyncStatus(iCloudSyncClient ? t("settings.sync.statusReady") : t("settings.sync.statusUnavailable"));
    if (iCloudSyncClient) {
      void runICloudProgressSync("settings-enabled");
    }
  }

  function saveMoveFeedbackPreferences(preferences: MoveFeedbackPreferences): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      moveFeedback: preferences
    });
    setMoveFeedbackPreferences(saved.moveFeedback);
    setSettingsRevision((current) => current + 1);
  }

  function savePremoveMode(next: PremoveMode): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      premoveMode: next
    });
    setPremoveModePreference(saved.premoveMode ?? DEFAULT_PREMOVE_MODE);
    setSettingsRevision((current) => current + 1);
  }

  function saveAppearance(next: AppearancePreference): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      appearance: next
    });
    setAppearancePreference(saved.appearance);
    setAppearance(saved.appearance);
  }

  function saveLightBoardTheme(next: BoardThemeId): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      lightBoardTheme: next
    });
    setLightBoardThemePreference(saved.lightBoardTheme);
    setLightBoardTheme(saved.lightBoardTheme);
  }

  function saveDarkBoardTheme(next: BoardThemeId): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      darkBoardTheme: next
    });
    setDarkBoardThemePreference(saved.darkBoardTheme);
    setDarkBoardTheme(saved.darkBoardTheme);
  }

  function savePieceSet(next: ChessPieceSetId): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      pieceSet: next
    });
    setPieceSetPreference(saved.pieceSet);
    setPieceSet(saved.pieceSet);
  }

  function saveLanguage(next: LanguagePreference): void {
    const saved = service.saveSettings({
      ...service.getSettings(),
      language: next
    });
    const savedLanguage = saved.language ?? "system";
    setLanguageState(savedLanguage);
    setLanguagePreference(savedLanguage);
    setSettingsRevision((current) => current + 1);
    const nextLocale = resolvePreferredLocale(preferredLanguages, savedLanguage);
    refreshReviewReminder("language", true, nextLocale);
  }

  function requestQuietICloudSync(
    reason: string,
    options?: { minIntervalMs?: number }
  ): void {
    if (!service.getSettings().sync.iCloudEnabled || !iCloudSyncClient) {
      return;
    }
    if (iCloudSyncInFlightRef.current) {
      pendingFollowUpSyncReasonRef.current = reason;
      return;
    }
    const minIntervalMs = options?.minIntervalMs ?? 0;
    if (
      minIntervalMs > 0 &&
      lastICloudSyncCompletedAtMsRef.current > 0 &&
      currentTimeMs() - lastICloudSyncCompletedAtMsRef.current < minIntervalMs
    ) {
      return;
    }
    void runICloudProgressSync(reason);
  }

  async function runICloudProgressSync(reason: string): Promise<string> {
    const activeLocale = getActiveLocale();
    if (!service.getSettings().sync.iCloudEnabled) {
      setICloudSyncStatus(translate(activeLocale, "settings.sync.statusOff"));
      return translate(activeLocale, "settings.sync.statusIsOff");
    }
    if (!iCloudSyncClient) {
      setICloudSyncStatus(translate(activeLocale, "settings.sync.statusUnavailable"));
      return translate(activeLocale, "settings.sync.statusUnavailableFull");
    }
    if (iCloudSyncInFlightRef.current) {
      if (reason === "app-background" || reason === "manual" || reason === "games-refresh") {
        pendingFollowUpSyncReasonRef.current = reason;
      }
      if (reason === "manual" || reason === "games-refresh") {
        syncBannerWasVisibleRef.current = true;
        setICloudSyncActivity((current) =>
          current.status === "syncing" ? { ...current, visible: true } : current
        );
      }
      return iCloudSyncInFlightRef.current;
    }

    const generation = iCloudSyncGenerationRef.current;
    const isCurrent = () =>
      generation === iCloudSyncGenerationRef.current &&
      service.getSettings().sync.iCloudEnabled;

    const readPendingUploadCount = (): number =>
      service.gamesV1.getOutboxStats().pendingCount +
      service.getProgressV2Diagnostics().pendingOutboxCount;

    let syncFailed = false;
    const work = (async () => {
      clearSyncActivityTimers();
      setICloudSyncInProgress(true);
      const initialPendingCount = readPendingUploadCount();
      setICloudPendingUploadCount(initialPendingCount);
      const startVisibleImmediately =
        reason === "manual" ||
        reason === "games-refresh" ||
        initialPendingCount >= SYNC_BULK_PUSH_THRESHOLD;
      syncBannerWasVisibleRef.current = startVisibleImmediately;
      setICloudSyncActivity(createInitialSyncingActivity(startVisibleImmediately));
      if (!startVisibleImmediately) {
        syncBannerRevealTimerRef.current = setTimeout(() => {
          syncBannerRevealTimerRef.current = null;
          if (!isCurrent()) {
            return;
          }
          syncBannerWasVisibleRef.current = true;
          setICloudSyncActivity((current) =>
            current.status === "syncing" ? { ...current, visible: true } : current
          );
        }, SYNC_BANNER_REVEAL_DELAY_MS);
      }

      let backgroundTaskAcquired = false;
      if (iCloudSyncClient.beginSyncBackgroundTask) {
        try {
          backgroundTaskAcquired = await iCloudSyncClient.beginSyncBackgroundTask();
        } catch {
          backgroundTaskAcquired = false;
        }
      }
      try {
        const accountStatus = await iCloudSyncClient.getAccountStatus();
        if (!isCurrent()) {
          clearSyncActivityTimers();
          setICloudSyncActivity(IDLE_ICLOUD_SYNC_ACTIVITY);
          setICloudSyncStatus(translate(getActiveLocale(), "settings.sync.statusOff"));
          return translate(getActiveLocale(), "settings.sync.statusIsOff");
        }
        iCloudAccountStatusRef.current = accountStatus;
        if (accountStatus !== "available") {
          clearSyncActivityTimers();
          setICloudSyncActivity(IDLE_ICLOUD_SYNC_ACTIVITY);
          const message = iCloudAccountStatusMessage(accountStatus, getActiveLocale());
          setICloudSyncStatus(message);
          return message;
        }
        const result = await syncPracticeProgressV2(service, iCloudSyncClient, {
          desiredPhase: PROGRESS_V2_RELEASE_PHASE,
          deviceId: "ios-mobile",
          now: nowIso,
          isCurrent
        });
        let gamesApplied: GamesV1ApplyResult | undefined;
        let gamesPushedRecords = 0;
        let notifiedGamesApplied = false;
        let pendingRemoteApplied: GamesV1ApplyResult | null = null;
        let lastRemoteNotifyAtMs = 0;
        let lastProgressUiAtMs = 0;
        const REMOTE_NOTIFY_THROTTLE_MS = 350;
        const PROGRESS_UI_THROTTLE_MS = 120;
        const flushPendingRemoteApplied = () => {
          if (!pendingRemoteApplied || !isCurrent()) {
            pendingRemoteApplied = null;
            return;
          }
          const batchToNotify = pendingRemoteApplied;
          pendingRemoteApplied = null;
          lastRemoteNotifyAtMs = currentTimeMs();
          notifiedGamesApplied = true;
          onGamesV1RemoteAppliedRef.current?.(batchToNotify);
          refreshState();
        };
        const handleGamesProgress = (progress: GamesV1SyncProgress) => {
          if (!isCurrent()) {
            return;
          }
          const nowMs = currentTimeMs();
          const hasSubstantiveTransfer =
            (progress.phase === "pulling" && progress.pulledRecords >= SYNC_BULK_PULL_THRESHOLD) ||
            (progress.phase === "applying" && progress.totalItems >= SYNC_BULK_PULL_THRESHOLD) ||
            (progress.phase === "pushing" && progress.totalRecords >= SYNC_BULK_PUSH_THRESHOLD);
          const isTerminalStep =
            (progress.phase === "pushing" && progress.remainingRecords === 0) ||
            (progress.phase === "applying" && progress.appliedItems >= progress.totalItems);
          if (
            !isTerminalStep &&
            lastProgressUiAtMs > 0 &&
            nowMs - lastProgressUiAtMs < PROGRESS_UI_THROTTLE_MS
          ) {
            return;
          }
          lastProgressUiAtMs = nowMs;
          if (hasSubstantiveTransfer) {
            syncBannerWasVisibleRef.current = true;
          }
          if (progress.phase === "pushing") {
            setICloudPendingUploadCount(progress.remainingRecords);
          }
          setICloudSyncActivity((current) => {
            if (current.status !== "syncing") {
              return current;
            }
            const visible = current.visible || hasSubstantiveTransfer;
            if (progress.phase === "pulling") {
              return {
                ...current,
                phase: "pulling",
                pulledRecords: progress.pulledRecords,
                visible
              };
            }
            if (progress.phase === "applying") {
              return {
                ...current,
                phase: "applying",
                appliedItems: progress.appliedItems,
                totalApplyItems: progress.totalItems,
                visible
              };
            }
            return {
              ...current,
              phase: "pushing",
              pushedRecords: progress.pushedRecords,
              remainingPushRecords: progress.remainingRecords,
              totalPushRecords: progress.totalRecords,
              visible
            };
          });
        };
        if (iCloudSyncClient.createZoneTransport && isCurrent()) {
          try {
            const gamesResult = await syncGamesV1(
              service,
              iCloudSyncClient.createZoneTransport(GAMES_V1_ZONE_NAME),
              {
                now: nowIso,
                isCurrent,
                onProgress: handleGamesProgress,
                onRemoteApplied: (appliedBatch) => {
                  if (!isCurrent()) {
                    return;
                  }
                  if (pendingRemoteApplied) {
                    pendingRemoteApplied = {
                      linkedAccounts: pendingRemoteApplied.linkedAccounts + appliedBatch.linkedAccounts,
                      importedGames: pendingRemoteApplied.importedGames + appliedBatch.importedGames,
                      newGames: pendingRemoteApplied.newGames + appliedBatch.newGames,
                      analyzedGames: pendingRemoteApplied.analyzedGames + appliedBatch.analyzedGames,
                      userPuzzles: pendingRemoteApplied.userPuzzles + appliedBatch.userPuzzles,
                      newUserPuzzles: pendingRemoteApplied.newUserPuzzles + appliedBatch.newUserPuzzles,
                      openingPuzzles: pendingRemoteApplied.openingPuzzles + appliedBatch.openingPuzzles,
                      newOpeningPuzzles:
                        pendingRemoteApplied.newOpeningPuzzles + appliedBatch.newOpeningPuzzles,
                      openingNodeEvals: pendingRemoteApplied.openingNodeEvals + appliedBatch.openingNodeEvals,
                      ugAttempts: pendingRemoteApplied.ugAttempts + appliedBatch.ugAttempts,
                      ugReviewQueue: pendingRemoteApplied.ugReviewQueue + appliedBatch.ugReviewQueue,
                      maiaRatedGames: pendingRemoteApplied.maiaRatedGames + appliedBatch.maiaRatedGames,
                      tombstonesApplied: pendingRemoteApplied.tombstonesApplied + appliedBatch.tombstonesApplied
                    };
                  } else {
                    pendingRemoteApplied = { ...appliedBatch };
                  }
                  const nowMs = currentTimeMs();
                  if (
                    lastRemoteNotifyAtMs === 0 ||
                    nowMs - lastRemoteNotifyAtMs >= REMOTE_NOTIFY_THROTTLE_MS
                  ) {
                    flushPendingRemoteApplied();
                  }
                }
              }
            );
            gamesApplied = gamesResult.applied;
            gamesPushedRecords = gamesResult.pushedRecordCount;
          } finally {
            flushPendingRemoteApplied();
          }
        }
        const completedAtMs = currentTimeMs();
        lastICloudSyncCompletedAtMsRef.current = completedAtMs;
        if (!notifiedGamesApplied && gamesApplied && hasGamesV1RemoteChanges(gamesApplied)) {
          onGamesV1RemoteAppliedRef.current?.(gamesApplied);
        }
        refreshState();
        const syncedSettings = service.getSettings();
        setICloudSyncEnabled(syncedSettings.sync.iCloudEnabled);
        setReviewReminderPreference(service.getReviewReminderPreference());
        setMoveFeedbackPreferences(syncedSettings.moveFeedback);
        setPremoveModePreference(syncedSettings.premoveMode ?? DEFAULT_PREMOVE_MODE);
        setAppearancePreference(syncedSettings.appearance);
        setAppearance(syncedSettings.appearance);
        setLightBoardThemePreference(syncedSettings.lightBoardTheme);
        setLightBoardTheme(syncedSettings.lightBoardTheme);
        setDarkBoardThemePreference(syncedSettings.darkBoardTheme);
        setDarkBoardTheme(syncedSettings.darkBoardTheme);
        setPieceSetPreference(syncedSettings.pieceSet);
        setPieceSet(syncedSettings.pieceSet);
        setSettingsRevision((current) => current + 1);
        const remainingPendingCount = readPendingUploadCount();
        setICloudLastSyncedAtMs(completedAtMs);
        setICloudPendingUploadCount(remainingPendingCount);
        const arrivalSummary = buildICloudSyncArrivalSummary({
          progressResult: result,
          gamesApplied,
          gamesPushedRecords
        });
        const message = formatCombinedSettingsSyncStatus({
          progressResult: result,
          gamesApplied,
          gamesPushedRecords,
          pendingUploadCount: remainingPendingCount,
          locale: getActiveLocale()
        });
        setICloudSyncStatus(message);
        clearSyncActivityTimers();
        if (hasMeaningfulRemoteArrival(arrivalSummary)) {
          setICloudSyncActivity({
            status: "arrived",
            summary: arrivalSummary,
            completedAtMs
          });
          syncArrivalDismissTimerRef.current = setTimeout(() => {
            syncArrivalDismissTimerRef.current = null;
            setICloudSyncActivity((current) =>
              current.status === "arrived" && current.completedAtMs === completedAtMs
                ? IDLE_ICLOUD_SYNC_ACTIVITY
                : current
            );
          }, SYNC_ARRIVAL_DISPLAY_MS);
        } else if (
          arrivalSummary.pushedRecords > 0 &&
          (syncBannerWasVisibleRef.current || reason === "manual" || reason === "games-refresh")
        ) {
          setICloudSyncActivity({
            status: "arrived",
            summary: arrivalSummary,
            completedAtMs
          });
          syncArrivalDismissTimerRef.current = setTimeout(() => {
            syncArrivalDismissTimerRef.current = null;
            setICloudSyncActivity((current) =>
              current.status === "arrived" && current.completedAtMs === completedAtMs
                ? IDLE_ICLOUD_SYNC_ACTIVITY
                : current
            );
          }, SYNC_UPLOAD_COMPLETE_DISPLAY_MS);
        } else {
          setICloudSyncActivity(IDLE_ICLOUD_SYNC_ACTIVITY);
        }
        return message;
      } catch (caught) {
        clearSyncActivityTimers();
        if (caught instanceof ProgressV2SyncCancelledError) {
          setICloudSyncActivity(IDLE_ICLOUD_SYNC_ACTIVITY);
          const enabled = service.getSettings().sync.iCloudEnabled;
          const status = translate(
            getActiveLocale(),
            enabled ? "settings.sync.statusReady" : "settings.sync.statusOff"
          );
          setICloudSyncStatus(status);
          return translate(
            getActiveLocale(),
            enabled ? "settings.sync.statusSuperseded" : "settings.sync.statusIsOff"
          );
        }
        syncFailed = true;
        const remainingPendingCount = readPendingUploadCount();
        setICloudPendingUploadCount(remainingPendingCount);
        setICloudSyncActivity({
          status: "error",
          pendingUploadCount: remainingPendingCount
        });
        const message = translate(getActiveLocale(), "settings.sync.statusFailed");
        setLastICloudSyncFailure(captureICloudSyncFailure(caught, {
          attempt: iCloudSyncAttemptLabel(reason),
          occurredAt: new Date(currentTimeMs()).toISOString()
        }));
        setICloudSyncStatus(message);
        emitTrace({
          type: "move-ignored",
          reason: `icloud-sync-${reason}-failed:${errorMessage(caught)}`
        });
        return message;
      } finally {
        if (backgroundTaskAcquired && iCloudSyncClient.endSyncBackgroundTask) {
          void iCloudSyncClient.endSyncBackgroundTask().catch(() => {});
        }
      }
    })();

    iCloudSyncInFlightRef.current = work;
    void work.finally(() => {
      if (iCloudSyncInFlightRef.current === work) {
        iCloudSyncInFlightRef.current = null;
        setICloudSyncInProgress(false);
        const followUpReason = pendingFollowUpSyncReasonRef.current;
        pendingFollowUpSyncReasonRef.current = null;
        if (!syncFailed && followUpReason && isCurrent()) {
          const hasPendingOutbox =
            service.gamesV1.getOutboxStats().pendingCount > 0 ||
            service.getProgressV2Diagnostics().pendingOutboxCount > 0;
          if (
            hasPendingOutbox ||
            followUpReason === "app-active" ||
            followUpReason === "manual" ||
            followUpReason === "games-refresh"
          ) {
            void runICloudProgressSync(followUpReason);
          }
        }
      }
    });
    return work;
  }

  function maybeShowReviewReminderPermissionPrompt(): void {
    if (
      !notificationClient ||
      reviewReminderPromptDismissedRef.current ||
      reviewReminderPreference.mode === "off" ||
      notificationPermissionStatus !== "not_determined"
    ) {
      return;
    }
    const showPermissionPrompt = () => setReviewReminderPermissionPromptVisible(true);
    if (!deferBackRelevantTransition("review-reminder-permission", showPermissionPrompt)) {
      showPermissionPrompt();
    }
  }

  function dismissReviewReminderPermissionPrompt(): void {
    reviewReminderPromptDismissedRef.current = true;
    setReviewReminderPermissionPromptVisible(false);
  }

  function refreshReviewReminder(reason: string, force = false, localeOverride = locale): void {
    if (!scheduler) {
      setReviewReminderScheduleStatus("unavailable");
      return;
    }
    try {
      const decision = computeReviewReminderDecision(service, nowIso(), localeOverride);
      const nextKey = reminderScheduleKey(decision);
      if (!force && reminderScheduleKeyRef.current === nextKey) {
        return;
      }
      reminderScheduleKeyRef.current = nextKey;
      setReviewReminderScheduleStatus("pending");
      void scheduler.replaceNextReminder(decision).then((result) => {
        setReviewReminderScheduleStatus(reviewReminderScheduleStatusLabel(decision, result));
      }).catch((caught) => {
        setReviewReminderScheduleStatus("error");
        emitTrace({
          type: "move-ignored",
          reason: `review-reminder-${reason}-failed:${errorMessage(caught)}`
        });
      });
    } catch (caught) {
      setReviewReminderScheduleStatus("error");
      emitTrace({
        type: "move-ignored",
        reason: `review-reminder-${reason}-failed:${errorMessage(caught)}`
      });
    }
  }

  async function scheduleDevReviewReminderNotification(): Promise<ReviewReminderScheduleResult> {
    if (!scheduler) {
      setReviewReminderScheduleStatus("unavailable");
      return { scheduled: false };
    }
    const dueCount = Math.max(1, service.getDueReviewItems(nowIso()).length);
    const decision: ReviewReminderDecision = {
      scheduledAt: new Date(nowMsRef.current + 5000).toISOString(),
      targetLocalDateTime: localReminderTarget(new Date(nowMsRef.current + 5000)),
      dueCount,
      body: translate(locale, "notifications.reviewReminderBody", { count: dueCount }),
      route: "review",
      workloadState: "due_today"
    };
    reminderScheduleKeyRef.current = reminderScheduleKey(decision);
    setReviewReminderScheduleStatus("pending");
    try {
      const result = await scheduler.replaceNextReminder(decision);
      setReviewReminderScheduleStatus(reviewReminderScheduleStatusLabel(decision, result));
      return result;
    } catch (caught) {
      setReviewReminderScheduleStatus("error");
      emitTrace({
        type: "move-ignored",
        reason: `review-reminder-dev-test-failed:${errorMessage(caught)}`
      });
      return { scheduled: false };
    }
  }

  return {
    appearance,
    darkBoardTheme,
    dismissICloudSyncActivity,
    dismissReviewReminderPermissionPrompt,
    effectiveErrorDetails,
    effectiveSupportBundle,
    iCloudLastSyncedAtMs,
    iCloudPendingUploadCount,
    iCloudSyncActivity,
    iCloudSyncEnabled,
    iCloudSyncInProgress,
    iCloudSyncStatus,
    language,
    lightBoardTheme,
    maybeShowReviewReminderPermissionPrompt,
    moveFeedbackPreferences,
    notificationPermissionStatus,
    openReviewReminderSystemSettings,
    pieceSet,
    premoveMode,
    refreshReviewReminder,
    requestQuietICloudSync,
    requestReviewReminderPermission,
    reviewReminderPermissionPromptVisible,
    reviewReminderPreference,
    reviewReminderScheduleStatus,
    runICloudProgressSync,
    saveAppearance,
    saveDarkBoardTheme,
    saveICloudSyncEnabled,
    saveLanguage,
    saveLightBoardTheme,
    saveMoveFeedbackPreferences,
    savePieceSet,
    savePremoveMode,
    saveReviewReminderPreference,
    scheduleDevReviewReminderNotification,
    setICloudSyncEnabled,
    setICloudSyncStatus,
    setNotificationPermissionStatus,
    setReviewReminderPreference,
    setSettingsAdvancedRatingsOpen,
    settingsAdvancedRatingsOpen
  };
}
