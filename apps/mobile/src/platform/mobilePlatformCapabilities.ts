// Mobile platform composition belongs outside the backend/domain seam.
import type { SprintMode, SprintState, UciEngineTransport } from '../../../../packages/core/src/index.ts';
import type { PracticeService } from '../../../../packages/storage/src/practice-service.ts';
import type { ICloudProgressSyncClient } from './iCloudProgressSync.ts';
import type { ICloudSyncDiagnosticsClient } from './iCloudSyncDiagnostics.ts';
import type { MobilePuzzleSource } from './mobilePractice.ts';
import type { SimulatedHistoryScenarioId } from '../../../../packages/storage/src/simulation/scenarios.ts';
import type { DevTacticalHistorySeedResult } from './devTacticalHistorySeed.ts';
import type { DevSimulationProfileControls } from './devSimulationProfile.ts';
import type {
  ReviewReminderNotificationClient,
  ReviewReminderScheduler,
} from './reviewReminderScheduler.ts';
import type { MoveFeedbackClient } from './moveFeedback.ts';
import type { UiHapticsClient } from './uiHaptics.ts';
import type { AppStoreReviewRequestClient } from './appStoreReviewRequest.ts';

export interface MobileStorageCapabilities {
  practiceService: PracticeService;
  configurePuzzleSource?: (source: MobilePuzzleSource, mode?: SprintMode) => void;
}

export interface MobileTestControlCapabilities {
  injectMateIn2FocusedRun: (now?: string) => SprintState;
  /** Dev builds only; absent from Release bundles. */
  seedTacticalHistory?: (
    scenario: SimulatedHistoryScenarioId,
    now: string,
    onProgress?: (completedRuns: number, totalRuns: number) => void,
  ) => Promise<DevTacticalHistorySeedResult>;
  /** Dev builds on a device-persistent service only; absent from Release bundles. */
  simulationProfile?: DevSimulationProfileControls;
}

export interface MobileProgressSyncCapabilities {
  client: ICloudProgressSyncClient | null;
  diagnostics: ICloudSyncDiagnosticsClient | null;
}

export type MobileProgressProtectionCapabilities =
  | { kind: 'icloud_sync' }
  | { kind: 'android_managed_backup' };

export interface MobileStockfishCapabilities {
  createTransport: () => UciEngineTransport | null;
  prewarm: () => Promise<boolean>;
  createWorkerTransport?: (
    workerId: number,
    options?: { threads?: number; hashMb?: number },
  ) => UciEngineTransport | null;
  getRecommendedBatchWorkers?: () => Promise<number>;
  subscribeBatchLimit?: (listener: (recommendedWorkers: number) => void) => () => void;
}

export interface MobileReminderCapabilities {
  platform: 'android' | 'ios';
  scheduler: ReviewReminderScheduler | null;
  notificationClient: ReviewReminderNotificationClient | null;
}

export interface MobileMoveFeedbackCapabilities {
  client: MoveFeedbackClient | null;
}

export interface MobileUiHapticsCapabilities {
  client: UiHapticsClient | null;
}

export interface MobileAppReviewCapabilities {
  client: AppStoreReviewRequestClient | null;
}

export interface MobileApplicationMetadata {
  versionName: string;
  buildNumber?: string;
  feedbackIssuesUrl: string;
  releasePageUrl?: string;
  sourceLicenseUrl: string;
  sourceRepositoryUrl: string;
  stockfishSourceUrl: string;
  supportEmail: string;
  supportEmailUrl: string;
  thirdPartyNoticesUrl: string;
}

const SOURCE_REPOSITORY_URL =
  'https://github.com/Chessticize/chessticize-mobile';
export const MOBILE_ANDROID_RELEASES_URL = `${SOURCE_REPOSITORY_URL}/releases`;
const SUPPORT_EMAIL = 'support@chessticize.com';

export const MOBILE_APPLICATION_METADATA_LINKS: Omit<
  MobileApplicationMetadata,
  'versionName' | 'buildNumber'
> = {
  feedbackIssuesUrl: `${SOURCE_REPOSITORY_URL}/issues/new`,
  sourceLicenseUrl: `${SOURCE_REPOSITORY_URL}/blob/main/LICENSE`,
  sourceRepositoryUrl: SOURCE_REPOSITORY_URL,
  stockfishSourceUrl: `${SOURCE_REPOSITORY_URL}/tree/main/apps/mobile/native/stockfish`,
  supportEmail: SUPPORT_EMAIL,
  supportEmailUrl: `mailto:${SUPPORT_EMAIL}`,
  thirdPartyNoticesUrl: `${SOURCE_REPOSITORY_URL}/blob/main/THIRD_PARTY_NOTICES.md`,
};

export interface MobilePlatformCapabilities {
  storage: MobileStorageCapabilities;
  testControls?: MobileTestControlCapabilities;
  progressProtection: MobileProgressProtectionCapabilities;
  progressSync: MobileProgressSyncCapabilities;
  stockfish: MobileStockfishCapabilities;
  reminders: MobileReminderCapabilities;
  moveFeedback: MobileMoveFeedbackCapabilities;
  uiHaptics: MobileUiHapticsCapabilities;
  appReview: MobileAppReviewCapabilities;
  applicationMetadata: MobileApplicationMetadata;
}
