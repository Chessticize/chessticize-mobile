import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, NativeModules, type AppStateStatus } from "react-native";
import { Chess } from "chess.js";
import {
  shouldUpgradeOpeningChildMultiPv,
  type GameReviewEngine,
  type HumanPolicyModel,
  type ManagedHumanPolicyModel,
  type RepertoireColor,
  type RepertoireEngineLine,
  type RepertoireEvalTarget,
  type RepertoireNodeEvalInput
} from "../../../../../packages/core/src/index.ts";
import {
  DEFAULT_OPENING_MAIA_BAND_TOLERANCE,
  effectiveStoredOpeningEvalMultiPv,
  evaluateOpeningTargetReadiness,
  hasPendingOpeningParentInBatch,
  type OpeningNodeEvalPatch,
  type OpeningTargetOpponentCheck,
  type StoredOpeningNodeEval
} from "../../../../../packages/storage/src/opening-repertoire-store.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import { getActiveLocale, translate } from "../../i18n/index.ts";
import {
  createNativeBackgroundBatchAnalysisBridge,
  INACTIVE_BACKGROUND_BATCH_RESULT,
  type BackgroundBatchAnalysisBridge
} from "../../platform/backgroundBatchAnalysis.ts";
import { createNativeHumanPolicyModel } from "../../platform/nativeHumanPolicy.ts";

export type OpeningNodeAnalysisTargetColor = RepertoireColor | "both";

export interface OpeningNodeAnalysisState {
  status: "idle" | "running" | "paused" | "done" | "error";
  completed: number;
  total: number;
  targetColor?: OpeningNodeAnalysisTargetColor;
  errorMessage?: string;
}

export interface OpeningNodeAnalysisController {
  state: OpeningNodeAnalysisState;
  hasPolicyModel: boolean;
  start: (
    targets: readonly RepertoireEvalTarget[],
    userRating?: number,
    targetColor?: OpeningNodeAnalysisTargetColor
  ) => void;
  pause: () => void;
  resume: () => void;
  retry: () => void;
}

export interface UseOpeningNodeAnalysisParams {
  service: PracticeService;
  engine?: GameReviewEngine | null;
  /** Optional lazy engine resolver so analysis survives tab switches cleanly. */
  getEngine?: () => GameReviewEngine | null;
  /** Optional multi-worker batch pool acquirer (e.g. shared-NNUE Stockfish workers). */
  acquireBatchEngines?: () => Promise<readonly GameReviewEngine[]>;
  /** Releases batch worker engines acquired via `acquireBatchEngines` on pause/finish/unmount. */
  releaseBatchEngines?: () => void;
  /** Optional live thermal/low-power concurrency limit (1..4). */
  getMaxActiveWorkers?: () => number;
  /** Optional live subscription for thermal/low-power concurrency changes. */
  subscribeMaxActiveWorkers?: (listener: (limit: number) => void) => () => void;
  policyModel?: HumanPolicyModel | null;
  /** When true (default), lazily loads on-device Maia-2 if `policyModel` is omitted. */
  useNativePolicyFallback?: boolean;
  suspended?: boolean;
  /** Optional settle delay (ms) before auto-resuming after `suspended` clears so Back transitions stay 120fps. */
  resumeAfterSuspendDelayMs?: number;
  /** When true, disables internal listeners and native probes (used when an external controller is injected). */
  disabled?: boolean;
  /** Optional platform bridge for Android Foreground Service / iOS BGContinuedProcessingTask & beginBackgroundTask. */
  backgroundBridge?: BackgroundBatchAnalysisBridge | null;
  /** Invoked before starting or resuming opening analysis (e.g. to pause competing batch game analysis). */
  onBeforeStartOrResume?: () => void;
  depth?: number;
  multiPv?: number;
  /** Minimum ms between batched `onNodeEvaluated` UI refreshes (default: 6000). */
  refreshThrottleMs?: number;
  onNodeEvaluated?: () => void;
  /** Invoked at safe checkpoints, pauses, and completion so opening analysis syncs to iCloud promptly. */
  onSyncOpportunity?: (reason: "opening-checkpoint" | "opening-paused" | "opening-completed") => void;
  initialState?: OpeningNodeAnalysisState;
}

export const DEFAULT_OPENING_NODE_DEPTH = 13;
const DEFAULT_OPENING_NODE_MULTIPV = 3;
const DEFAULT_REFRESH_THROTTLE_MS = 6000;
const REFRESH_BATCH_SIZE = 15;
const WRITE_BATCH_SIZE = 8;
const WRITE_BATCH_MAX_AGE_MS = 1500;
const MAIA_BATCH_SIZE = 4;
const PROGRESS_UI_THROTTLE_MS = 500;
const INTER_NODE_YIELD_SINGLE_MS = 16;
const INTER_NODE_YIELD_MULTI_MS = 4;
const OPENING_SYNC_MIN_NODES = 30;
const OPENING_SYNC_FORCE_NODES = 100;
const OPENING_SYNC_INTERVAL_MS = 45_000;

type QueuedOpeningEvalTarget = RepertoireEvalTarget & {
  opponentChecks?: readonly OpeningTargetOpponentCheck[];
};

function mergeOpponentChecks(
  a: readonly OpeningTargetOpponentCheck[],
  b: readonly OpeningTargetOpponentCheck[]
): readonly OpeningTargetOpponentCheck[] | undefined {
  if (a.length === 0 && b.length === 0) {
    return undefined;
  }
  const byColor = new Map<RepertoireColor, { hasUnlinked: boolean; parents: Set<string> }>();
  for (const check of [...a, ...b]) {
    let entry = byColor.get(check.color);
    if (!entry) {
      entry = { hasUnlinked: false, parents: new Set<string>() };
      byColor.set(check.color, entry);
    }
    if (!check.parentFenKeys || check.parentFenKeys.length === 0) {
      entry.hasUnlinked = true;
    } else {
      for (const pk of check.parentFenKeys) {
        entry.parents.add(pk);
      }
    }
  }
  const out: OpeningTargetOpponentCheck[] = [];
  for (const [color, entry] of byColor.entries()) {
    if (entry.hasUnlinked && entry.parents.size === 0) {
      out.push({ color });
    } else if (entry.hasUnlinked) {
      // Preserve both unlinked standalone requirement and known parents.
      out.push({ color });
      out.push({ color, parentFenKeys: [...entry.parents] });
    } else {
      out.push({ color, parentFenKeys: [...entry.parents] });
    }
  }
  return out;
}

function opponentChecksForTarget(target: QueuedOpeningEvalTarget): readonly OpeningTargetOpponentCheck[] {
  if (target.opponentChecks !== undefined) {
    return target.opponentChecks;
  }
  if (!target.isUserTurn) {
    return [
      {
        color: target.color,
        ...(target.parentFenKeys && target.parentFenKeys.length > 0
          ? { parentFenKeys: target.parentFenKeys }
          : {})
      }
    ];
  }
  return [];
}

function effectiveCachedMultiPv(cached: StoredOpeningNodeEval | undefined): number {
  return effectiveStoredOpeningEvalMultiPv(cached);
}

function toEvalInput(record: StoredOpeningNodeEval | undefined): RepertoireNodeEvalInput | undefined {
  if (!record || record.lines.length === 0) {
    return undefined;
  }
  return {
    fenKey: record.fenKey,
    lines: record.lines
  };
}

