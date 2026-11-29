import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, NativeModules, type AppStateStatus } from "react-native";
import { Chess } from "chess.js";
import {
  type GameReviewEngine,
  type HumanPolicyModel,
  type ManagedHumanPolicyModel,
  type RepertoireColor,
  type RepertoireEngineLine,
  type RepertoireEvalTarget
} from "../../../../../packages/core/src/index.ts";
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
  initialState?: OpeningNodeAnalysisState;
}

export const DEFAULT_OPENING_NODE_DEPTH = 13;
const DEFAULT_OPENING_NODE_MULTIPV = 3;
const DEFAULT_REFRESH_THROTTLE_MS = 6000;
const REFRESH_BATCH_SIZE = 15;
const PROGRESS_UI_THROTTLE_MS = 500;
const INTER_NODE_YIELD_SINGLE_MS = 16;
const INTER_NODE_YIELD_MULTI_MS = 4;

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
  initialState
}: UseOpeningNodeAnalysisParams): OpeningNodeAnalysisController {
  const [state, setState] = useState<OpeningNodeAnalysisState>(
    initialState ?? { status: "idle", completed: 0, total: 0 }
  );

  const queueRef = useRef<RepertoireEvalTarget[]>([]);
  const completedFensRef = useRef<Set<string>>(new Set());
  const nextClaimIndexRef = useRef(0);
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
  const onBeforeStartOrResumeRef = useRef(onBeforeStartOrResume);
  onBeforeStartOrResumeRef.current = onBeforeStartOrResume;
  const activeAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const onNodeEvaluatedRef = useRef(onNodeEvaluated);
  onNodeEvaluatedRef.current = onNodeEvaluated;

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

    const totalTargets = queueRef.current.length;
    const remainingTargets = Math.max(0, totalTargets - completedFensRef.current.size);
    const activeWorkers = workerEngines.slice(0, Math.max(1, Math.min(workerEngines.length, remainingTargets)));
    const yieldMs = activeWorkers.length > 1 ? INTER_NODE_YIELD_MULTI_MS : INTER_NODE_YIELD_SINGLE_MS;

    if (!backgroundSessionActiveRef.current) {
      startBackgroundSession(completedFensRef.current.size, totalTargets, myGeneration);
    }

    let dirtySinceRefresh = 0;
    let lastRefreshMs = Date.now();
    let lastProgressUiMs = 0;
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
      if (dirtySinceRefresh === 0) return;
      const now = Date.now();
      if (force || dirtySinceRefresh >= REFRESH_BATCH_SIZE || now - lastRefreshMs >= refreshThrottleMs) {
        dirtySinceRefresh = 0;
        lastRefreshMs = now;
        onNodeEvaluatedRef.current?.();
      }
    };

    nextClaimIndexRef.current = 0;
    const claimNextTarget = (): RepertoireEvalTarget | null => {
      while (nextClaimIndexRef.current < queueRef.current.length) {
        const idx = nextClaimIndexRef.current;
        nextClaimIndexRef.current += 1;
        const candidate = queueRef.current[idx];
        if (!candidate || completedFensRef.current.has(candidate.fenKey)) {
          continue;
        }
        return candidate;
      }
      return null;
    };

    let maiaQueue: Promise<void> = Promise.resolve();
    const runSerializedMaia = <T,>(task: () => Promise<T>): Promise<T> => {
      const next = maiaQueue.then(task, task);
      maiaQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    const fatalErrorBox: { value: unknown } = { value: null };
    const targetBand = clampMaiaRatingBand(ratingRef.current);

    const runWorker = async (workerEngine: GameReviewEngine): Promise<void> => {
      let skippedInBurst = 0;

      while (!shouldStop() && fatalErrorBox.value === null) {
        const target = claimNextTarget();
        if (!target) {
          return;
        }

        const activePolicy = policyUnavailableRef.current ? null : resolvePolicyModel();
        const cached = service.getOpeningNodeEval(target.fenKey);
        const terminal = isTerminalFen(target.fullFen);
        const hasFreshStockfish = Boolean(
          cached && cached.depth >= depth && (cached.lines.length > 0 || terminal)
        );
        const needsMaiaBackfill = Boolean(
          activePolicy &&
            !target.isUserTurn &&
            !terminal &&
            (!cached?.maiaMoveProbabilities ||
              Object.keys(cached.maiaMoveProbabilities).length === 0 ||
              cached.maiaRatingBand !== targetBand)
        );

        if (hasFreshStockfish && !needsMaiaBackfill) {
          completedFensRef.current.add(target.fenKey);
          skippedInBurst += 1;
          publishRunningProgress(false);
          if (skippedInBurst >= 10) {
            skippedInBurst = 0;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          continue;
        }
        skippedInBurst = 0;
        const nodeStartedAtMs = Date.now();

        let lines: RepertoireEngineLine[] = hasFreshStockfish && cached ? [...cached.lines] : [];
        if (!hasFreshStockfish) {
          const controller = new AbortController();
          activeAbortControllersRef.current.add(controller);
          try {
            const analyzedLines = await workerEngine.analyze({
              fen: target.fullFen,
              depth,
              multiPv,
              priority: "batch",
              signal: controller.signal
            });
            activeAbortControllersRef.current.delete(controller);
            if (controller.signal.aborted || shouldStop() || fatalErrorBox.value !== null) {
              return;
            }
            lines = analyzedLines.map((line) => ({
              move: line.move,
              score: line.score,
              ...(line.pv ? { pv: line.pv } : {})
            }));
          } catch (error) {
            activeAbortControllersRef.current.delete(controller);
            if (controller.signal.aborted || shouldStop()) {
              return;
            }
            if (fatalErrorBox.value === null) {
              fatalErrorBox.value = error;
              abortAllActiveWorkers();
            }
            return;
          }
        }

        let maiaMoveProbabilities: Record<string, number> | undefined = cached?.maiaMoveProbabilities
          ? { ...cached.maiaMoveProbabilities }
          : undefined;
        let maiaRatingBand: number | undefined = cached?.maiaRatingBand;

        if (activePolicy && !target.isUserTurn && lines.length > 0 && needsMaiaBackfill) {
          try {
            const candidateMoves = Array.from(
              new Set([...lines.map((l) => l.move), ...(target.observedReplyUcis ?? [])])
            );
            const [policy] = await runSerializedMaia(() =>
              activePolicy.scoreMoves([
                { fen: target.fullFen, moves: candidateMoves, elos: [targetBand] }
              ])
            );
            if (shouldStop() || fatalErrorBox.value !== null) {
              return;
            }
            const eloStats = policy?.byElo[targetBand];
            if (eloStats && Object.keys(eloStats.probs).length > 0) {
              maiaRatingBand = targetBand;
              maiaMoveProbabilities = {};
              for (const [uci, prob] of Object.entries(eloStats.probs)) {
                maiaMoveProbabilities[uci] = Math.round(prob * 1000) / 1000;
              }
            }
          } catch {
            policyUnavailableRef.current = true;
            setPolicyAvailable(false);
          }
        }

        if (shouldStop() || fatalErrorBox.value !== null) {
          return;
        }

        if (lines.length > 0 || terminal) {
          service.saveOpeningNodeEval({
            fenKey: target.fenKey,
            depth: hasFreshStockfish && cached ? Math.max(cached.depth, depth) : depth,
            lines,
            ...(maiaRatingBand !== undefined ? { maiaRatingBand } : {}),
            ...(maiaMoveProbabilities ? { maiaMoveProbabilities } : {}),
            updatedAt: new Date().toISOString()
          });
          dirtySinceRefresh += 1;
          flushRefresh(false);
        }

        completedFensRef.current.add(target.fenKey);
        publishRunningProgress(false);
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
    };

    try {
      await Promise.all(activeWorkers.map((workerEngine) => runWorker(workerEngine)));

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
      const mergedByFen = new Map<string, RepertoireEvalTarget>();
      for (const t of targets) {
        const existing = mergedByFen.get(t.fenKey);
        if (!existing) {
          mergedByFen.set(t.fenKey, t);
        } else {
          const mergedReplies =
            existing.observedReplyUcis || t.observedReplyUcis
              ? Array.from(
                  new Set([...(existing.observedReplyUcis ?? []), ...(t.observedReplyUcis ?? [])])
                )
              : undefined;
          mergedByFen.set(t.fenKey, {
            ...existing,
            isUserTurn: existing.isUserTurn && t.isUserTurn,
            priority: Math.max(existing.priority, t.priority),
            ...(mergedReplies && mergedReplies.length > 0 ? { observedReplyUcis: mergedReplies } : {})
          });
        }
      }
      const pending: RepertoireEvalTarget[] = [];
      for (const t of mergedByFen.values()) {
        const cached = service.getOpeningNodeEval(t.fenKey);
        const terminal = isTerminalFen(t.fullFen);
        const needsSf = !cached || cached.depth < depth || (cached.lines.length === 0 && !terminal);
        const needsMaia = Boolean(
          activePolicy &&
            !t.isUserTurn &&
            !terminal &&
            (!cached?.maiaMoveProbabilities ||
              Object.keys(cached.maiaMoveProbabilities).length === 0 ||
              cached.maiaRatingBand !== targetBand)
        );
        if (needsSf || needsMaia) {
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
        abortAllActiveWorkers();
      }
      queueRef.current = pending;
      completedFensRef.current.clear();
      nextClaimIndexRef.current = 0;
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
    [abortAllActiveWorkers, depth, resolveEngine, resolvePolicyModel, runLoop, service, stopBackgroundSession]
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
