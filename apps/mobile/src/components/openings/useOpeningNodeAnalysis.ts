import { useCallback, useEffect, useRef, useState } from "react";
import {
  type GameReviewEngine,
  type HumanPolicyModel,
  type RepertoireEngineLine,
  type RepertoireEvalTarget
} from "../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";

export interface OpeningNodeAnalysisState {
  status: "idle" | "running" | "paused" | "done" | "error";
  completed: number;
  total: number;
  errorMessage?: string;
}

export interface OpeningNodeAnalysisController {
  state: OpeningNodeAnalysisState;
  start: (targets: readonly RepertoireEvalTarget[], userRating?: number) => void;
  pause: () => void;
  resume: () => void;
}

export interface UseOpeningNodeAnalysisParams {
  service: PracticeService;
  engine?: GameReviewEngine | null;
  policyModel?: HumanPolicyModel | null;
  suspended?: boolean;
  depth?: number;
  multiPv?: number;
  onNodeEvaluated?: () => void;
  initialState?: OpeningNodeAnalysisState;
}

const DEFAULT_OPENING_NODE_DEPTH = 13;
const DEFAULT_OPENING_NODE_MULTIPV = 3;

/**
 * Progressive Phase-2 background evaluation loop for deduplicated opening FEN targets.
 * Shares the singleton UciEngineArbiter and yields cleanly whenever `suspended` is true.
 */
export function useOpeningNodeAnalysis({
  service,
  engine = null,
  policyModel = null,
  suspended = false,
  depth = DEFAULT_OPENING_NODE_DEPTH,
  multiPv = DEFAULT_OPENING_NODE_MULTIPV,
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
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const abortRef = useRef<AbortController | null>(null);
  const onNodeEvaluatedRef = useRef(onNodeEvaluated);
  onNodeEvaluatedRef.current = onNodeEvaluated;

  const runLoop = useCallback(async () => {
    if (runningRef.current || !engine) return;
    runningRef.current = true;

    try {
      while (cursorRef.current < queueRef.current.length) {
        if (pausedRef.current || suspendedRef.current) {
          setState((prev) =>
            prev.status === "running" ? { ...prev, status: "paused" } : prev
          );
          return;
        }

        const target = queueRef.current[cursorRef.current];
        if (!target) break;

        // Skip if already cached at sufficient depth
        const cached = service.getOpeningNodeEval(target.fenKey);
        if (cached && cached.depth >= depth) {
          cursorRef.current += 1;
          setState({
            status: "running",
            completed: cursorRef.current,
            total: queueRef.current.length
          });
          continue;
        }

        const controller = new AbortController();
        abortRef.current = controller;

        const analyzedLines = await engine.analyze({
          fen: target.fullFen,
          depth,
          multiPv,
          priority: "batch",
          signal: controller.signal
        });
        abortRef.current = null;

        if (controller.signal.aborted || pausedRef.current) {
          setState((prev) => ({ ...prev, status: "paused" }));
          return;
        }

        const lines: RepertoireEngineLine[] = analyzedLines.map((line) => ({
          move: line.move,
          score: line.score,
          ...(line.pv ? { pv: line.pv } : {})
        }));

        let maiaMoveProbabilities: Record<string, number> | undefined;
        let maiaRatingBand: number | undefined;
        if (policyModel && !target.isUserTurn && lines.length > 0) {
          try {
            const band = Math.max(800, Math.min(2000, Math.round(ratingRef.current / 100) * 100));
            const candidateMoves = lines.map((l) => l.move);
            const [policy] = await policyModel.scoreMoves([
              { fen: target.fullFen, moves: candidateMoves, elos: [band] }
            ]);
            const eloStats = policy?.byElo[band];
            if (eloStats && Object.keys(eloStats.probs).length > 0) {
              maiaRatingBand = band;
              maiaMoveProbabilities = {};
              for (const [uci, prob] of Object.entries(eloStats.probs)) {
                maiaMoveProbabilities[uci] = Math.round(prob * 1000) / 1000;
              }
            }
          } catch {
            // Optional Maia enrichment failure should never block Stockfish node caching.
          }
        }

        if (lines.length > 0) {
          service.saveOpeningNodeEval({
            fenKey: target.fenKey,
            depth,
            lines,
            ...(maiaRatingBand !== undefined ? { maiaRatingBand } : {}),
            ...(maiaMoveProbabilities ? { maiaMoveProbabilities } : {}),
            updatedAt: new Date().toISOString()
          });
          onNodeEvaluatedRef.current?.();
        }

        cursorRef.current += 1;
        setState({
          status: cursorRef.current >= queueRef.current.length ? "done" : "running",
          completed: cursorRef.current,
          total: queueRef.current.length
        });
      }

      if (queueRef.current.length > 0 && cursorRef.current >= queueRef.current.length) {
        setState({
          status: "done",
          completed: queueRef.current.length,
          total: queueRef.current.length
        });
      }
    } catch (error) {
      if (pausedRef.current || suspendedRef.current) {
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
    }
  }, [depth, engine, multiPv, policyModel, service]);

  useEffect(() => {
    if (suspended && runningRef.current) {
      abortRef.current?.abort();
    } else if (!suspended && !pausedRef.current && queueRef.current.length > cursorRef.current && state.status === "paused") {
      setState((prev) => ({ ...prev, status: "running" }));
      void runLoop();
    }
  }, [runLoop, state.status, suspended]);

  useEffect(() => {
    return () => {
      pausedRef.current = true;
      abortRef.current?.abort();
    };
  }, []);

  const start = useCallback(
    (targets: readonly RepertoireEvalTarget[], userRating = 1400) => {
      if (!engine || targets.length === 0) return;
      const pending = targets.filter((t) => {
        const cached = service.getOpeningNodeEval(t.fenKey);
        return !cached || cached.depth < depth;
      });
      if (pending.length === 0) {
        setState({ status: "done", completed: targets.length, total: targets.length });
        return;
      }
      queueRef.current = [...pending];
      cursorRef.current = 0;
      ratingRef.current = userRating;
      pausedRef.current = false;
      setState({ status: "running", completed: 0, total: pending.length });
      void runLoop();
    },
    [depth, engine, runLoop, service]
  );

  const pause = useCallback(() => {
    pausedRef.current = true;
    abortRef.current?.abort();
    setState((prev) => (prev.status === "running" ? { ...prev, status: "paused" } : prev));
  }, []);

  const resume = useCallback(() => {
    if (queueRef.current.length <= cursorRef.current) return;
    pausedRef.current = false;
    setState((prev) => ({ ...prev, status: "running" }));
    void runLoop();
  }, [runLoop]);

  return { state, start, pause, resume };
}