function mergeParentFenKeys(
  a?: readonly string[],
  b?: readonly string[]
): readonly string[] | undefined {
  if (!a && !b) return undefined;
  const merged = Array.from(new Set([...(a ?? []), ...(b ?? [])]));
  return merged.length > 0 ? merged : undefined;
}

/**
 * Group pending targets into parent-first bundles so a single Stockfish worker evaluates
 * `(user-turn parent, its opponent-turn children)` back-to-back on a warm private TT.
 * Standalone targets (already-cached parent or ad-hoc targets without `parentFenKeys`)
 * become single-item bundles so multi-worker fanout stays saturated.
 */
function buildAffineTargetBundles(
  targets: readonly QueuedOpeningEvalTarget[],
  completedFens: ReadonlySet<string>
): QueuedOpeningEvalTarget[][] {
  const pendingTargets = targets.filter((t) => !completedFens.has(t.fenKey));
  const pendingByFen = new Map<string, QueuedOpeningEvalTarget>();
  for (const t of pendingTargets) {
    pendingByFen.set(t.fenKey, t);
  }

  const childrenByParent = new Map<string, QueuedOpeningEvalTarget[]>();
  const claimedChildFens = new Set<string>();
  for (const t of pendingTargets) {
    if (t.isUserTurn || !t.parentFenKeys || t.parentFenKeys.length === 0) {
      continue;
    }
    const primaryParent = t.parentFenKeys.find((pk) => {
      const p = pendingByFen.get(pk);
      return Boolean(p && p.isUserTurn);
    });
    if (primaryParent) {
      const list = childrenByParent.get(primaryParent) ?? [];
      list.push(t);
      childrenByParent.set(primaryParent, list);
      claimedChildFens.add(t.fenKey);
    }
  }

  const bundles: QueuedOpeningEvalTarget[][] = [];
  for (const t of pendingTargets) {
    if (claimedChildFens.has(t.fenKey)) {
      continue;
    }
    if (t.isUserTurn) {
      const children = childrenByParent.get(t.fenKey);
      if (children && children.length > 0) {
        bundles.push([t, ...children]);
        continue;
      }
    }
    bundles.push([t]);
  }
  return bundles;
}

function clampMaiaRatingBand(rating: number): number {
  return Math.max(800, Math.min(2000, Math.round(rating / 100) * 100));
}

function inferTargetColor(
  targets: readonly RepertoireEvalTarget[],
  explicit?: OpeningNodeAnalysisTargetColor
): OpeningNodeAnalysisTargetColor | undefined {
  if (explicit) return explicit;
  let hasW = false;
  let hasB = false;
  for (const t of targets) {
    if (t.color === "w") hasW = true;
    else if (t.color === "b") hasB = true;
    if (hasW && hasB) return "both";
  }
  if (hasW) return "w";
  if (hasB) return "b";
  return undefined;
}

function isTerminalFen(fullFen: string): boolean {
  try {
    return new Chess(fullFen).isGameOver();
  } catch {
    return false;
  }
}

/**
 * Progressive Phase-2 & Deep Scan background evaluation loop for deduplicated opening FEN
 * targets. Shares the singleton UciEngineArbiter, runs across tabs and out-of-app via the
 * native BackgroundBatchAnalysis bridge (iOS BGContinuedProcessingTask / beginBackgroundTask,
 * Android Foreground Service), wires on-device Maia-2 rating-band scoring, yields cleanly
 * during interactive Stockfish sessions, and coordinates mutual pause with Batch Game Analysis.
 */
