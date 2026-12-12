import type { SprintEndReason, SprintStatus } from "./types.ts";
import { SURVIVAL_MAX_MISTAKES } from "./survival.ts";
import { localCalendarDateKey } from "./local-date.ts";

export const APP_REVIEW_REQUEST_COOLDOWN_MS = 90 * 24 * 60 * 60 * 1000;
export const APP_REVIEW_REQUEST_MIN_SESSIONS_MULTI_DATE = 2;
const MIN_ACTIVITY_SPAN_MS = 12 * 60 * 60 * 1000;
const MIN_SOLVED = 10;

export type ReviewStudy = { kind: "game" | "personal"; count: number };
export function qualifiesReviewStudy(study: ReviewStudy): boolean {
  return Number.isSafeInteger(study.count) && study.count >= 3;
}

export interface AppReviewActivity {
  firstStudyMs?: number;
  currentStudyMs?: number;
}
export const APP_REVIEW_REQUEST_MIN_SURVIVAL_CORRECT = 10;

export interface AppReviewRequestAttempt {
  appVersion: string;
  attemptedAt: string;
}

export interface AppReviewSprintRecord {
  id: string;
  completedAt?: string;
  correctCount?: number;
  endReason?: SprintEndReason;
  focused: boolean;
  mistakeCount?: number;
  rated: boolean;
  status: SprintStatus;
  survival?: boolean;
  targetCorrect?: number;
}

export type AppReviewRequestIneligibleReason =
  | "invalid_app_version"
  | "current_sprint_not_successful"
  | "not_enough_successful_sprints"
  | "invalid_last_attempt"
  | "cooldown_active";

export type AppReviewRequestEligibility =
  | {
      eligible: true;
      successfulSprintCount: number;
      successfulLocalDateCount: number;
    }
  | {
      eligible: false;
      reason: AppReviewRequestIneligibleReason;
      successfulSprintCount: number;
      successfulLocalDateCount: number;
    };

export interface EvaluateAppReviewRequestEligibilityInput {
  appVersion: string;
  currentSessionId: string | null;
  activity?: AppReviewActivity;
  lastAttempt?: AppReviewRequestAttempt;
  nowMs: number;
  sessions: readonly AppReviewSprintRecord[];
  timeZone?: string;
}

export function evaluateAppReviewRequestEligibility(
  input: EvaluateAppReviewRequestEligibilityInput
): AppReviewRequestEligibility {
  const appVersion = input.appVersion.trim();
  if (appVersion.length === 0) {
    return ineligible("invalid_app_version");
  }

  const { nowMs, activity = {} } = input;
  let since = 0;
  if (input.lastAttempt) {
    since = Date.parse(input.lastAttempt.attemptedAt);
    if (!input.lastAttempt.appVersion.trim() || !Number.isFinite(since)) {
      return ineligible("invalid_last_attempt");
    }
    if (nowMs - since < APP_REVIEW_REQUEST_COOLDOWN_MS) {
      return ineligible("cooldown_active");
    }
  }
  const current = input.sessions.find(s => s.id === input.currentSessionId);
  const studying = input.currentSessionId === null;
  const currentMs = studying ? activity.currentStudyMs : Date.parse(current?.completedAt ?? "");
  if (
    !Number.isFinite(nowMs) || currentMs === undefined || !Number.isFinite(currentMs) ||
    currentMs <= since || currentMs > nowMs ||
    (!studying && (!current || !isPositiveCompletedPuzzleSession(current) ||
      current.endReason === "max_mistakes" ||
      (current.survival && (current.mistakeCount ?? 0) >= SURVIVAL_MAX_MISTAKES)))
  ) {
    return ineligible("current_sprint_not_successful");
  }

  const sessions = new Map<string, AppReviewSprintRecord & { completedAt: string }>();
  for (const session of input.sessions) {
    if (!isPositiveCompletedPuzzleSession(session)) continue;
    const at = Date.parse(session.completedAt);
    if (at > since && at <= currentMs) sessions.set(session.id, session);
  }
  const dates = new Set<string>();
  let earliest = currentMs;
  let solved = 0;
  function countActivity(at: number) {
    dates.add(localCalendarDateKey(new Date(at).toISOString(), input.timeZone));
    earliest = Math.min(earliest, at);
  }
  for (const session of sessions.values()) {
    countActivity(Date.parse(session.completedAt));
    solved += session.correctCount ?? 0;
  }
  // Only the first deliberate study session after the last request is retained.
  // The current one may still be on the same date. Never count it twice.
  const first = activity.firstStudyMs;
  const priorStudy = first !== undefined && first > since && first < currentMs;
  if (priorStudy) countActivity(first);
  if (studying) countActivity(currentMs);
  const studies = Number(priorStudy) + Number(studying);
  const counts = { successfulSprintCount: sessions.size, successfulLocalDateCount: dates.size };
  if (dates.size < APP_REVIEW_REQUEST_MIN_SESSIONS_MULTI_DATE ||
      currentMs - earliest < MIN_ACTIVITY_SPAN_MS ||
      (studies < 2 && solved < (studies === 1 ? 5 : MIN_SOLVED))) {
    return ineligible("not_enough_successful_sprints", counts);
  }

  return {
    eligible: true,
    ...counts
  };
}

function isPositiveCompletedPuzzleSession(
  session: AppReviewSprintRecord
): session is AppReviewSprintRecord & { completedAt: string } {
  if (
    session.status !== "won" ||
    typeof session.completedAt !== "string" ||
    !Number.isFinite(Date.parse(session.completedAt))
  ) {
    return false;
  }

  if (!Number.isSafeInteger(session.correctCount) || (session.correctCount ?? 0) < 1) {
    return false;
  }
  if (session.survival) {
    if (session.endReason === "pool_cleared") {
      return true;
    }
    const correct = session.correctCount;
    if (typeof correct !== "number" || !Number.isFinite(correct) || correct <= 0) {
      return false;
    }
    if (correct >= APP_REVIEW_REQUEST_MIN_SURVIVAL_CORRECT) {
      return true;
    }
    return (
      typeof session.targetCorrect === "number" &&
      Number.isFinite(session.targetCorrect) &&
      session.targetCorrect > 0 &&
      // Legacy history records omit endReason. Each mistake also consumes a puzzle.
      (session.mistakeCount ?? 0) < SURVIVAL_MAX_MISTAKES &&
      correct + (session.mistakeCount ?? 0) >= session.targetCorrect
    );
  }

  if (session.focused) {
    const correct = session.correctCount;
    const mistakes = session.mistakeCount ?? 0;
    if (
      typeof correct !== "number" ||
      !Number.isFinite(correct) ||
      correct <= 0 ||
      !Number.isFinite(mistakes) ||
      mistakes < 0
    ) {
      return false;
    }
    return correct * 5 >= (correct + mistakes) * 3;
  }

  return true;
}

function ineligible(
  reason: AppReviewRequestIneligibleReason,
  counts: {
    successfulSprintCount: number;
    successfulLocalDateCount: number;
  } = {
    successfulSprintCount: 0,
    successfulLocalDateCount: 0
  }
): AppReviewRequestEligibility {
  return {
    eligible: false,
    reason,
    ...counts
  };
}
