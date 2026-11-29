import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NativeModules } from "react-native";
import {
  type GameReviewEngine,
  type HumanPolicyModel,
  type ManagedHumanPolicyModel,
  type RepertoireEngineLine,
  type RepertoireEvalTarget
} from "../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import { createNativeHumanPolicyModel } from "../../platform/nativeHumanPolicy.ts";

export interface OpeningNodeAnalysisState {
  status: "idle" | "running" | "paused" | "done" | "error";
  completed: number;
  total: number;
  errorMessage?: string;
}

export interface OpeningNodeAnalysisController {
  state: OpeningNodeAnalysisState;
  hasPolicyModel: boolean;
  start: (targets: readonly RepertoireEvalTarget[], userRating?: number) => void;
  pause: () => void;
  resume: () => void;
  retry: () => void;
}

export interface UseOpeningNodeAnalysisParams {
  service: PracticeService;
  engine?: GameReviewEngine | null;
  policyModel?: HumanPolicyModel | null;
  /** When true (default), lazily loads on-device Maia-2 if `policyModel` is omitted. */
  useNativePolicyFallback?: boolean;
  suspended?: boolean;
  /** When true, disables internal listeners and native probes (used when an external controller is injected). */
  disabled?: boolean;
  depth?: number;
  multiPv?: number;
  /** Minimum ms between batched `onNodeEvaluated` UI refreshes (default: 2500). */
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

/**
 * Progressive Phase-2 background evaluation loop for deduplicated opening FEN targets.
 * Shares the singleton UciEngineArbiter, wires on-device Maia-2 rating-band scoring
 * (including backfilling Maia probabilities onto cached Stockfish-only rows and scoring
 * both engine top moves + observed opponent replies), yields cleanly when `suspended`,
 * handles Pause -> Resume without race conditions, and throttles UI refreshes.
 */
export function useOpeningNodeAnalysis({
  service,
  engine = null,
  policyModel,
  useNativePolicyFallback = true,
  suspended = false,
  disabled = false,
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
  const pausedRef = useRef(false);
  const runningRef = useRef(false);
  const pendingRestartRef = useRef(false);
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const abortRef = useRef<AbortController | null>(null);
  const onNodeEvaluatedRef = useRef(onNodeEvaluated);
  onNodeEvaluatedRef.current = onNodeEvaluated;

  const ownedNativePolicyRef = useRef<ManagedHumanPolicyModel | null | undefined>(undefined);
  const policyUnavailableRef = useRef(false);
  const [policyAvailable, setPolicyAvailable] = useState(true);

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

  // Reset availability whenever an explicit policyModel prop changes, and probe the
  // native Maia-2 bridge asynchronously so devices with the bridge but missing model
  // assets never display a dead Maia-backfill Analyze prompt.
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

  useEffect(() => {
    return () => {
      const owned = ownedNativePolicyRef.current;
      ownedNativePolicyRef.current = undefined;
      if (owned) {
        void owned.unload().catch(() => undefined);
      }
    };
  }, []);

  const runLoop = useCallback(async () => {
    if (!engineRef.current) return;
    if (runningRef.current) {
      // Remember that a restart/resume was requested while an aborted iteration is unwinding.
      pendingRestartRef.current = true;
      return;
    }
    runningRef.current = true;
    pendingRestartRef.current = false;

    let dirtySinceRefresh = 0;
    let lastRefreshMs = Date.now();
    let lastProgressUiMs = 0;
    const publishRunningProgress = (force: boolean) => {
      const now = Date.now();
      const finished = cursorRef.current >= queueRef.current.length;
      if (force || finished || now - lastProgressUiMs >= PROGRESS_UI_THROTTLE_MS) {
        lastProgressUiMs = now;
        setState({
          status: finished ? "done" : "running",
          completed: cursorRef.current,
          total: queueRef.current.length
        });
      }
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
        if (pausedRef.current || suspendedRef.current || !engineRef.current) {
          flushRefresh(true);
          setState((prev) =>
            prev.status === "running" ? { ...prev, status: "paused" } : prev
          );
          return;
        }

        const target = queueRef.current[cursorRef.current];
        if (!target) break;

        const activePolicy = policyUnavailableRef.current ? null : resolvePolicyModel();
        const cached = service.getOpeningNodeEval(target.fenKey);
        const hasFreshStockfish = Boolean(cached && cached.depth >= depth && cached.lines.length > 0);
        const needsMaiaBackfill = Boolean(
          activePolicy &&
            !target.isUserTurn &&
            (!cached?.maiaMoveProbabilities ||
              Object.keys(cached.maiaMoveProbabilities).length === 0 ||
              cached.maiaRatingBand !== targetBand)
        );

        if (hasFreshStockfish && !needsMaiaBackfill) {
          cursorRef.current += 1;
          skippedInBurst += 1;
          publishRunningProgress(false);
          if (skippedInBurst >= 25) {
            skippedInBurst = 0;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          continue;
        }
        skippedInBurst = 0;
        const nodeStartedAtMs = Date.now();

        let lines: RepertoireEngineLine[] = hasFreshStockfish && cached ? [...cached.lines] : [];
        if (!hasFreshStockfish) {
          const activeEngine = engineRef.current;
          if (!activeEngine) {
            flushRefresh(true);
            setState((prev) => ({ ...prev, status: "paused" }));
            return;
          }
          const controller = new AbortController();
          abortRef.current = controller;

          const analyzedLines = await activeEngine.analyze({
            fen: target.fullFen,
            depth,
            multiPv,
            priority: "batch",
            signal: controller.signal
          });
          abortRef.current = null;

          if (
            controller.signal.aborted ||
            pausedRef.current ||
            suspendedRef.current ||
            !engineRef.current
          ) {
            flushRefresh(true);
            setState((prev) => ({ ...prev, status: "paused" }));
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
            // Score union of Stockfish top moves + actual observed opponent replies!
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
            // If native Maia-2 fails to load or score, mark unavailable so Maia-only
            // backfill targets do not keep offering a dead Analyze button, while letting
            // Stockfish node caching continue unaffected.
            policyUnavailableRef.current = true;
            setPolicyAvailable(false);
          }
        }

        if (lines.length > 0) {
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
          !suspendedRef.current
        ) {
          await new Promise<void>((resolve) => setTimeout(resolve, INTER_NODE_YIELD_MS));
        }
      }

      flushRefresh(true);
      if (queueRef.current.length > 0 && cursorRef.current >= queueRef.current.length) {
        setState({
          status: "done",
          completed: queueRef.current.length,
          total: queueRef.current.length
        });
      }
    } catch (error) {
      flushRefresh(true);
      if (pausedRef.current || suspendedRef.current || !engineRef.current) {
        setState((prev) => ({ ...prev, status: "paused" }));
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
        !pausedRef.current &&
        !suspendedRef.current &&
        engineRef.current &&
        cursorRef.current < queueRef.current.length
      ) {
        pendingRestartRef.current = false;
        void runLoop();
      }
    }
  }, [depth, multiPv, refreshThrottleMs, resolvePolicyModel, service]);

  useEffect(() => {
    if ((suspended || !engine) && runningRef.current) {
      abortRef.current?.abort();
    } else if (
      engine &&
      !suspended &&
      !pausedRef.current &&
      queueRef.current.length > cursorRef.current &&
      state.status === "paused"
    ) {
      setState((prev) => ({ ...prev, status: "running" }));
      void runLoop();
    }
  }, [engine, runLoop, state.status, suspended]);

  useEffect(() => {
    return () => {
      pausedRef.current = true;
      pendingRestartRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const start = useCallback(
    (targets: readonly RepertoireEvalTarget[], userRating = 1400) => {
      if (!engine || targets.length === 0) return;
      const activePolicy = resolvePolicyModel();
      const targetBand = clampMaiaRatingBand(userRating);
      // Merge duplicate FENs across White/Black queues preserving opponent-turn Maia needs & observed replies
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
            // If either color treats this FEN as opponent-turn, keep isUserTurn=false so Maia2 scores it!
            isUserTurn: existing.isUserTurn && t.isUserTurn,
            priority: Math.max(existing.priority, t.priority),
            ...(mergedReplies && mergedReplies.length > 0 ? { observedReplyUcis: mergedReplies } : {})
          });
        }
      }
      const pending: RepertoireEvalTarget[] = [];
      for (const t of mergedByFen.values()) {
        const cached = service.getOpeningNodeEval(t.fenKey);
        const needsSf = !cached || cached.depth < depth || cached.lines.length === 0;
        const needsMaia = Boolean(
          activePolicy &&
            !t.isUserTurn &&
            (!cached?.maiaMoveProbabilities ||
              Object.keys(cached.maiaMoveProbabilities).length === 0 ||
              cached.maiaRatingBand !== targetBand)
        );
        if (needsSf || needsMaia) {
          pending.push(t);
        }
      }
      if (pending.length === 0) {
        setState({ status: "done", completed: targets.length, total: targets.length });
        return;
      }
      queueRef.current = pending;
      cursorRef.current = 0;
      ratingRef.current = userRating;
      pausedRef.current = false;
      setState({ status: "running", completed: 0, total: pending.length });
      void runLoop();
    },
    [depth, engine, resolvePolicyModel, runLoop, service]
  );

  const pause = useCallback(() => {
    pausedRef.current = true;
    pendingRestartRef.current = false;
    abortRef.current?.abort();
    setState((prev) => (prev.status === "running" ? { ...prev, status: "paused" } : prev));
  }, []);

  const resume = useCallback(() => {
    if (queueRef.current.length <= cursorRef.current) return;
    pausedRef.current = false;
    setState((prev) => ({ ...prev, status: "running" }));
    void runLoop();
  }, [runLoop]);

  const retry = useCallback(() => {
    if (queueRef.current.length <= cursorRef.current) return;
    pausedRef.current = false;
    setState({
      status: "running",
      completed: cursorRef.current,
      total: queueRef.current.length
    });
    void runLoop();
  }, [runLoop]);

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