export function useOpeningNodeAnalysis({
  service,
  engine = null,
  getEngine,
  acquireBatchEngines,
  releaseBatchEngines,
  getMaxActiveWorkers,
  subscribeMaxActiveWorkers,
  policyModel,
  useNativePolicyFallback = true,
  suspended = false,
  resumeAfterSuspendDelayMs = 0,
  disabled = false,
  backgroundBridge,
  onBeforeStartOrResume,
  depth = DEFAULT_OPENING_NODE_DEPTH,
  multiPv = DEFAULT_OPENING_NODE_MULTIPV,
  refreshThrottleMs = DEFAULT_REFRESH_THROTTLE_MS,
  onNodeEvaluated,
  onSyncOpportunity,
  initialState
}: UseOpeningNodeAnalysisParams): OpeningNodeAnalysisController {
  const [state, setState] = useState<OpeningNodeAnalysisState>(
    initialState ?? { status: "idle", completed: 0, total: 0 }
  );

  const queueRef = useRef<QueuedOpeningEvalTarget[]>([]);
  const completedFensRef = useRef<Set<string>>(new Set());
  const terminalCacheRef = useRef<Map<string, boolean>>(new Map());
  const flushPendingWritesRef = useRef<(() => void) | null>(null);
  const ratingRef = useRef(1400);
  const targetColorRef = useRef<OpeningNodeAnalysisTargetColor | undefined>(
    initialState?.targetColor
  );
  const pausedRef = useRef(false);
  const pausedByInteractiveRef = useRef(false);
  const pausedByBackgroundRef = useRef(false);
  const pausedByLockRef = useRef(false);
  const runningRef = useRef(false);
  const pendingRestartRef = useRef(false);
  const mountedRef = useRef(true);
  const runGenerationRef = useRef(0);

  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const getEngineRef = useRef(getEngine);
  getEngineRef.current = getEngine;
  const acquireBatchEnginesRef = useRef(acquireBatchEngines);
  acquireBatchEnginesRef.current = acquireBatchEngines;
  const releaseBatchEnginesRef = useRef(releaseBatchEngines);
  releaseBatchEnginesRef.current = releaseBatchEngines;
  const getMaxActiveWorkersRef = useRef(getMaxActiveWorkers);
  getMaxActiveWorkersRef.current = getMaxActiveWorkers;
  const subscribeMaxActiveWorkersRef = useRef(subscribeMaxActiveWorkers);
  subscribeMaxActiveWorkersRef.current = subscribeMaxActiveWorkers;
  const onBeforeStartOrResumeRef = useRef(onBeforeStartOrResume);
  onBeforeStartOrResumeRef.current = onBeforeStartOrResume;
  const activeAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const onNodeEvaluatedRef = useRef(onNodeEvaluated);
  onNodeEvaluatedRef.current = onNodeEvaluated;
  const onSyncOpportunityRef = useRef(onSyncOpportunity);
  onSyncOpportunityRef.current = onSyncOpportunity;
  const nodesSavedSinceSyncRef = useRef(0);
  const lastSyncOpportunityAtMsRef = useRef(0);

  const flushSyncOpportunity = useCallback(
    (reason: "opening-checkpoint" | "opening-paused" | "opening-completed"): void => {
      if (nodesSavedSinceSyncRef.current <= 0) {
        return;
      }
      nodesSavedSinceSyncRef.current = 0;
      lastSyncOpportunityAtMsRef.current = Date.now();
      onSyncOpportunityRef.current?.(reason);
    },
    []
  );

  const abortAllActiveWorkers = useCallback((): void => {
    for (const controller of activeAbortControllersRef.current) {
      controller.abort();
    }
    activeAbortControllersRef.current.clear();
  }, []);

  const ownedNativePolicyRef = useRef<ManagedHumanPolicyModel | null | undefined>(undefined);
  const policyUnavailableRef = useRef(false);
  const [policyAvailable, setPolicyAvailable] = useState(true);

  const defaultBackgroundBridgeRef = useRef<BackgroundBatchAnalysisBridge | null | undefined>(
    undefined
  );
  const backgroundBridgePropRef = useRef(backgroundBridge);
  backgroundBridgePropRef.current = backgroundBridge;
  const backgroundSessionActiveRef = useRef(false);
  const lastProgressPushUnitsRef = useRef(-1);
  const lastProgressPushAtMsRef = useRef(0);

  const resolveEngine = useCallback((): GameReviewEngine | null => {
    if (getEngineRef.current) {
      return getEngineRef.current();
    }
    return engineRef.current ?? null;
  }, []);

  const resolveBackgroundBridge = useCallback((): BackgroundBatchAnalysisBridge | null => {
    if (disabled) {
      return null;
    }
    if (backgroundBridgePropRef.current !== undefined) {
      return backgroundBridgePropRef.current;
    }
    if (defaultBackgroundBridgeRef.current === undefined) {
      defaultBackgroundBridgeRef.current = createNativeBackgroundBatchAnalysisBridge();
    }
    return defaultBackgroundBridgeRef.current;
  }, [disabled]);

  const resetBackgroundSessionFlags = useCallback((): void => {
    backgroundSessionActiveRef.current = false;
    lastProgressPushUnitsRef.current = -1;
    lastProgressPushAtMsRef.current = 0;
  }, []);

  const formatOpeningSubtitle = useCallback((completed: number, total: number): string => {
    const locale = getActiveLocale();
    return translate(locale, "openings.progress.analyzing", {
      completed: Math.max(0, completed),
      total: Math.max(1, total)
    });
  }, []);

  const startBackgroundSession = useCallback(
    (completed: number, total: number, generation: number): void => {
      const bridge = resolveBackgroundBridge();
      if (!bridge) {
        resetBackgroundSessionFlags();
        return;
      }
      const locale = getActiveLocale();
      lastProgressPushUnitsRef.current = -1;
      lastProgressPushAtMsRef.current = 0;
      void bridge
        .start({
          title: "Chessticize",
          subtitle: formatOpeningSubtitle(completed, total),
          pausedSubtitle: translate(locale, "games.batch.pausedWhileLocked"),
          totalUnits: Math.max(1, total),
          pauseLabel: translate(locale, "common.pause"),
          cancelLabel: translate(locale, "common.cancel")
        })
        .then((result) => {
          const normalized = result ?? INACTIVE_BACKGROUND_BATCH_RESULT;
          if (
            !mountedRef.current ||
            generation !== runGenerationRef.current ||
            (!runningRef.current && !pausedByLockRef.current)
          ) {
            if (normalized.active) {
              void bridge.stop();
            }
            return;
          }
          backgroundSessionActiveRef.current = normalized.active;
        })
        .catch(() => {
          resetBackgroundSessionFlags();
        });
    },
    [formatOpeningSubtitle, resetBackgroundSessionFlags, resolveBackgroundBridge]
  );

  const pushBackgroundProgress = useCallback(
    (completed: number, total: number, force = false): void => {
      const bridge = resolveBackgroundBridge();
      if (!bridge || !backgroundSessionActiveRef.current) {
        return;
      }
      const safeTotal = Math.max(1, total);
      const safeCompleted = Math.min(safeTotal, Math.max(0, completed));
      const nowMs = Date.now();
      if (
        !force &&
        Math.abs(safeCompleted - lastProgressPushUnitsRef.current) < 2 &&
        nowMs - lastProgressPushAtMsRef.current < 500
      ) {
        return;
      }
      lastProgressPushUnitsRef.current = safeCompleted;
      lastProgressPushAtMsRef.current = nowMs;
      void bridge.updateProgress({
        title: "Chessticize",
        subtitle: formatOpeningSubtitle(safeCompleted, safeTotal),
        completedUnits: safeCompleted,
        totalUnits: safeTotal
      });
    },
    [formatOpeningSubtitle, resolveBackgroundBridge]
  );

  const stopBackgroundSession = useCallback((): void => {
    const bridge = resolveBackgroundBridge();
    const wasActive = backgroundSessionActiveRef.current;
    resetBackgroundSessionFlags();
    if (bridge && wasActive) {
      void bridge.stop();
    }
  }, [resetBackgroundSessionFlags, resolveBackgroundBridge]);

  const finishBackgroundSession = useCallback(
    (total: number): void => {
      const bridge = resolveBackgroundBridge();
      const wasActive = backgroundSessionActiveRef.current;
      resetBackgroundSessionFlags();
      if (!bridge || !wasActive) {
        return;
      }
      const locale = getActiveLocale();
      void bridge.finish({
        title: "Chessticize",
        body: translate(locale, "openings.progress.coverage", {
          covered: total,
          total
        }),
        notifyIfBackgrounded: true
      });
    },
    [resetBackgroundSessionFlags, resolveBackgroundBridge]
  );

  const resolvePolicyModel = useCallback((): HumanPolicyModel | null => {
    if (disabled || policyUnavailableRef.current) {
      return null;
    }
    if (policyModel !== undefined) {
      return policyModel;
    }
    if (!useNativePolicyFallback) {
      return null;
    }
    if (ownedNativePolicyRef.current === undefined) {
      try {
        ownedNativePolicyRef.current = createNativeHumanPolicyModel();
      } catch {
        ownedNativePolicyRef.current = null;
      }
    }
    return ownedNativePolicyRef.current ?? null;
  }, [disabled, policyModel, useNativePolicyFallback]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    policyUnavailableRef.current = false;
    setPolicyAvailable(true);
    if (policyModel !== undefined || !useNativePolicyFallback) {
      return;
    }
    const bridge = NativeModules?.NativeHumanPolicy as
      | { isAvailable?: () => Promise<boolean> }
      | undefined;
    if (!bridge || typeof bridge.isAvailable !== "function") {
      return;
    }
    let cancelled = false;
    void bridge
      .isAvailable()
      .then((available) => {
        if (!cancelled && !available) {
          policyUnavailableRef.current = true;
          setPolicyAvailable(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          policyUnavailableRef.current = true;
          setPolicyAvailable(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [disabled, policyModel, useNativePolicyFallback]);

  const runLoop = useCallback(async () => {
    const fallbackEngine = resolveEngine();
    if (!fallbackEngine && !acquireBatchEnginesRef.current) return;
    if (runningRef.current) {
      pendingRestartRef.current = true;
      return;
    }
    runningRef.current = true;
    pendingRestartRef.current = false;
    runGenerationRef.current += 1;
    const myGeneration = runGenerationRef.current;

    const shouldStop = (): boolean =>
      !mountedRef.current ||
      myGeneration !== runGenerationRef.current ||
      pausedRef.current ||
      pausedByInteractiveRef.current ||
      pausedByBackgroundRef.current ||
      pausedByLockRef.current ||
      suspendedRef.current;

    let acquiredPool = false;
    let workerEngines: readonly GameReviewEngine[] = [];
    try {
      if (acquireBatchEnginesRef.current) {
        const pool = await acquireBatchEnginesRef.current();
        if (pool.length > 0) {
          workerEngines = pool;
          acquiredPool = true;
        }
      }
    } catch {
      workerEngines = [];
    }
    if (workerEngines.length === 0) {
      const single = resolveEngine();
      if (!single) {
        runningRef.current = false;
        return;
      }
      workerEngines = [single];
    }

    if (shouldStop()) {
      runningRef.current = false;
      if (acquiredPool) {
        releaseBatchEnginesRef.current?.();
      }
      if (!pausedByLockRef.current) {
        stopBackgroundSession();
      }
      return;
    }

    const isTerminalCached = (fullFen: string): boolean => {
      const hit = terminalCacheRef.current.get(fullFen);
      if (hit !== undefined) return hit;
      const val = isTerminalFen(fullFen);
      terminalCacheRef.current.set(fullFen, val);
      return val;
    };

    const totalTargets = queueRef.current.length;
    const bundles = buildAffineTargetBundles(queueRef.current, completedFensRef.current);
    const activeWorkers = workerEngines.slice(
      0,
      Math.max(1, Math.min(workerEngines.length, Math.max(1, bundles.length)))
    );
    const yieldMs = activeWorkers.length > 1 ? INTER_NODE_YIELD_MULTI_MS : INTER_NODE_YIELD_SINGLE_MS;

    if (!backgroundSessionActiveRef.current) {
      startBackgroundSession(completedFensRef.current.size, totalTargets, myGeneration);
    }

    // Write-behind patch buffer committed in batched SQLite transactions via field-level merge
    // so Stockfish workers and the independent Maia-2 lane never clobber each other.
    const pendingPatchByFen = new Map<string, OpeningNodeEvalPatch>();
    const latestEvalByFen = new Map<string, StoredOpeningNodeEval>();
    let dirtySinceRefresh = 0;
    let lastWriteMs = Date.now();
    let lastRefreshMs = Date.now();
    let lastProgressUiMs = 0;

    const getLatestEval = (fenKey: string): StoredOpeningNodeEval | undefined =>
      latestEvalByFen.get(fenKey) ?? service.getOpeningNodeEval(fenKey);

    const flushPendingWrites = (force: boolean): void => {
      if (pendingPatchByFen.size === 0) return;
      const now = Date.now();
      if (!force && pendingPatchByFen.size < WRITE_BATCH_SIZE && now - lastWriteMs < WRITE_BATCH_MAX_AGE_MS) {
        return;
      }
      const batch = [...pendingPatchByFen.values()];
      pendingPatchByFen.clear();
      lastWriteMs = now;
      const persisted = service.mergeOpeningNodeEvalPatches(batch);
      for (const patch of batch) {
        const authoritative = service.getOpeningNodeEval(patch.fenKey);
        if (authoritative) {
          latestEvalByFen.set(patch.fenKey, authoritative);
        } else {
          latestEvalByFen.delete(patch.fenKey);
        }
      }
      if (persisted.length > 0) {
        nodesSavedSinceSyncRef.current += persisted.length;
        if (
          !force &&
          (nodesSavedSinceSyncRef.current >= OPENING_SYNC_FORCE_NODES ||
            (nodesSavedSinceSyncRef.current >= OPENING_SYNC_MIN_NODES &&
              (lastSyncOpportunityAtMsRef.current === 0 ||
                now - lastSyncOpportunityAtMsRef.current >= OPENING_SYNC_INTERVAL_MS)))
        ) {
          flushSyncOpportunity("opening-checkpoint");
        }
      }
    };
    flushPendingWritesRef.current = () => flushPendingWrites(true);

    const enqueuePatch = (patch: OpeningNodeEvalPatch): void => {
      const prev = pendingPatchByFen.get(patch.fenKey);
      const incomingMaia = patch.maia
        ? { ...patch.maia, updatedAt: patch.maia.updatedAt ?? patch.updatedAt }
        : undefined;
      const coalescedMaia = incomingMaia ?? prev?.maia;
      const combined: OpeningNodeEvalPatch = prev
        ? {
            fenKey: patch.fenKey,
            ...(patch.stockfish ?? prev.stockfish ? { stockfish: patch.stockfish ?? prev.stockfish } : {}),
            ...(coalescedMaia ? { maia: coalescedMaia } : {}),
            updatedAt: patch.updatedAt
          }
        : {
            ...patch,
            ...(coalescedMaia ? { maia: coalescedMaia } : {})
          };
      pendingPatchByFen.set(patch.fenKey, combined);

      // Keep in-memory latestEvalByFen immediately visible for parent->child guard-band checks
      // using the same non-regression rules as `PracticeService.mergeOpeningNodeEvalPatches`.
      const existing = getLatestEval(patch.fenKey);
      let nextDepth = existing?.depth ?? 0;
      let nextWidth = existing?.requestedMultiPv;
      let nextLines: readonly RepertoireEngineLine[] = existing?.lines ?? [];
      if (patch.stockfish) {
        const existingHasLines = Boolean(existing && existing.lines.length > 0);
        const patchHasLines = patch.stockfish.lines.length > 0;
        if (patchHasLines || !existingHasLines) {
          const prevWidth = effectiveCachedMultiPv(existing);
          const shouldReplaceSf =
            !existing ||
            !existingHasLines ||
            patch.stockfish.depth > existing.depth ||
            (patch.stockfish.depth === existing.depth &&
              patch.stockfish.requestedMultiPv > prevWidth);
          if (shouldReplaceSf) {
            nextDepth =
              patchHasLines && !existingHasLines
                ? patch.stockfish.depth
                : Math.max(nextDepth, patch.stockfish.depth);
            nextWidth = patch.stockfish.requestedMultiPv;
            nextLines = patch.stockfish.lines;
          }
        }
      }
      const existingHasMaia = Boolean(
        existing?.maiaMoveProbabilities && Object.keys(existing.maiaMoveProbabilities).length > 0
      );
      const nextMaiaBand = incomingMaia?.ratingBand ?? existing?.maiaRatingBand;
      const nextMaiaProbs = incomingMaia?.moveProbabilities ?? existing?.maiaMoveProbabilities;
      const nextMaiaFullLegal = incomingMaia?.fullLegal ?? existing?.maiaFullLegal;
      const nextMaiaUpdatedAt = incomingMaia
        ? incomingMaia.updatedAt
        : (existing?.maiaUpdatedAt ?? (existingHasMaia ? existing!.updatedAt : undefined));
      latestEvalByFen.set(patch.fenKey, {
        fenKey: patch.fenKey,
        depth: nextDepth,
        ...(nextWidth !== undefined ? { requestedMultiPv: nextWidth } : {}),
        lines: nextLines,
        ...(nextMaiaBand !== undefined ? { maiaRatingBand: nextMaiaBand } : {}),
        ...(nextMaiaProbs !== undefined ? { maiaMoveProbabilities: nextMaiaProbs } : {}),
        ...(nextMaiaFullLegal ? { maiaFullLegal: true } : {}),
        ...(nextMaiaUpdatedAt !== undefined ? { maiaUpdatedAt: nextMaiaUpdatedAt } : {}),
        updatedAt: patch.updatedAt
      });

      dirtySinceRefresh += 1;
      flushPendingWrites(false);
    };

    const publishRunningProgress = (force: boolean) => {
      const now = Date.now();
      const completed = completedFensRef.current.size;
      const total = queueRef.current.length;
      const finished = completed >= total;
      if (force || finished || now - lastProgressUiMs >= PROGRESS_UI_THROTTLE_MS) {
        lastProgressUiMs = now;
        if (mountedRef.current && myGeneration === runGenerationRef.current) {
          setState({
            status: finished ? "done" : "running",
            completed,
            total,
            ...(targetColorRef.current ? { targetColor: targetColorRef.current } : {})
          });
        }
      }
      pushBackgroundProgress(completed, total, force || finished);
    };
    const flushRefresh = (force: boolean) => {
      if (dirtySinceRefresh === 0 && pendingPatchByFen.size === 0) return;
      const now = Date.now();
      if (force || dirtySinceRefresh >= REFRESH_BATCH_SIZE || now - lastRefreshMs >= refreshThrottleMs) {
        flushPendingWrites(true);
        if (dirtySinceRefresh > 0) {
          dirtySinceRefresh = 0;
          lastRefreshMs = now;
          onNodeEvaluatedRef.current?.();
        }
      }
    };

    const fatalErrorBox: { value: unknown } = { value: null };
    const targetBand = clampMaiaRatingBand(ratingRef.current);
    const activePolicyAtStart = policyUnavailableRef.current ? null : resolvePolicyModel();

    // Track per-lane completion so a target counts as complete only once BOTH its required
    // Stockfish search and its required Maia-2 inference (if policy is available) finish.
    const sfDoneFens = new Set<string>();
    const maiaDoneFens = new Set<string>();
    const maiaTargets: QueuedOpeningEvalTarget[] = [];

    for (const target of queueRef.current) {
      if (completedFensRef.current.has(target.fenKey)) {
        sfDoneFens.add(target.fenKey);
        maiaDoneFens.add(target.fenKey);
        continue;
      }
      const terminal = isTerminalCached(target.fullFen);
      const readiness = evaluateOpeningTargetReadiness({
        target,
        getEval: getLatestEval,
        minDepth: depth,
        multiPv,
        ...(activePolicyAtStart ? { targetMaiaBand: targetBand } : {}),
        maiaBandTolerance: DEFAULT_OPENING_MAIA_BAND_TOLERANCE,
        isTerminal: terminal
      });
      if (readiness.needsMaia) {
        maiaTargets.push(target);
      } else {
        maiaDoneFens.add(target.fenKey);
      }
    }

    const maybeMarkTargetComplete = (fenKey: string): void => {
      if (completedFensRef.current.has(fenKey)) return;
      if (sfDoneFens.has(fenKey) && maiaDoneFens.has(fenKey)) {
        completedFensRef.current.add(fenKey);
        publishRunningProgress(false);
      }
    };

    const runStockfishSearch = async (
      workerEngine: GameReviewEngine,
      fen: string,
      requestedWidth: number,
      searchDepth = depth
    ): Promise<{ lines: RepertoireEngineLine[]; achievedDepth: number } | null> => {
      const controller = new AbortController();
      activeAbortControllersRef.current.add(controller);
      try {
        const analyzedLines = await workerEngine.analyze({
          fen,
          depth: searchDepth,
          multiPv: requestedWidth,
          priority: "batch",
          signal: controller.signal
        });
        activeAbortControllersRef.current.delete(controller);
        if (controller.signal.aborted || shouldStop() || fatalErrorBox.value !== null) {
          return null;
        }
        const lineDepths = analyzedLines
          .map((line) => line.depth)
          .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d > 0);
        const achievedDepth = lineDepths.length > 0 ? Math.min(...lineDepths) : searchDepth;
        return {
          lines: analyzedLines.map((line) => ({
            move: line.move,
            score: line.score,
            ...(line.pv ? { pv: line.pv } : {})
          })),
          achievedDepth
        };
      } catch (error) {
        activeAbortControllersRef.current.delete(controller);
        if (controller.signal.aborted || shouldStop()) {
          return null;
        }
        if (fatalErrorBox.value === null) {
          fatalErrorBox.value = error;
          abortAllActiveWorkers();
        }
        return null;
      }
    };

    const collectAvailableParentEvals = (
      parentFenKeys: readonly string[] | undefined
    ): { evals: RepertoireNodeEvalInput[]; missingAny: boolean } => {
      const evals: RepertoireNodeEvalInput[] = [];
      let missingAny = false;
      for (const pk of parentFenKeys ?? []) {
        const pEval = toEvalInput(getLatestEval(pk));
        if (pEval) {
          evals.push(pEval);
        } else {
          missingAny = true;
        }
      }
      return { evals, missingAny };
    };

    let nextBundleIndex = 0;
    const claimNextBundle = (): QueuedOpeningEvalTarget[] | null => {
      if (nextBundleIndex >= bundles.length) {
        return null;
      }
      const bundle = bundles[nextBundleIndex]!;
      nextBundleIndex += 1;
      return bundle;
    };

    const deferredTranspositionTargets: QueuedOpeningEvalTarget[] = [];
    const budgetWaiters = new Set<() => void>();
    const wakeBudgetWaiters = (): void => {
      for (const wake of [...budgetWaiters]) {
        wake();
      }
    };
    const unsubscribeBudget = subscribeMaxActiveWorkersRef.current?.(() => {
      wakeBudgetWaiters();
    });
    const waitForWorkerBudget = async (workerSlot: number): Promise<boolean> => {
      if (workerSlot === 0) {
        return true;
      }
      while (true) {
        if (shouldStop() || fatalErrorBox.value !== null || nextBundleIndex >= bundles.length) {
          return false;
        }
        const maxActive = Math.max(1, getMaxActiveWorkersRef.current?.() ?? activeWorkers.length);
        if (workerSlot < maxActive) {
          return true;
        }
        await new Promise<void>((resolve) => {
          const onWake = () => {
            clearTimeout(timer);
            budgetWaiters.delete(onWake);
            resolve();
          };
          const timer = setTimeout(onWake, 250);
          budgetWaiters.add(onWake);
        });
      }
    };

    const runStockfishWorker = async (
      workerEngine: GameReviewEngine,
      workerSlot: number
    ): Promise<void> => {
      let skippedInBurst = 0;

      while (!shouldStop() && fatalErrorBox.value === null) {
        if (!(await waitForWorkerBudget(workerSlot))) {
          return;
        }
        const bundle = claimNextBundle();
        if (!bundle) {
          wakeBudgetWaiters();
          return;
        }

        for (const target of bundle) {
          if (shouldStop() || fatalErrorBox.value !== null) {
            return;
          }
          if (completedFensRef.current.has(target.fenKey) || sfDoneFens.has(target.fenKey)) {
            continue;
          }

          const cached = getLatestEval(target.fenKey);
          const terminal = isTerminalCached(target.fullFen);
          const cachedWidth = effectiveCachedMultiPv(cached);
          const readiness = evaluateOpeningTargetReadiness({
            target,
            getEval: getLatestEval,
            minDepth: depth,
            multiPv,
            isTerminal: terminal
          });
          if (readiness.missingParentEval) {
            deferredTranspositionTargets.push(target);
          }

          if (!readiness.needsStockfish) {
            sfDoneFens.add(target.fenKey);
            maybeMarkTargetComplete(target.fenKey);
            skippedInBurst += 1;
            if (skippedInBurst >= 10) {
              skippedInBurst = 0;
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
            continue;
          }

          skippedInBurst = 0;
          const nodeStartedAtMs = Date.now();
          let lines: RepertoireEngineLine[] = readiness.hasDepthFreshSf && cached ? [...cached.lines] : [];
          let achievedWidth = readiness.hasDepthFreshSf ? cachedWidth : 0;
          let achievedDepth = readiness.hasDepthFreshSf && cached ? cached.depth : 0;

          if (!readiness.hasDepthFreshSf) {
            const initialWidth = readiness.requiredMultiPv;
            const analyzed = await runStockfishSearch(workerEngine, target.fullFen, initialWidth, depth);
            if (!analyzed) {
              return;
            }
            lines = analyzed.lines;
            achievedWidth = initialWidth;
            achievedDepth = analyzed.achievedDepth;
          } else if (readiness.needsOpponentMultiPvUpgrade && achievedWidth < multiPv) {
            const upgradeDepth = Math.max(cached?.depth ?? depth, depth);
            const upgraded = await runStockfishSearch(workerEngine, target.fullFen, multiPv, upgradeDepth);
            if (!upgraded) {
              return;
            }
            lines = upgraded.lines;
            achievedWidth = multiPv;
            achievedDepth = upgraded.achievedDepth;
          } else if (readiness.needsMultiPv2Upgrade && achievedWidth < 2) {
            const upgradeDepth = Math.max(cached?.depth ?? depth, depth);
            const upgraded = await runStockfishSearch(workerEngine, target.fullFen, 2, upgradeDepth);
            if (!upgraded) {
              return;
            }
            lines = upgraded.lines;
            achievedWidth = 2;
            achievedDepth = upgraded.achievedDepth;
          }

          // Selective warm-TT upgrade for opponent-turn roles inside any color's mistake guard band.
          const oppChecks = opponentChecksForTarget(target);
          if (oppChecks.length > 0 && !terminal && multiPv > 1 && achievedWidth < multiPv && lines.length > 0) {
            const childEvalInput: RepertoireNodeEvalInput = {
              fenKey: target.fenKey,
              lines
            };
            let shouldUpgrade = false;
            let missingAnyParent = false;
            for (const check of oppChecks) {
              if (!check.parentFenKeys || check.parentFenKeys.length === 0) {
                shouldUpgrade = true;
                break;
              }
              const { evals: parentEvals, missingAny } = collectAvailableParentEvals(check.parentFenKeys);
              if (missingAny) {
                missingAnyParent = true;
              }
              if (shouldUpgradeOpeningChildMultiPv(parentEvals, childEvalInput, check.color)) {
                shouldUpgrade = true;
                break;
              }
            }
            if (!shouldUpgrade && missingAnyParent) {
              deferredTranspositionTargets.push(target);
            }
            if (shouldUpgrade) {
              const upgradeDepth = Math.max(achievedDepth, depth);
              const upgraded = await runStockfishSearch(workerEngine, target.fullFen, multiPv, upgradeDepth);
              if (!upgraded) {
                return;
              }
              lines = upgraded.lines;
              achievedWidth = multiPv;
              achievedDepth = upgraded.achievedDepth;
            }
          }

          if (shouldStop() || fatalErrorBox.value !== null) {
            return;
          }

          if (lines.length > 0 || terminal) {
            enqueuePatch({
              fenKey: target.fenKey,
              stockfish: {
                depth: achievedDepth > 0 ? achievedDepth : depth,
                requestedMultiPv: Math.max(1, achievedWidth || 1),
                lines
              },
              updatedAt: new Date().toISOString()
            });
            flushRefresh(false);
          }

          sfDoneFens.add(target.fenKey);
          maybeMarkTargetComplete(target.fenKey);
          if (
            yieldMs > 0 &&
            Date.now() - nodeStartedAtMs >= 10 &&
            completedFensRef.current.size < queueRef.current.length &&
            !shouldStop() &&
            fatalErrorBox.value === null
          ) {
            await new Promise<void>((resolve) => setTimeout(resolve, yieldMs));
          }
        }
      }
    };

    const runTranspositionSweep = async (): Promise<void> => {
      if (
        deferredTranspositionTargets.length === 0 ||
        multiPv <= 1 ||
        shouldStop() ||
        fatalErrorBox.value !== null
      ) {
        return;
      }
      const upgradeQueue: QueuedOpeningEvalTarget[] = [];
      const seenUpgrade = new Set<string>();
      for (const target of deferredTranspositionTargets) {
        if (seenUpgrade.has(target.fenKey)) continue;
        seenUpgrade.add(target.fenKey);
        const current = getLatestEval(target.fenKey);
        if (!current || effectiveCachedMultiPv(current) >= multiPv) continue;
        const readiness = evaluateOpeningTargetReadiness({
          target,
          getEval: getLatestEval,
          minDepth: depth,
          multiPv,
          isTerminal: isTerminalCached(target.fullFen)
        });
        if (readiness.needsOpponentMultiPvUpgrade) {
          upgradeQueue.push(target);
        }
      }
      if (upgradeQueue.length === 0) {
        return;
      }
      let nextUpgradeIdx = 0;
      const sweepWorker = async (workerEngine: GameReviewEngine): Promise<void> => {
        while (!shouldStop() && fatalErrorBox.value === null) {
          if (nextUpgradeIdx >= upgradeQueue.length) return;
          const target = upgradeQueue[nextUpgradeIdx]!;
          nextUpgradeIdx += 1;
          const current = getLatestEval(target.fenKey);
          const upgradeDepth = Math.max(current?.depth ?? depth, depth);
          const upgraded = await runStockfishSearch(workerEngine, target.fullFen, multiPv, upgradeDepth);
          if (!upgraded) return;
          enqueuePatch({
            fenKey: target.fenKey,
            stockfish: {
              depth: upgraded.achievedDepth,
              requestedMultiPv: multiPv,
              lines: upgraded.lines
            },
            updatedAt: new Date().toISOString()
          });
          flushRefresh(false);
        }
      };
      const sweepWorkers = activeWorkers.slice(0, Math.min(activeWorkers.length, upgradeQueue.length));
      await Promise.all(sweepWorkers.map((w) => sweepWorker(w)));
    };

    // Independent batched Maia-2 lane: runs concurrently with Stockfish workers, fills iOS
    // CoreML batch=2 pairs / Android ORT batches cleanly, and stores the full legal-move
    // distribution so Maia never waits on Stockfish and never needs rerunning after upgrades.
    const runMaiaLane = async (): Promise<void> => {
      if (!activePolicyAtStart || maiaTargets.length === 0) {
        return;
      }
      for (let i = 0; i < maiaTargets.length; i += MAIA_BATCH_SIZE) {
        if (shouldStop() || fatalErrorBox.value !== null || policyUnavailableRef.current) {
          return;
        }
        const batch = maiaTargets.slice(i, i + MAIA_BATCH_SIZE);
        try {
          const policyResults = await activePolicyAtStart.scoreMoves(
            batch.map((target) => ({
              fen: target.fullFen,
              moves: target.observedReplyUcis ?? [],
              elos: [targetBand],
              includeAllLegalMoves: true
            }))
          );
          if (shouldStop() || fatalErrorBox.value !== null) {
            return;
          }
          const nowIso = new Date().toISOString();
          for (let j = 0; j < batch.length; j += 1) {
            const target = batch[j]!;
            const eloStats = policyResults[j]?.byElo[targetBand];
            if (eloStats && Object.keys(eloStats.probs).length > 0) {
              const roundedProbs: Record<string, number> = {};
              for (const [uci, prob] of Object.entries(eloStats.probs)) {
                const rounded = Math.round(prob * 1000) / 1000;
                if (rounded > 0) {
                  roundedProbs[uci] = rounded;
                }
              }
              if (Object.keys(roundedProbs).length > 0) {
                enqueuePatch({
                  fenKey: target.fenKey,
                  maia: {
                    ratingBand: targetBand,
                    moveProbabilities: roundedProbs,
                    fullLegal: true
                  },
                  updatedAt: nowIso
                });
              }
            }
            maiaDoneFens.add(target.fenKey);
            maybeMarkTargetComplete(target.fenKey);
          }
          flushRefresh(false);
        } catch {
          policyUnavailableRef.current = true;
          setPolicyAvailable(false);
          // Waive Maia on remaining targets so Stockfish-completed targets still finish cleanly.
          for (let k = i; k < maiaTargets.length; k += 1) {
            const waived = maiaTargets[k]!;
            maiaDoneFens.add(waived.fenKey);
            maybeMarkTargetComplete(waived.fenKey);
          }
          return;
        }
      }
    };

    try {
      await Promise.all([
        Promise.all(
          activeWorkers.map((workerEngine, slot) => runStockfishWorker(workerEngine, slot))
        ).then(() => runTranspositionSweep()),
        runMaiaLane()
      ]);

      flushPendingWrites(true);
      flushRefresh(true);
      if (myGeneration !== runGenerationRef.current) {
        return;
      }

      if (fatalErrorBox.value !== null) {
        if (!pausedByLockRef.current) {
          stopBackgroundSession();
        }
        if (mountedRef.current) {
          const err = fatalErrorBox.value;
          setState((prev) => ({
            ...prev,
            status: "error",
            errorMessage: err instanceof Error ? err.message : String(err)
          }));
        }
        return;
      }

      if (
        !mountedRef.current ||
        pausedRef.current ||
        pausedByInteractiveRef.current ||
        pausedByBackgroundRef.current ||
        pausedByLockRef.current ||
        suspendedRef.current
      ) {
        flushSyncOpportunity("opening-paused");
        if (!pausedByLockRef.current) {
          stopBackgroundSession();
        }
        if (mountedRef.current) {
          setState((prev) =>
            prev.status === "running"
              ? { ...prev, status: "paused", completed: completedFensRef.current.size }
              : prev
          );
        }
        return;
      }

      if (queueRef.current.length > 0 && completedFensRef.current.size >= queueRef.current.length) {
        flushSyncOpportunity("opening-completed");
        finishBackgroundSession(queueRef.current.length);
        if (mountedRef.current) {
          setState({
            status: "done",
            completed: queueRef.current.length,
            total: queueRef.current.length,
            ...(targetColorRef.current ? { targetColor: targetColorRef.current } : {})
          });
        }
      } else {
        stopBackgroundSession();
      }
    } finally {
      unsubscribeBudget?.();
      wakeBudgetWaiters();
      flushPendingWrites(true);
      flushPendingWritesRef.current = null;
      runningRef.current = false;
      activeAbortControllersRef.current.clear();
      if (acquiredPool && !pendingRestartRef.current) {
        releaseBatchEnginesRef.current?.();
      }
      if (
        pendingRestartRef.current &&
        mountedRef.current &&
        !pausedRef.current &&
        !pausedByInteractiveRef.current &&
        !pausedByBackgroundRef.current &&
        !pausedByLockRef.current &&
        !suspendedRef.current &&
        (resolveEngine() || acquireBatchEnginesRef.current) &&
        completedFensRef.current.size < queueRef.current.length
      ) {
        pendingRestartRef.current = false;
        void runLoop();
      }
    }
  }, [
    abortAllActiveWorkers,
    depth,
    finishBackgroundSession,
    flushSyncOpportunity,
    multiPv,
    pushBackgroundProgress,
    refreshThrottleMs,
    resolveEngine,
    resolvePolicyModel,
    service,
    startBackgroundSession,
    stopBackgroundSession
  ]);

  const pause = useCallback(() => {
    pausedRef.current = true;
    pausedByInteractiveRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByLockRef.current = false;
    pendingRestartRef.current = false;
    flushPendingWritesRef.current?.();
    abortAllActiveWorkers();
    stopBackgroundSession();
    setState((prev) =>
      prev.status === "running"
        ? { ...prev, status: "paused", completed: completedFensRef.current.size }
        : prev
    );
  }, [abortAllActiveWorkers, stopBackgroundSession]);

  const start = useCallback(
    (
      targets: readonly RepertoireEvalTarget[],
      userRating = 1400,
      explicitTargetColor?: OpeningNodeAnalysisTargetColor
    ) => {
      const activeEngine = resolveEngine();
      if ((!activeEngine && !acquireBatchEnginesRef.current) || targets.length === 0) return;
      onBeforeStartOrResumeRef.current?.();
      const activePolicy = resolvePolicyModel();
      const targetBand = clampMaiaRatingBand(userRating);
      const mergedByFen = new Map<string, QueuedOpeningEvalTarget>();
      for (const t of targets) {
        const incomingChecks = opponentChecksForTarget(t);
        const existing = mergedByFen.get(t.fenKey);
        if (!existing) {
          mergedByFen.set(t.fenKey, {
            ...t,
            ...(incomingChecks.length > 0 ? { opponentChecks: incomingChecks } : {})
          });
        } else {
          const mergedReplies =
            existing.observedReplyUcis || t.observedReplyUcis
              ? Array.from(
                  new Set([...(existing.observedReplyUcis ?? []), ...(t.observedReplyUcis ?? [])])
                )
              : undefined;
          const mergedParents = mergeParentFenKeys(existing.parentFenKeys, t.parentFenKeys);
          const mergedChecks = mergeOpponentChecks(
            opponentChecksForTarget(existing),
            incomingChecks
          );
          const mergedNeedsMultiPv2 = Boolean(existing.needsMultiPv2 || t.needsMultiPv2);
          mergedByFen.set(t.fenKey, {
            ...existing,
            isUserTurn: existing.isUserTurn && t.isUserTurn,
            ...(mergedNeedsMultiPv2 ? { needsMultiPv2: true } : {}),
            priority: Math.max(existing.priority, t.priority),
            ...(mergedReplies && mergedReplies.length > 0 ? { observedReplyUcis: mergedReplies } : {}),
            ...(mergedParents ? { parentFenKeys: mergedParents } : {}),
            ...(mergedChecks ? { opponentChecks: mergedChecks } : {})
          });
        }
      }
      // Single map lookup instead of N+1 cold SQL reads + memoized terminal checks.
      const evalsMap = service.getOpeningNodeEvalsMap();
      const getEval = (fenKey: string) => evalsMap.get(fenKey);
      const batchFenKeys = new Set(mergedByFen.keys());
      const pending: QueuedOpeningEvalTarget[] = [];
      for (const t of mergedByFen.values()) {
        let terminal = terminalCacheRef.current.get(t.fullFen);
        if (terminal === undefined) {
          terminal = isTerminalFen(t.fullFen);
          terminalCacheRef.current.set(t.fullFen, terminal);
        }
        const readiness = evaluateOpeningTargetReadiness({
          target: t,
          getEval,
          minDepth: depth,
          multiPv,
          ...(activePolicy ? { targetMaiaBand: targetBand } : {}),
          maiaBandTolerance: DEFAULT_OPENING_MAIA_BAND_TOLERANCE,
          isTerminal: terminal
        });
        const hasPendingParentInBatch = hasPendingOpeningParentInBatch({
          target: t,
          readiness,
          getEval,
          batchFenKeys
        });
        if (readiness.needsStockfish || readiness.needsMaia || hasPendingParentInBatch) {
          pending.push(t);
        }
      }
      const resolvedColor = inferTargetColor(
        pending.length > 0 ? pending : targets,
        explicitTargetColor
      );
      if (pending.length === 0) {
        targetColorRef.current = resolvedColor;
        stopBackgroundSession();
        setState({
          status: "done",
          completed: targets.length,
          total: targets.length,
          ...(resolvedColor ? { targetColor: resolvedColor } : {})
        });
        return;
      }
      if (runningRef.current) {
        runGenerationRef.current += 1;
        pendingRestartRef.current = true;
        flushPendingWritesRef.current?.();
        abortAllActiveWorkers();
      }
      queueRef.current = pending;
      completedFensRef.current.clear();
      ratingRef.current = userRating;
      targetColorRef.current = resolvedColor;
      pausedRef.current = false;
      pausedByInteractiveRef.current = false;
      pausedByBackgroundRef.current = false;
      pausedByLockRef.current = false;
      setState({
        status: "running",
        completed: 0,
        total: pending.length,
        ...(resolvedColor ? { targetColor: resolvedColor } : {})
      });
      void runLoop();
    },
    [abortAllActiveWorkers, depth, multiPv, resolveEngine, resolvePolicyModel, runLoop, service, stopBackgroundSession]
  );

  const resumeInternal = useCallback(
    (notifyPeer: boolean) => {
      if (queueRef.current.length <= completedFensRef.current.size) return;
      if (!resolveEngine() && !acquireBatchEnginesRef.current) return;
      if (notifyPeer) {
        onBeforeStartOrResumeRef.current?.();
      }
      pausedRef.current = false;
      pausedByInteractiveRef.current = false;
      pausedByBackgroundRef.current = false;
      pausedByLockRef.current = false;
      setState((prev) => ({ ...prev, status: "running", completed: completedFensRef.current.size }));
      void runLoop();
    },
    [resolveEngine, runLoop]
  );

  const resume = useCallback(() => {
    resumeInternal(true);
  }, [resumeInternal]);

  const retry = useCallback(() => {
    if (queueRef.current.length <= completedFensRef.current.size) return;
    if (!resolveEngine() && !acquireBatchEnginesRef.current) return;
    onBeforeStartOrResumeRef.current?.();
    pausedRef.current = false;
    pausedByInteractiveRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByLockRef.current = false;
    setState({
      status: "running",
      completed: completedFensRef.current.size,
      total: queueRef.current.length,
      ...(targetColorRef.current ? { targetColor: targetColorRef.current } : {})
    });
    void runLoop();
  }, [resolveEngine, runLoop]);

  // Interactive Stockfish / missing engine suspend & auto-resume
  const effectiveEngineAvailable = Boolean(
    acquireBatchEngines || (getEngine ? getEngine() : engine)
  );
  useEffect(() => {
    if (disabled) {
      return;
    }
    if (suspended || !effectiveEngineAvailable) {
      if (runningRef.current) {
        pausedByInteractiveRef.current = true;
        abortAllActiveWorkers();
      }
      return;
    }
    if (
      pausedByInteractiveRef.current &&
      !pausedRef.current &&
      !pausedByBackgroundRef.current &&
      !pausedByLockRef.current &&
      queueRef.current.length > completedFensRef.current.size
    ) {
      if (resumeAfterSuspendDelayMs > 0) {
        const timer = setTimeout(() => {
          if (
            mountedRef.current &&
            pausedByInteractiveRef.current &&
            !pausedRef.current &&
            !pausedByBackgroundRef.current &&
            !pausedByLockRef.current &&
            !suspendedRef.current &&
            queueRef.current.length > completedFensRef.current.size
          ) {
            resumeInternal(false);
          }
        }, resumeAfterSuspendDelayMs);
        return () => {
          clearTimeout(timer);
        };
      }
      resumeInternal(false);
    }
  }, [
    abortAllActiveWorkers,
    disabled,
    effectiveEngineAvailable,
    resumeAfterSuspendDelayMs,
    resumeInternal,
    suspended
  ]);

  // Native background bridge events (Android notification actions, iOS lock/unlock, OS expiration)
  useEffect(() => {
    if (disabled) {
      return;
    }
    const bridge = resolveBackgroundBridge();
    if (!bridge) {
      return;
    }
    return bridge.subscribe((event) => {
      const ownsWork =
        runningRef.current ||
        backgroundSessionActiveRef.current ||
        pausedByLockRef.current ||
        pausedByBackgroundRef.current;
      if (!ownsWork) {
        return;
      }
      if (event.type === "pause_requested" || event.type === "cancel_requested") {
        pause();
      } else if (event.type === "lock_paused") {
        pausedByLockRef.current = true;
        pausedByBackgroundRef.current = true;
        flushPendingWritesRef.current?.();
        abortAllActiveWorkers();
      } else if (event.type === "unlock_resumed") {
        pausedByLockRef.current = false;
        if (
          pausedByBackgroundRef.current &&
          !pausedRef.current &&
          !runningRef.current &&
          !suspendedRef.current
        ) {
          resumeInternal(false);
        }
      } else if (event.type === "expiration_warning") {
        pausedByLockRef.current = false;
        flushPendingWritesRef.current?.();
        if (runningRef.current) {
          pausedByBackgroundRef.current = true;
          abortAllActiveWorkers();
        } else {
          stopBackgroundSession();
        }
      }
    });
  }, [abortAllActiveWorkers, disabled, pause, resolveBackgroundBridge, resumeInternal, stopBackgroundSession]);

  // Keep running when app enters background if native background session is active;
  // otherwise pause cleanly and auto-resume on foreground return.
  useEffect(() => {
    if (disabled) {
      return;
    }
    const handleAppStateChange = (nextAppState: AppStateStatus): void => {
      if (nextAppState === "background" && runningRef.current) {
        if (!backgroundSessionActiveRef.current) {
          pausedByBackgroundRef.current = true;
          abortAllActiveWorkers();
        }
      } else if (
        nextAppState === "active" &&
        pausedByBackgroundRef.current &&
        !pausedRef.current &&
        !suspendedRef.current
      ) {
        resumeInternal(false);
      }
    };
    const subscription = AppState.addEventListener("change", handleAppStateChange);
    return () => {
      subscription.remove();
    };
  }, [abortAllActiveWorkers, disabled, resumeInternal]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pausedRef.current = true;
      pendingRestartRef.current = false;
      flushPendingWritesRef.current?.();
      abortAllActiveWorkers();
      releaseBatchEnginesRef.current?.();
      stopBackgroundSession();
      const owned = ownedNativePolicyRef.current;
      ownedNativePolicyRef.current = undefined;
      if (owned) {
        void owned.unload().catch(() => undefined);
      }
    };
  }, [abortAllActiveWorkers, stopBackgroundSession]);

  const hasPolicyModel = !disabled && policyAvailable && Boolean(resolvePolicyModel());
  return useMemo(
    () => ({
      state,
      hasPolicyModel,
      start,
      pause,
      resume,
      retry
    }),
    [hasPolicyModel, pause, resume, retry, start, state]
  );
}
