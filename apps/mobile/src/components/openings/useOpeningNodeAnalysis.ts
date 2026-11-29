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
  policyModel?: HumanPolicyModel | null;
  /** When true (default), lazily loads on-device Maia-2 if `policyModel` is omitted. */
  useNativePolicyFallback?: boolean;
  suspended?: boolean;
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
const PROGRESS_UI_THROTTLE_MS = 800;
const INTER_NODE_YIELD_MS = 20;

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
  policyModel,
  useNativePolicyFallback = true,
  suspended = false,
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
  const cursorRef = useRef(0);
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
  const onBeforeStartOrResumeRef = useRef(onBeforeStartOrResume);
  onBeforeStartOrResumeRef.current = onBeforeStartOrResume;
  const abortRef = useRef<AbortController | null>(null);
  const onNodeEvaluatedRef = useRef(onNodeEvaluated);
  onNodeEvaluatedRef.current = onNodeEvaluated;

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
    const activeEngine = resolveEngine();
    if (!activeEngine) return;
    if (runningRef.current) {
      pendingRestartRef.current = true;
      return;
    }
    runningRef.current = true;
    pendingRestartRef.current = false;
    runGenerationRef.current += 1;
    const myGeneration = runGenerationRef.current;

    if (!backgroundSessionActiveRef.current) {
      startBackgroundSession(cursorRef.current, queueRef.current.length, myGeneration);
    }

    let dirtySinceRefresh = 0;
    let lastRefreshMs = Date.now();
    let lastProgressUiMs = 0;
    const publishRunningProgress = (force: boolean) => {
      const now = Date.now();
      const finished = cursorRef.current >= queueRef.current.length;
      if (force || finished || now - lastProgressUiMs >= PROGRESS_UI_THROTTLE_MS) {
        lastProgressUiMs = now;
        if (mountedRef.current) {
          setState({
            status: finished ? "done" : "running",
            completed: cursorRef.current,
            total: queueRef.current.length,
            ...(targetColorRef.current ? { targetColor: targetColorRef.current } : {})
          });
        }
      }
      pushBackgroundProgress(cursorRef.current, queueRef.current.length, force || finished);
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

    try {
      const targetBand = clampMaiaRatingBand(ratingRef.current);
      let skippedInBurst = 0;

      while (cursorRef.current < queueRef.current.length) {
        const currentEngine = resolveEngine();
        if (
          !mountedRef.current ||
          pausedRef.current ||
          pausedByInteractiveRef.current ||
          pausedByBackgroundRef.current ||
          pausedByLockRef.current ||
          suspendedRef.current ||
          !currentEngine
        ) {
          flushRefresh(true);
          if (!pausedByLockRef.current) {
            stopBackgroundSession();
          }
          if (mountedRef.current) {
            setState((prev) =>
              prev.status === "running"
                ? { ...prev, status: "paused", completed: cursorRef.current }
                : prev
            );
          }
          return;
        }

        const target = queueRef.current[cursorRef.current];
        if (!target) break;

        const activePolicy = policyUnavailableRef.current ? null : resolvePolicyModel();
        const cached = service.getOpeningNodeEval(target.fenKey);
        const hasFreshStockfish = Boolean(
          cached && cached.depth >= depth && (cached.lines.length > 0 || isTerminalFen(target.fullFen))
        );
        const needsMaiaBackfill = Boolean(
          activePolicy &&
            !target.isUserTurn &&
            !isTerminalFen(target.fullFen) &&
            (!cached?.maiaMoveProbabilities ||
              Object.keys(cached.maiaMoveProbabilities).length === 0 ||
              cached.maiaRatingBand !== targetBand)
        );

        if (hasFreshStockfish && !needsMaiaBackfill) {
          cursorRef.current += 1;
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
          abortRef.current = controller;
          const analyzedLines = await currentEngine.analyze({
            fen: target.fullFen,
            depth,
            multiPv,
            priority: "batch",
            signal: controller.signal
          });
          abortRef.current = null;
          if (
            controller.signal.aborted ||
            !mountedRef.current ||
            pausedRef.current ||
            pausedByInteractiveRef.current ||
            pausedByBackgroundRef.current ||
            pausedByLockRef.current ||
            suspendedRef.current ||
            !resolveEngine()
          ) {
            flushRefresh(true);
            if (!pausedByLockRef.current) {
              stopBackgroundSession();
            }
            if (mountedRef.current) {
              setState((prev) =>
                prev.status === "running"
                  ? { ...prev, status: "paused", completed: cursorRef.current }
                  : prev
              );
            }
            return;
          }
          lines = analyzedLines.map((line) => ({
            move: line.move,
            score: line.score,
            ...(line.pv ? { pv: line.pv } : {})
          }));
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
            const [policy] = await activePolicy.scoreMoves([
              { fen: target.fullFen, moves: candidateMoves, elos: [targetBand] }
            ]);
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

        if (lines.length > 0 || isTerminalFen(target.fullFen)) {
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

        cursorRef.current += 1;
        publishRunningProgress(false);
        if (
          INTER_NODE_YIELD_MS > 0 &&
          Date.now() - nodeStartedAtMs >= 10 &&
          cursorRef.current < queueRef.current.length &&
          !pausedRef.current &&
          !pausedByInteractiveRef.current &&
          !pausedByBackgroundRef.current &&
          !pausedByLockRef.current &&
          !suspendedRef.current
        ) {
          await new Promise<void>((resolve) => setTimeout(resolve, INTER_NODE_YIELD_MS));
        }
      }

      flushRefresh(true);
      if (myGeneration !== runGenerationRef.current) {
        return;
      }
      if (queueRef.current.length > 0 && cursorRef.current >= queueRef.current.length) {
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
    } catch (error) {
      flushRefresh(true);
      if (myGeneration !== runGenerationRef.current) {
        return;
      }
      if (!pausedByLockRef.current) {
        stopBackgroundSession();
      }
      if (!mountedRef.current) {
        return;
      }
      if (
        pausedRef.current ||
        pausedByInteractiveRef.current ||
        pausedByBackgroundRef.current ||
        pausedByLockRef.current ||
        suspendedRef.current ||
        !resolveEngine()
      ) {
        setState((prev) => ({
          ...prev,
          status: "paused",
          completed: cursorRef.current,
          ...(targetColorRef.current ? { targetColor: targetColorRef.current } : {})
        }));
      } else {
        setState((prev) => ({
          ...prev,
          status: "error",
          errorMessage: error instanceof Error ? error.message : String(error)
        }));
      }
    } finally {
      runningRef.current = false;
      abortRef.current = null;
      if (
        pendingRestartRef.current &&
        mountedRef.current &&
        !pausedRef.current &&
        !pausedByInteractiveRef.current &&
        !pausedByBackgroundRef.current &&
        !pausedByLockRef.current &&
        !suspendedRef.current &&
        resolveEngine() &&
        cursorRef.current < queueRef.current.length
      ) {
        pendingRestartRef.current = false;
        void runLoop();
      }
    }
  }, [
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
    abortRef.current?.abort();
    stopBackgroundSession();
    setState((prev) =>
      prev.status === "running"
        ? { ...prev, status: "paused", completed: cursorRef.current }
        : prev
    );
  }, [stopBackgroundSession]);

  const start = useCallback(
    (
      targets: readonly RepertoireEvalTarget[],
      userRating = 1400,
      explicitTargetColor?: OpeningNodeAnalysisTargetColor
    ) => {
      const activeEngine = resolveEngine();
      if (!activeEngine || targets.length === 0) return;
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
        abortRef.current?.abort();
      }
      queueRef.current = pending;
      cursorRef.current = 0;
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
    [depth, resolveEngine, resolvePolicyModel, runLoop, service, stopBackgroundSession]
  );

  const resumeInternal = useCallback(
    (notifyPeer: boolean) => {
      if (queueRef.current.length <= cursorRef.current) return;
      if (!resolveEngine()) return;
      if (notifyPeer) {
        onBeforeStartOrResumeRef.current?.();
      }
      pausedRef.current = false;
      pausedByInteractiveRef.current = false;
      pausedByBackgroundRef.current = false;
      pausedByLockRef.current = false;
      setState((prev) => ({ ...prev, status: "running", completed: cursorRef.current }));
      void runLoop();
    },
    [resolveEngine, runLoop]
  );

  const resume = useCallback(() => {
    resumeInternal(true);
  }, [resumeInternal]);

  const retry = useCallback(() => {
    if (queueRef.current.length <= cursorRef.current) return;
    if (!resolveEngine()) return;
    onBeforeStartOrResumeRef.current?.();
    pausedRef.current = false;
    pausedByInteractiveRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByLockRef.current = false;
    setState({
      status: "running",
      completed: cursorRef.current,
      total: queueRef.current.length
    });
    void runLoop();
  }, [resolveEngine, runLoop]);

  // Interactive Stockfish / missing engine suspend & auto-resume
  const effectiveEngineAvailable = Boolean(getEngine ? getEngine() : engine);
  useEffect(() => {
    if (disabled) {
      return;
    }
    if (suspended || !effectiveEngineAvailable) {
      if (runningRef.current) {
        pausedByInteractiveRef.current = true;
        abortRef.current?.abort();
      }
      return;
    }
    if (
      pausedByInteractiveRef.current &&
      !pausedRef.current &&
      !pausedByBackgroundRef.current &&
      !pausedByLockRef.current &&
      queueRef.current.length > cursorRef.current
    ) {
      resumeInternal(false);
    }
  }, [disabled, effectiveEngineAvailable, resumeInternal, suspended]);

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
        abortRef.current?.abort();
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
          abortRef.current?.abort();
        } else {
          stopBackgroundSession();
        }
      }
    });
  }, [disabled, pause, resolveBackgroundBridge, resumeInternal, stopBackgroundSession]);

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
          abortRef.current?.abort();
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
  }, [disabled, resumeInternal]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pausedRef.current = true;
      pendingRestartRef.current = false;
      abortRef.current?.abort();
      stopBackgroundSession();
      const owned = ownedNativePolicyRef.current;
      ownedNativePolicyRef.current = undefined;
      if (owned) {
        void owned.unload().catch(() => undefined);
      }
    };
  }, [stopBackgroundSession]);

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
