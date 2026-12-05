// Mobile platform adapter; kept outside the backend/domain seam.
import { NativeModules } from "react-native";
import type {
  ICloudAccountStatus,
  ProgressV2SupportCapture
} from "./iCloudProgressSync.ts";

export type ProgressV2SupportDiagnostics = {
  phase: "bridging" | "sealed";
  zoneInitialized: boolean;
  serverChangeTokenFingerprint?: string;
  pendingOutboxCount: number;
  oldestPendingOutboxAt?: string;
  lastPullAt?: string;
  lastPushAt?: string;
  legacyImportPending: boolean;
  lastV1ChangeTagFingerprint?: string;
  lastV1ImportAt?: string;
  lastV1CheckAt?: string;
  lastV1CheckStatus?: "available" | "missing";
};

export type ICloudSyncAttempt =
  | "Analysis Checkpoint"
  | "App Background"
  | "App Foreground"
  | "Enabled in Settings"
  | "Manual"
  | "Startup";

export type ICloudSyncFailureDiagnostic = {
  attempt: ICloudSyncAttempt;
  code: string;
  domain: string;
  message: string;
  nativeCode?: string;
  occurredAt: string;
  phase: string;
  retryAfterSeconds?: number;
};

export type ICloudSyncDiagnosticMetadata = {
  appVersion: string;
  buildNumber?: string;
  iCloudAccountStatus: ICloudAccountStatus | "not_checked";
  iCloudSyncEnabled: boolean;
  latestSyncStatus: string;
  progressV2: ProgressV2SupportDiagnostics;
};

export type AndroidSupportDiagnosticMetadata = {
  appVersion: string;
  buildNumber?: string;
  platform: "android";
  progressProtection: "android_managed_backup";
};

export type SupportDiagnosticMetadata =
  | AndroidSupportDiagnosticMetadata
  | ICloudSyncDiagnosticMetadata;

export type PreparedICloudSyncSupportBundle = {
  bundleUrl: string;
  files: readonly string[];
  kind: "complete" | "partial";
  unavailableReason?: string;
};

export interface ICloudSyncDiagnosticsClient {
  copyText(text: string): Promise<void>;
  discardSupportBundle(bundleUrl: string): Promise<void>;
  prepareSupportBundle(input: {
    cloudCapture?: ProgressV2SupportCapture;
    diagnosticText: string;
    metadata: SupportDiagnosticMetadata;
  }): Promise<PreparedICloudSyncSupportBundle>;
  shareSupportBundle(bundleUrl: string): Promise<void>;
}

export type NativePreparedSupportBundle = {
  bundleUrl?: unknown;
  files?: unknown;
  kind?: unknown;
  unavailableReason?: unknown;
};

type NativeICloudSyncDiagnosticsModule = {
  copyText?: (text: string) => Promise<unknown> | unknown;
  discardSupportBundle?: (bundleUrl: string) => Promise<unknown>;
  prepareSupportBundle?: (
    databasePath: string,
    diagnosticText: string,
    metadata: SupportDiagnosticMetadata,
    cloudCapture?: ProgressV2SupportCapture
  ) => Promise<NativePreparedSupportBundle>;
  shareSupportBundle?: (bundleUrl: string) => Promise<unknown>;
};

export function createNativeICloudSyncDiagnosticsClient(
  databasePath: string | undefined
): ICloudSyncDiagnosticsClient | null {
  const nativeModule = NativeModules?.ICloudSyncDiagnostics as
    | NativeICloudSyncDiagnosticsModule
    | undefined;
  if (
    !databasePath ||
    !nativeModule ||
    typeof nativeModule.copyText !== "function" ||
    typeof nativeModule.discardSupportBundle !== "function" ||
    typeof nativeModule.prepareSupportBundle !== "function" ||
    typeof nativeModule.shareSupportBundle !== "function"
  ) {
    return null;
  }

  return {
    copyText: async (text) => {
      await nativeModule.copyText?.(text);
    },
    discardSupportBundle: async (bundleUrl) => {
      await nativeModule.discardSupportBundle?.(bundleUrl);
    },
    prepareSupportBundle: async ({ cloudCapture, diagnosticText, metadata }) => {
      const result = await nativeModule.prepareSupportBundle?.(
        databasePath,
        diagnosticText,
        metadata,
        cloudCapture
      );
      return normalizePreparedSupportBundle(result);
    },
    shareSupportBundle: async (bundleUrl) => {
      await nativeModule.shareSupportBundle?.(bundleUrl);
    }
  };
}

export function captureICloudSyncFailure(
  error: unknown,
  input: {
    attempt: ICloudSyncAttempt;
    occurredAt: string;
  }
): ICloudSyncFailureDiagnostic {
  const record = objectRecord(error);
  const userInfo = objectRecord(record?.userInfo);
  const code = safeIdentifier(record?.code, "icloud_sync_failed");
  const nativeCode = numericIdentifier(
    userInfo?.cloudKitCode ?? userInfo?.nativeErrorCode ?? userInfo?.CKErrorCode
  );
  const retryAfterSeconds = finiteNumber(
    userInfo?.CKErrorRetryAfterKey ?? userInfo?.retryAfter
  );

  return {
    attempt: input.attempt,
    code,
    domain: safeIdentifier(
      record?.domain ?? userInfo?.nativeErrorDomain,
      domainForCode(code)
    ),
    message: safeMessageForCode(code),
    ...(nativeCode ? { nativeCode } : {}),
    occurredAt: input.occurredAt,
    phase: phaseForCode(code),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {})
  };
}

export function formatICloudSyncFailureDiagnostic(
  diagnostic: ICloudSyncFailureDiagnostic,
  metadata: Pick<ICloudSyncDiagnosticMetadata, "appVersion" | "buildNumber">
): string {
  return [
    "Chessticize iCloud Sync Diagnostic",
    `App: ${appVersionLabel(metadata)}`,
    `Failed at: ${diagnostic.occurredAt}`,
    `Sync attempt: ${diagnostic.attempt}`,
    `Phase: ${diagnostic.phase}`,
    `Code: ${diagnostic.code}`,
    ...(diagnostic.nativeCode ? [`Native code: ${diagnostic.nativeCode}`] : []),
    `Domain: ${diagnostic.domain}`,
    `Message: ${diagnostic.message}`,
    ...(diagnostic.retryAfterSeconds !== undefined
      ? [`Retry after: ${diagnostic.retryAfterSeconds} seconds`]
      : [])
  ].join("\n");
}

export function formatICloudSyncOverviewDiagnostic(
  metadata: ICloudSyncDiagnosticMetadata,
  createdAt: string,
  lastFailure?: ICloudSyncFailureDiagnostic
): string {
  return [
    "Chessticize Support Diagnostic",
    `App: ${appVersionLabel(metadata)}`,
    `Created at: ${createdAt}`,
    "Platform: iOS",
    `iCloud sync setting: ${metadata.iCloudSyncEnabled ? "On" : "Off"}`,
    `iCloud account status: ${metadata.iCloudAccountStatus}`,
    `Latest sync status: ${metadata.latestSyncStatus}`,
    `V2 migration phase: ${metadata.progressV2.phase}`,
    `V2 zone initialized locally: ${metadata.progressV2.zoneInitialized ? "yes" : "no"}`,
    `V2 pending outbox records: ${metadata.progressV2.pendingOutboxCount}`,
    `V2 change token fingerprint: ${metadata.progressV2.serverChangeTokenFingerprint ?? "none"}`,
    `V1 import pending V2 durability: ${metadata.progressV2.legacyImportPending ? "yes" : "no"}`,
    `Last imported V1 tag fingerprint: ${metadata.progressV2.lastV1ChangeTagFingerprint ?? "none"}`,
    `Last V1 import: ${metadata.progressV2.lastV1ImportAt ?? "none"}`,
    `Last V1 metadata check: ${metadata.progressV2.lastV1CheckAt ?? "none"}`,
    `Last V1 metadata result: ${metadata.progressV2.lastV1CheckStatus ?? "none"}`,
    ...(lastFailure
      ? [
          "",
          "Last sync failure captured in this app session:",
          formatICloudSyncFailureDiagnostic(lastFailure, metadata)
        ]
      : ["Last sync failure captured in this app session: none"])
  ].join("\n");
}

export function formatAndroidSupportOverviewDiagnostic(
  metadata: Pick<AndroidSupportDiagnosticMetadata, "appVersion" | "buildNumber">,
  createdAt: string
): string {
  return [
    "Chessticize Support Diagnostic",
    `App: ${appVersionLabel(metadata)}`,
    `Created at: ${createdAt}`,
    "Platform: Android",
    "Progress protection: Android-managed backup",
    "Support database snapshot: included when the bundle is prepared",
    "Continuous cloud sync: unavailable on Android"
  ].join("\n");
}

export function iCloudSyncAttemptLabel(reason: string): ICloudSyncAttempt {
  switch (reason) {
    case "startup":
      return "Startup";
    case "app-background":
      return "App Background";
    case "app-active":
    case "tab-games":
      return "App Foreground";
    case "settings-enabled":
      return "Enabled in Settings";
    case "batch-checkpoint":
    case "batch-paused":
    case "batch-completed":
    case "opening-checkpoint":
    case "opening-paused":
    case "opening-completed":
    case "game-review-updated":
    case "games-imported":
    case "games-deleted":
    case "account-unlinked":
    case "review-updated":
      return "Analysis Checkpoint";
    default:
      return "Manual";
  }
}

export function normalizePreparedSupportBundle(
  value: NativePreparedSupportBundle | undefined
): PreparedICloudSyncSupportBundle {
  if (
    !value ||
    typeof value.bundleUrl !== "string" ||
    (value.kind !== "complete" && value.kind !== "partial") ||
    !Array.isArray(value.files) ||
    !value.files.every((file) => typeof file === "string")
  ) {
    throw new Error("The native support bundle result is invalid.");
  }
  return {
    bundleUrl: value.bundleUrl,
    files: value.files,
    kind: value.kind,
    ...(typeof value.unavailableReason === "string"
      ? { unavailableReason: value.unavailableReason }
      : {})
  };
}

function phaseForCode(code: string): string {
  if (code.includes("account")) {
    return "Check iCloud Account";
  }
  if (code.includes("zone")) {
    return "Initialize Progress V2";
  }
  if (code.includes("v1")) {
    return "Read V1 Migration Bridge";
  }
  if (code.includes("token") || code.includes("fetch_changes")) {
    return "Pull V2 Changes";
  }
  if (code.includes("v2_modify") || code.includes("v2_record") || code.includes("partial")) {
    return "Push V2 Outbox";
  }
  if (
    code === "icloud_payload_write_failed"
    || code.includes("save")
    || code.includes("conflict")
  ) {
    return "Save to iCloud";
  }
  if (code.includes("fetch") || code.includes("payload")) {
    return "Fetch from iCloud";
  }
  return "Merge Progress";
}

function domainForCode(code: string): string {
  return code.startsWith("icloud_") ? "CloudKit" : "Chessticize";
}

function appVersionLabel(
  metadata: Pick<ICloudSyncDiagnosticMetadata, "appVersion" | "buildNumber">
): string {
  return metadata.buildNumber
    ? `${metadata.appVersion} (${metadata.buildNumber})`
    : metadata.appVersion;
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object"
    ? value as Record<string, unknown>
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function numericIdentifier(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  const text = stringValue(value);
  return text && /^-?\d{1,12}$/.test(text) ? text : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function safeIdentifier(value: unknown, fallback: string): string {
  const text = stringValue(value);
  if (!text || text.length > 80 || !/^[A-Za-z0-9_.-]+$/.test(text)) {
    return fallback;
  }
  return text;
}

function safeMessageForCode(code: string): string {
  switch (code) {
    case "icloud_account_unavailable":
      return "The iCloud account is not available for sync.";
    case "icloud_fetch_failed":
      return "CloudKit could not fetch the progress snapshot.";
    case "icloud_payload_invalid":
      return "The iCloud progress snapshot payload is invalid.";
    case "icloud_payload_write_failed":
      return "Chessticize could not prepare the progress snapshot for iCloud.";
    case "icloud_save_conflict":
      return "The iCloud progress snapshot changed during sync.";
    case "icloud_save_failed":
      return "CloudKit could not save the progress snapshot.";
    case "icloud_v2_zone_create_failed":
    case "icloud_v2_zone_fetch_failed":
      return "CloudKit could not initialize Progress V2.";
    case "icloud_v2_fetch_changes_failed":
      return "CloudKit could not fetch incremental Progress V2 changes.";
    case "icloud_change_token_expired":
      return "The saved Progress V2 change token expired and will be rebuilt.";
    case "icloud_v2_modify_failed":
      return "CloudKit could not save the pending Progress V2 records.";
    case "icloud_v1_metadata_failed":
    case "icloud_v1_fetch_failed":
      return "CloudKit could not read the legacy V1 migration bridge.";
    default:
      return "iCloud sync failed. Use the bounded code and domain below for support.";
  }
}
