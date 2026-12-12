import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  applyPass2ReviewUpdates,
  DEFAULT_BOOK_MAX_PLY,
  REVIEW_VERIFICATION_LIMIT,
  evaluateGamePass1,
  extractGamePuzzles,
  gameReviewReportToPlyEvalInputs,
  repairRepetitionDraw,
  resolveReviewBestMove,
  inferInitialScore,
  normalizeGameRatingToPuzzleScale,
  parsePgnGame,
  selectRecommendedGamePuzzleIds,
  type EngineAnalysisLine,
  type GameHighlightMoment,
  type GamePlyEvaluation,
  type ParsedGame
} from "../../../../../packages/core/src/index.ts";
import { createNativeHumanPolicyModel } from "../../platform/nativeHumanPolicy.ts";
import { autoEnrollRecommendedPuzzlesForGame } from "../games/autoEnrollRecommended.ts";
import { getSharedFenEvalCacheForStore } from "../games/sharedFenEvalCache.ts";
import {
  gamePlyEvaluationFromStored,
  storedGamePlyEvalFromEvaluation,
  type GameAnalysisStatus,
  type StoredUserPuzzle
} from "../../../../../packages/storage/src/game-review-store.ts";
import {
  buildEvalGraphPoints,
  buildGameReviewSummary,
  buildKeyMoments,
  EVEN_ANALYSIS_SCORE,
  isCriticalClassification,
  isSuboptimalClassification,
  normalizeUciMove,
  reviewContextForUserPuzzle,
  STANDARD_STARTING_FEN,
  tryApplyUciMove,
  whiteWinPercentForScore
} from "./gameReviewHelpers.ts";
import type {
  GameReviewBoardArrow,
  GameReviewController,
  GameReviewScanPhase,
  UseGameReviewControllerParams
} from "./gameReviewTypes.ts";

const DEFAULT_CHECKPOINT_INTERVAL_PLIES = 6;
const DEFAULT_MOBILE_PASS1_DEPTH = 10;
const DEFAULT_MOBILE_PASS1_NODES = 40_000;
const DEFAULT_MOBILE_PASS2_DEEP_LIMIT = { depth: 16, nodes: 250_000 } as const;
const DEFAULT_MOBILE_MATE_DEFENSE_LIMIT = { depth: 14, nodes: 150_000 } as const;
const PASS1_UI_THROTTLE_MS = 200;
const DEFAULT_FREE_ANALYSIS_DEPTH = 16;
const DEFAULT_FREE_ANALYSIS_MULTIPV = 3;
const WHY_AUTOPLAY_STEP_MS = 850;

export function useGameReviewController({
  game,
  store,
  practiceService,
  engine = null,
  initialHighlights = [],
  initialPly,
  initialFreeAnalysisOpen = false,
  pass1Depth,
  pass1Nodes,
  freeAnalysisDepth = DEFAULT_FREE_ANALYSIS_DEPTH,
  checkpointIntervalPlies = DEFAULT_CHECKPOINT_INTERVAL_PLIES,
  animateKeyMomentJump = true
}: UseGameReviewControllerParams): GameReviewController {
  // Parse PGN synchronously so the board & move list render immediately.
  const { parsedGame, parseError } = useMemo<{
    parsedGame: ParsedGame | null;
    parseError: string | null;
  }>(() => {
    try {
      return { parsedGame: parsePgnGame(game.pgn), parseError: null };
    } catch {
      return {
        parsedGame: null,
        parseError: "invalid_pgn"
      };
    }
  }, [game.pgn]);

  const totalPlies = parsedGame?.plies.length ?? 0;

  const latestStoredGame = useMemo(
    () => store.getImportedGame(game.id) ?? game,
    [game, store]
  );

  // Hydrate any cached ply evaluations and puzzles immediately from the store.
  const initialStoredEvals = useMemo(
    () => {
      const plies = store.listGamePlyEvaluations(game.id).map(gamePlyEvaluationFromStored);
      return parsedGame ? repairRepetitionDraw(parsedGame, plies) : plies;
    },
    [game.id, parsedGame, store]
  );
  const initialStoredPuzzles = useMemo(
    () => store.listUserPuzzles({ gameId: game.id }),
    [game.id, store]
  );

  const [analysisStatus, setAnalysisStatus] = useState<GameAnalysisStatus>(
    latestStoredGame.analysisStatus
  );
  const [scanPhase, setScanPhase] = useState<GameReviewScanPhase>(() => {
    if (latestStoredGame.analysisStatus === "complete") {
      return "complete";
    }
    if (!engine || parseError) {
      return "idle";
    }
    return latestStoredGame.analysisStatus === "pass1_done"
      ? "extracting_pass2"
      : "scanning_pass1";
  });
  const [scanError, setScanError] = useState<string | null>(null);
  const [plyEvaluations, setPlyEvaluations] = useState<GamePlyEvaluation[]>(initialStoredEvals);
  const [userPuzzles, setUserPuzzles] = useState<StoredUserPuzzle[]>(initialStoredPuzzles);
  const [highlights, setHighlights] = useState<GameHighlightMoment[]>(() => [...initialHighlights]);
  const [scanTrigger, setScanTrigger] = useState(0);

  const [flipped, setFlipped] = useState<boolean>(game.userColor === "b");
  const [currentPly, setCurrentPly] = useState<number>(() => {
    if (initialPly !== undefined && totalPlies > 0) {
      return Math.max(0, Math.min(initialPly, totalPlies));
    }
    return totalPlies > 0 ? Math.min(1, totalPlies) : 0;
  });
  const [activeMomentIndex, setActiveMomentIndex] = useState<number>(0);
  const [bestMoveRevealed, setBestMoveRevealed] = useState<boolean>(false);

  // Free exploration off the main game line
  const [explorationStartFen, setExplorationStartFen] = useState<string | null>(null);
  const [explorationMoves, setExplorationMoves] = useState<string[]>([]);
  const [explorationFen, setExplorationFen] = useState<string | null>(null);

  // Live Stockfish MultiPV=3 free analysis
  const [freeAnalysisOpen, setFreeAnalysisOpen] = useState<boolean>(initialFreeAnalysisOpen);
  const [freeAnalysisLoading, setFreeAnalysisLoading] = useState<boolean>(false);
  const [freeAnalysisLines, setFreeAnalysisLines] = useState<EngineAnalysisLine[]>([]);
  const [freeAnalysisError, setFreeAnalysisError] = useState<string | null>(null);
  const [showEngineArrows, setShowEngineArrows] = useState<boolean>(true);

  // "Why?" opponent refutation playback on suboptimal moves (never spoils user's own best move)
  const [whyOpen, setWhyOpen] = useState<boolean>(false);
  const [whyLoading, setWhyLoading] = useState<boolean>(false);
  const [whyBaseFen, setWhyBaseFen] = useState<string | null>(null);
  const [whyMoves, setWhyMoves] = useState<string[]>([]);
  const [whyStep, setWhyStep] = useState<number>(0);
  const [whyAutoPlaying, setWhyAutoPlaying] = useState<boolean>(false);
  const [whyError, setWhyError] = useState<string | null>(null);
  const whyAbortRef = useRef<AbortController | null>(null);

  // Review queue enrollment state synced with PracticeService
  const [enrolledPuzzleIds, setEnrolledPuzzleIds] = useState<Set<string>>(() => {
    const enrolled = new Set<string>();
    for (const puzzle of initialStoredPuzzles) {
      const ctx = reviewContextForUserPuzzle(puzzle);
      if (practiceService.getReviewQueueState(ctx)) {
        enrolled.add(puzzle.id);
      }
    }
    return enrolled;
  });
  const [removedPuzzleIds, setRemovedPuzzleIds] = useState<Set<string>>(() =>
    practiceService.listRemovedReviewPuzzleIds()
  );
  const effectiveUserRating = useMemo(
    () => practiceService.getEffectiveReviewBenchmarkRating(game),
    [game, practiceService]
  );

  // Track latest streamed evaluations for checkpoint flushing on pause/background/unmount.
  const latestEvalsRef = useRef<GamePlyEvaluation[]>(plyEvaluations);
  latestEvalsRef.current = plyEvaluations;
  const latestStatusRef = useRef<GameAnalysisStatus>(analysisStatus);
  latestStatusRef.current = analysisStatus;
  const scanAbortRef = useRef<AbortController | null>(null);
  const pausedByBackgroundRef = useRef(false);
  const freeAnalysisAbortRef = useRef<AbortController | null>(null);
  const [isFastForwarding, setIsFastForwarding] = useState(false);
  const fastForwardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fastForwardTargetPlyRef = useRef<number | null>(null);
  const currentPlyRef = useRef<number>(currentPly);
  currentPlyRef.current = currentPly;

  const cancelFastForward = useCallback(() => {
    if (fastForwardTimerRef.current !== null) {
      clearTimeout(fastForwardTimerRef.current);
      fastForwardTimerRef.current = null;
    }
    fastForwardTargetPlyRef.current = null;
    setIsFastForwarding(false);
  }, []);

  useEffect(() => {
    return () => {
      if (fastForwardTimerRef.current !== null) {
        clearTimeout(fastForwardTimerRef.current);
        fastForwardTimerRef.current = null;
      }
      fastForwardTargetPlyRef.current = null;
      whyAbortRef.current?.abort();
      whyAbortRef.current = null;
    };
  }, []);

  const [lookupState, setLookupState] = useState<"idle" | "loading" | "failed">("idle");
  const lookupRef = useRef<AbortController | null>(null);
  // A tap can finish while the second pass is still extracting puzzles.
  const pendingVerdicts = useRef(new Map<number, GamePlyEvaluation>());
  const withVerifiedVerdict = useCallback((item: GamePlyEvaluation) => {
    const pending = pendingVerdicts.current.get(item.ply);
    return pending && !item.bestMove && item.fenBefore === pending.fenBefore &&
      item.uci === pending.uci ? pending : item;
  }, []);
  const closeBestMoveReveal = useCallback(() => {
    lookupRef.current?.abort();
    lookupRef.current = null;
    setLookupState("idle");
    setBestMoveRevealed(false);
  }, []);

  useEffect(() => {
    closeBestMoveReveal();
    return () => lookupRef.current?.abort();
  }, [currentPly, game.id, closeBestMoveReveal]);

  const closeWhyRefutation = useCallback(() => {
    whyAbortRef.current?.abort();
    whyAbortRef.current = null;
    setWhyOpen(false);
    setWhyLoading(false);
    setWhyBaseFen(null);
    setWhyMoves([]);
    setWhyStep(0);
    setWhyAutoPlaying(false);
    setWhyError(null);
  }, []);

  // Chess.com-style automatic playback through the entire punishment line (~850ms per ply).
  useEffect(() => {
    if (!whyOpen || !whyAutoPlaying || whyMoves.length === 0) {
      return;
    }
    if (whyStep >= whyMoves.length) {
      setWhyAutoPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      setWhyStep((current) => {
        const next = Math.min(whyMoves.length, current + 1);
        if (next >= whyMoves.length) {
          setWhyAutoPlaying(false);
        }
        return next;
      });
    }, WHY_AUTOPLAY_STEP_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [whyAutoPlaying, whyMoves.length, whyOpen, whyStep]);

  const syncEnrolledIds = useCallback(
    (puzzles: readonly StoredUserPuzzle[]) => {
      const next = new Set<string>();
      for (const puzzle of puzzles) {
        if (practiceService.getReviewQueueState(reviewContextForUserPuzzle(puzzle))) {
          next.add(puzzle.id);
        }
      }
      setEnrolledPuzzleIds(next);
    },
    [practiceService]
  );

  const persistCheckpoint = useCallback(
    (
      evals: readonly GamePlyEvaluation[],
      status: GameAnalysisStatus,
      accuracies?: { whiteAccuracy?: number; blackAccuracy?: number }
    ) => {
      if (evals.length === 0 && status === "none") {
        return;
      }
      const checkpointPly = evals[evals.length - 1]?.ply ?? 0;
      const storedEvals = evals.map((item) => storedGamePlyEvalFromEvaluation(game.id, item));
      try {
        store.saveGamePlyEvaluations(game.id, storedEvals, {
          analysisStatus: status,
          analysisCheckpointPly: checkpointPly,
          ...(accuracies?.whiteAccuracy === undefined
            ? {}
            : { whiteAccuracy: accuracies.whiteAccuracy }),
          ...(accuracies?.blackAccuracy === undefined
            ? {}
            : { blackAccuracy: accuracies.blackAccuracy })
        });
      } catch {
        // Ignore if game was deleted externally during unmount/backgrounding.
      }
    },
    [game.id, store]
  );

  // Foreground streaming Pass-1 -> Pass-2 analysis pipeline.
  useEffect(() => {
    if (analysisStatus === "complete") {
      setScanPhase("complete");
      return;
    }
    if (!engine || !parsedGame || parseError) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanError(null);

    const runPipeline = async () => {
      try {
        const cachedEvals = store
          .listGamePlyEvaluations(game.id)
          .map(gamePlyEvaluationFromStored);
        const streamedEvals = [...cachedEvals];
        let unsavedCount = 0;
        let lastUiPushAtMs = 0;

        setScanPhase("scanning_pass1");
        const report = await evaluateGamePass1({
          pgn: parsedGame,
          engine,
          userColor: game.userColor,
          options: {
            depth: pass1Depth ?? DEFAULT_MOBILE_PASS1_DEPTH,
            nodes: pass1Nodes ?? DEFAULT_MOBILE_PASS1_NODES,
            bookMaxPly: DEFAULT_BOOK_MAX_PLY,
            repetitionLimit: REVIEW_VERIFICATION_LIMIT,
            fenEvalCache: getSharedFenEvalCacheForStore(store),
            priority: "batch",
            initialEvaluations: cachedEvals,
            signal: controller.signal,
            onPlyEvaluated: (plyEval, progress) => {
              if (cancelled || controller.signal.aborted) {
                return;
              }
              streamedEvals.push(plyEval);
              latestEvalsRef.current = [...streamedEvals];
              const nowMs = Date.now();
              const isEdge =
                progress.completedPlies <= 1 || progress.completedPlies >= progress.totalPlies;
              if (isEdge || nowMs - lastUiPushAtMs >= PASS1_UI_THROTTLE_MS) {
                lastUiPushAtMs = nowMs;
                setPlyEvaluations(streamedEvals.map(withVerifiedVerdict));
              }
              unsavedCount += 1;
              if (unsavedCount >= checkpointIntervalPlies) {
                unsavedCount = 0;
                persistCheckpoint(streamedEvals, "partial");
                setAnalysisStatus("partial");
              }
            }
          }
        });

        if (cancelled || controller.signal.aborted || !report.isComplete) {
          if (
            report.plies.length > 0 &&
            latestStatusRef.current !== "complete" &&
            latestStatusRef.current !== "pass1_done"
          ) {
            persistCheckpoint(report.plies, "partial", {
              whiteAccuracy: report.whiteAccuracy,
              blackAccuracy: report.blackAccuracy
            });
            if (!cancelled) {
              setAnalysisStatus("partial");
              setScanPhase("paused");
            }
          } else if (!cancelled) {
            setScanPhase("paused");
          }
          return;
        }

        // Persist completed Pass-1 report before entering Pass-2 extraction.
        latestEvalsRef.current = [...report.plies];
        setPlyEvaluations(report.plies.map(withVerifiedVerdict));
        persistCheckpoint(report.plies, "pass1_done", {
          whiteAccuracy: report.whiteAccuracy,
          blackAccuracy: report.blackAccuracy
        });
        latestStatusRef.current = "pass1_done";
        setAnalysisStatus("pass1_done");
        setScanPhase("extracting_pass2");

        const rawUserRating =
          game.userColor === "w" ? game.white.rating : game.black.rating;
        const singleGameRating =
          rawUserRating !== undefined && Number.isFinite(rawUserRating)
            ? normalizeGameRatingToPuzzleScale(rawUserRating, game.platform, game.timeClass)
            : undefined;
        const userRating =
          practiceService.getEffectiveReviewBenchmarkRating(game) ?? singleGameRating;
        const humanPolicy = createNativeHumanPolicyModel();
        let extraction;
        try {
          const resolvedGameResult = parsedGame.result;
          const initialEval = report.evalGraph[0]?.score;
          extraction = await extractGamePuzzles(
            {
              gameId: game.id,
              userColor: game.userColor,
              plies: gameReviewReportToPlyEvalInputs(report),
              ...(initialEval !== undefined ? { initialEval } : {}),
              ...(game.timeControl ? { timeControl: game.timeControl } : {}),
              ...(resolvedGameResult ? { gameResult: resolvedGameResult } : {})
            },
            engine,
            {
              deepLimit: DEFAULT_MOBILE_PASS2_DEEP_LIMIT,
              mateDefenseLimit: DEFAULT_MOBILE_MATE_DEFENSE_LIMIT,
              estimateDifficulty: true,
              ...(userRating !== undefined && Number.isFinite(userRating) ? { userRating } : {}),
              ...(humanPolicy ? { humanPolicy } : {}),
              signal: controller.signal
            }
          );
        } finally {
          void humanPolicy?.unload();
        }

        if (cancelled || controller.signal.aborted) {
          return;
        }

        const reconciled = applyPass2ReviewUpdates(report, extraction);
        const finalPlies = reconciled.report.plies.map(withVerifiedVerdict);
        const finalStoredEvals = finalPlies.map((item) =>
          storedGamePlyEvalFromEvaluation(
            game.id,
            item,
            reconciled.deepVerifiedPlies.has(item.ply) || pendingVerdicts.current.get(item.ply) === item
          )
        );
        const savedPuzzles = store.completeGameAnalysis(game.id, {
          plyEvals: finalStoredEvals,
          statusUpdate: {
            analysisCheckpointPly: reconciled.report.checkpointPly,
            whiteAccuracy: reconciled.report.whiteAccuracy,
            blackAccuracy: reconciled.report.blackAccuracy
          },
          puzzles: extraction.puzzles,
          gameMeta: {
            ...(game.playedAt ? { playedAt: game.playedAt } : {}),
            ...(game.timeClass ? { timeClass: game.timeClass } : {})
          }
        });
        autoEnrollRecommendedPuzzlesForGame(practiceService, game.id);

        if (cancelled) {
          return;
        }

        pendingVerdicts.current.clear();
        latestEvalsRef.current = finalPlies;
        setPlyEvaluations(finalPlies);
        setUserPuzzles(savedPuzzles);
        syncEnrolledIds(savedPuzzles);
        setHighlights(extraction.highlights);
        latestStatusRef.current = "complete";
        if (scanAbortRef.current === controller) {
          scanAbortRef.current = null;
        }
        setAnalysisStatus("complete");
        setScanPhase("complete");
      } catch {
        if (cancelled || controller.signal.aborted) {
          return;
        }
        setScanError("engine_analysis_failed");
        setScanPhase("error");
        if (
          latestStatusRef.current !== "complete" &&
          latestStatusRef.current !== "pass1_done" &&
          latestEvalsRef.current.length > 0
        ) {
          persistCheckpoint(latestEvalsRef.current, "partial");
        }
      } finally {
        if (scanAbortRef.current === controller) {
          scanAbortRef.current = null;
        }
      }
    };

    void runPipeline();

    return () => {
      cancelled = true;
      controller.abort();
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      if (
        latestStatusRef.current !== "complete" &&
        latestStatusRef.current !== "pass1_done" &&
        latestEvalsRef.current.length > 0
      ) {
        persistCheckpoint(latestEvalsRef.current, "partial");
      }
    };
    // Intentionally keyed on scanTrigger and game.id so partial checkpoint status updates do not restart the loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.id, engine, parsedGame, parseError, scanTrigger]);

  // Cancel active scan cleanly and persist partial checkpoint only on true backgrounding,
  // and auto-resume smoothly when the user returns to the app.
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === "background") {
        if (
          latestStatusRef.current !== "complete" &&
          scanAbortRef.current &&
          !scanAbortRef.current.signal.aborted
        ) {
          pausedByBackgroundRef.current = true;
          scanAbortRef.current.abort();
          if (
            latestStatusRef.current !== "pass1_done" &&
            latestEvalsRef.current.length > 0
          ) {
            persistCheckpoint(latestEvalsRef.current, "partial");
            setAnalysisStatus("partial");
          }
          setScanPhase("paused");
        }
        if (freeAnalysisAbortRef.current && !freeAnalysisAbortRef.current.signal.aborted) {
          freeAnalysisAbortRef.current.abort();
          setFreeAnalysisLoading(false);
        }
      } else if (nextState === "active" && pausedByBackgroundRef.current) {
        pausedByBackgroundRef.current = false;
        if (latestStatusRef.current === "complete") {
          setScanPhase("complete");
        } else {
          setScanTrigger((value) => value + 1);
        }
      }
    };

    const subscription = AppState.addEventListener("change", handleAppStateChange);
    return () => {
      subscription.remove();
    };
  }, [persistCheckpoint]);

  const evalByPly = useMemo(() => {
    const map = new Map<number, GamePlyEvaluation>();
    for (const item of plyEvaluations) {
      map.set(item.ply, item);
    }
    return map;
  }, [plyEvaluations]);

  const keyMoments = useMemo(
    () => buildKeyMoments(parsedGame, plyEvaluations, userPuzzles, highlights),
    [highlights, parsedGame, plyEvaluations, userPuzzles]
  );

  // Keep activeMomentIndex in bounds when keyMoments change.
  const clampedMomentIndex =
    keyMoments.length === 0 ? 0 : Math.min(activeMomentIndex, keyMoments.length - 1);
  const activeMoment = keyMoments[clampedMomentIndex] ?? null;

  const clearExploration = useCallback(() => {
    setExplorationStartFen(null);
    setExplorationMoves([]);
    setExplorationFen(null);
  }, []);

  const isExploringOffLine = explorationFen !== null && explorationMoves.length > 0;

  const currentPlyEval = useMemo<GamePlyEvaluation | null>(() => {
    if (isExploringOffLine || currentPly <= 0) {
      return null;
    }
    return evalByPly.get(currentPly) ?? null;
  }, [currentPly, evalByPly, isExploringOffLine]);

  const [resolvedBest, setResolvedBest] = useState<{ ply: number; move: string } | null>(null);
  const bestMoveRevealInfo = useMemo<{
    bestMoveUci: string;
    bestMoveSan: string;
    playedMoveUci: string;
    fenBefore: string;
  } | null>(() => {
    if (
      isExploringOffLine ||
      !currentPlyEval ||
      !isSuboptimalClassification(currentPlyEval.classification)
    ) {
      return null;
    }
    const bestUci = normalizeUciMove(currentPlyEval.bestMove ??
      (resolvedBest?.ply === currentPlyEval.ply ? resolvedBest.move : ""));
    const playedUci = normalizeUciMove(currentPlyEval.uci);
    if (!bestUci || !playedUci) {
      return null;
    }
    const applied = tryApplyUciMove(currentPlyEval.fenBefore, bestUci);
    if (!applied) {
      return null;
    }
    return {
      bestMoveUci: applied.uci,
      bestMoveSan: applied.san,
      playedMoveUci: playedUci,
      fenBefore: currentPlyEval.fenBefore
    };
  }, [currentPlyEval, isExploringOffLine, resolvedBest]);

  const canLookup = Boolean(engine && currentPlyEval && !currentPlyEval.bestMove &&
    isSuboptimalClassification(currentPlyEval.classification));
  const canRevealBestMove = bestMoveRevealInfo !== null || canLookup;
  const isBestMoveRevealActive = bestMoveRevealed && bestMoveRevealInfo !== null;
  const revealedBestMoveSan = isBestMoveRevealActive ? bestMoveRevealInfo.bestMoveSan : null;

  // Compute the current board position, last move highlight, and evaluation score.
  const { currentFen, currentLastMoveUci, currentScore, currentWhiteWinPercent } = useMemo(() => {
    if (isExploringOffLine && explorationFen) {
      const liveTop = freeAnalysisLines[0];
      const liveScore = liveTop?.score ?? EVEN_ANALYSIS_SCORE;
      return {
        currentFen: explorationFen,
        currentLastMoveUci: explorationMoves[explorationMoves.length - 1] ?? null,
        currentScore: liveScore,
        currentWhiteWinPercent: whiteWinPercentForScore(liveScore)
      };
    }

    if (whyOpen && whyBaseFen && whyStep > 0 && whyMoves.length > 0) {
      let fen = whyBaseFen;
      let lastMove: string | null = null;
      const limit = Math.min(whyStep, whyMoves.length);
      for (let index = 0; index < limit; index += 1) {
        const applied = tryApplyUciMove(fen, whyMoves[index]!);
        if (!applied) {
          break;
        }
        fen = applied.fen;
        lastMove = applied.uci;
      }
      const plyEval = currentPly > 0 ? evalByPly.get(currentPly) : undefined;
      const score = plyEval?.scoreAfter ?? EVEN_ANALYSIS_SCORE;
      return {
        currentFen: fen,
        currentLastMoveUci: lastMove,
        currentScore: score,
        currentWhiteWinPercent: plyEval ? plyEval.whiteWinPercent : whiteWinPercentForScore(score)
      };
    }

    if (isBestMoveRevealActive && bestMoveRevealInfo && currentPlyEval) {
      return {
        currentFen: bestMoveRevealInfo.fenBefore,
        currentLastMoveUci: null,
        currentScore: evalByPly.get(currentPly - 1)?.scoreAfter ??
          (parsedGame ? inferInitialScore(parsedGame, plyEvaluations) : EVEN_ANALYSIS_SCORE),
        currentWhiteWinPercent: currentPlyEval.color === "w"
          ? currentPlyEval.moverWinPercentBefore
          : 100 - currentPlyEval.moverWinPercentBefore
      };
    }

    if (!parsedGame || currentPly <= 0) {
      const firstEval = plyEvaluations[0];
      const initWin = firstEval
        ? firstEval.color === "w"
          ? firstEval.moverWinPercentBefore
          : 100 - firstEval.moverWinPercentBefore
        : 50;
      return {
        currentFen: parsedGame?.initialFen ?? STANDARD_STARTING_FEN,
        currentLastMoveUci: null,
        currentScore: parsedGame ? inferInitialScore(parsedGame, plyEvaluations) : EVEN_ANALYSIS_SCORE,
        currentWhiteWinPercent: initWin
      };
    }

    const clampedPly = Math.min(currentPly, parsedGame.plies.length);
    const parsedPly = parsedGame.plies[clampedPly - 1];
    const plyEval = evalByPly.get(clampedPly);
    const score = plyEval?.scoreAfter ?? EVEN_ANALYSIS_SCORE;
    return {
      currentFen: parsedPly?.fenAfter ?? parsedGame.initialFen ?? STANDARD_STARTING_FEN,
      currentLastMoveUci: parsedPly?.uci ?? null,
      currentScore: score,
      currentWhiteWinPercent: plyEval ? plyEval.whiteWinPercent : whiteWinPercentForScore(score)
    };
  }, [
    bestMoveRevealInfo,
    currentPly,
    currentPlyEval,
    evalByPly,
    explorationFen,
    explorationMoves,
    freeAnalysisLines,
    isBestMoveRevealActive,
    isExploringOffLine,
    parsedGame,
    plyEvaluations,
    whyBaseFen,
    whyMoves,
    whyOpen,
    whyStep
  ]);

  // Live Free Stockfish Analysis (MultiPV=3, priority="interactive" preempts Pass-2 batch work!)
  useEffect(() => {
    if (!freeAnalysisOpen || !engine || isFastForwarding || whyAutoPlaying) {
      freeAnalysisAbortRef.current?.abort();
      freeAnalysisAbortRef.current = null;
      setFreeAnalysisLoading(false);
      if (!freeAnalysisOpen) {
        setFreeAnalysisLines([]);
        setFreeAnalysisError(null);
      }
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    freeAnalysisAbortRef.current = controller;
    setFreeAnalysisLoading(true);
    setFreeAnalysisError(null);

    engine
      .analyze({
        fen: currentFen,
        multiPv: DEFAULT_FREE_ANALYSIS_MULTIPV,
        depth: freeAnalysisDepth,
        priority: "interactive",
        signal: controller.signal,
        onUpdate: (lines) => {
          if (!cancelled && !controller.signal.aborted) {
            setFreeAnalysisLines(lines);
          }
        }
      })
      .then((lines) => {
        if (!cancelled && !controller.signal.aborted) {
          setFreeAnalysisLines(lines);
          setFreeAnalysisLoading(false);
        }
      })
      .catch(() => {
        if (cancelled || controller.signal.aborted) {
          return;
        }
        setFreeAnalysisLoading(false);
        setFreeAnalysisError("engine_unavailable");
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (freeAnalysisAbortRef.current === controller) {
        freeAnalysisAbortRef.current = null;
      }
    };
  }, [currentFen, engine, freeAnalysisDepth, freeAnalysisOpen, isFastForwarding, whyAutoPlaying]);

  const criticalPlies = useMemo<number[]>(() => {
    const plySet = new Set<number>();
    for (const moment of keyMoments) {
      plySet.add(moment.ply);
    }
    for (const plyEval of plyEvaluations) {
      if (isCriticalClassification(plyEval.classification)) {
        plySet.add(plyEval.ply);
      }
    }
    return [...plySet].sort((a, b) => a - b);
  }, [keyMoments, plyEvaluations]);

  // Compute board overlay arrows (Best move contrastive reveal or live engine MultiPV).
  const boardArrows = useMemo<GameReviewBoardArrow[]>(() => {
    const arrows: GameReviewBoardArrow[] = [];

    if (isBestMoveRevealActive && bestMoveRevealInfo) {
      if (bestMoveRevealInfo.playedMoveUci !== bestMoveRevealInfo.bestMoveUci) {
        arrows.push({ move: bestMoveRevealInfo.playedMoveUci, role: "blunder", selected: false });
      }
      arrows.push({
        move: bestMoveRevealInfo.bestMoveUci,
        role: "best",
        selected: true
      });
    } else if (freeAnalysisOpen && showEngineArrows && freeAnalysisLines.length > 0) {
      for (let index = 0; index < Math.min(3, freeAnalysisLines.length); index += 1) {
        const line = freeAnalysisLines[index];
        if (line?.move) {
          arrows.push({
            move: line.move,
            role: "engine",
            selected: index === 0
          });
        }
      }
    }

    return arrows;
  }, [
    bestMoveRevealInfo,
    freeAnalysisLines,
    freeAnalysisOpen,
    isBestMoveRevealActive,
    showEngineArrows
  ]);

  const animateToPly = useCallback(
    (targetPly: number, onArrive?: () => void) => {
      cancelFastForward();
      closeBestMoveReveal();
      closeWhyRefutation();
      clearExploration();
      const clampedTarget = Math.max(0, Math.min(targetPly, totalPlies));
      const startPly = currentPlyRef.current;
      const distance = Math.abs(clampedTarget - startPly);

      if (!animateKeyMomentJump || distance <= 1) {
        currentPlyRef.current = clampedTarget;
        setCurrentPly(clampedTarget);
        onArrive?.();
        return;
      }

      const delta = clampedTarget > startPly ? 1 : -1;
      // Adaptive cadence: ~560ms total for medium jumps, brisk 20ms floor for 30+ ply jumps,
      // 110ms ceiling for 2-5 ply hops so every move in between is clearly readable.
      const stepMs = Math.max(20, Math.min(110, Math.round(560 / distance)));

      setIsFastForwarding(true);
      fastForwardTargetPlyRef.current = clampedTarget;

      let cursor = startPly + delta;
      currentPlyRef.current = cursor;
      setCurrentPly(cursor);

      const tick = () => {
        cursor += delta;
        currentPlyRef.current = cursor;
        setCurrentPly(cursor);
        if (cursor === clampedTarget) {
          fastForwardTimerRef.current = null;
          fastForwardTargetPlyRef.current = null;
          setIsFastForwarding(false);
          onArrive?.();
          return;
        }
        fastForwardTimerRef.current = setTimeout(tick, stepMs);
      };

      fastForwardTimerRef.current = setTimeout(tick, stepMs);
    },
    [
      animateKeyMomentJump,
      cancelFastForward,
      clearExploration,
      closeBestMoveReveal,
      closeWhyRefutation,
      totalPlies
    ]
  );

  const selectPly = useCallback(
    (ply: number) => {
      cancelFastForward();
      closeBestMoveReveal();
      closeWhyRefutation();
      clearExploration();
      const clamped = Math.max(0, Math.min(ply, totalPlies));
      currentPlyRef.current = clamped;
      setCurrentPly(clamped);
    },
    [cancelFastForward, clearExploration, closeBestMoveReveal, closeWhyRefutation, totalPlies]
  );

  const stepFirst = useCallback(() => selectPly(0), [selectPly]);
  const stepPrev = useCallback(() => selectPly(currentPly - 1), [currentPly, selectPly]);
  const stepNext = useCallback(() => selectPly(currentPly + 1), [currentPly, selectPly]);
  const stepLast = useCallback(() => selectPly(totalPlies), [selectPly, totalPlies]);

  const toggleFlip = useCallback(() => {
    setFlipped((value) => !value);
  }, []);

  const selectKeyMoment = useCallback(
    (index: number) => {
      if (keyMoments.length === 0) {
        return;
      }
      const bounded = Math.max(0, Math.min(index, keyMoments.length - 1));
      const target = keyMoments[bounded];
      if (!target) {
        return;
      }
      animateToPly(target.ply, () => {
        setActiveMomentIndex(bounded);
      });
    },
    [animateToPly, keyMoments]
  );

  const prevKeyMoment = useCallback(() => {
    selectKeyMoment(clampedMomentIndex - 1);
  }, [clampedMomentIndex, selectKeyMoment]);

  const nextKeyMoment = useCallback(() => {
    selectKeyMoment(clampedMomentIndex + 1);
  }, [clampedMomentIndex, selectKeyMoment]);

  const handleExplorationMove = useCallback(
    (uci: string) => {
      const baseFen = explorationFen ?? currentFen;
      const applied = tryApplyUciMove(baseFen, uci);
      if (!applied) {
        return;
      }
      if (!explorationStartFen) {
        setExplorationStartFen(currentFen);
      }
      setExplorationMoves((previous) => [...previous, applied.uci]);
      setExplorationFen(applied.fen);
    },
    [currentFen, explorationFen, explorationStartFen]
  );

  const submitBoardMove = useCallback(
    (rawUci: string) => {
      const uci = normalizeUciMove(rawUci);
      if (!uci) {
        return;
      }
      closeBestMoveReveal();
      handleExplorationMove(uci);
    },
    [closeBestMoveReveal, handleExplorationMove]
  );

  const togglePuzzleReviewEnrollment = useCallback(
    (puzzle: StoredUserPuzzle) => {
      const ctx = reviewContextForUserPuzzle(puzzle);
      const currentlyEnrolled = Boolean(practiceService.getReviewQueueState(ctx));
      if (currentlyEnrolled) {
        practiceService.removeReview(ctx);
        setEnrolledPuzzleIds((previous) => {
          const next = new Set(previous);
          next.delete(puzzle.id);
          return next;
        });
        setRemovedPuzzleIds((previous) => {
          const next = new Set(previous);
          next.add(puzzle.id);
          return next;
        });
      } else {
        practiceService.enrollReview(ctx);
        setEnrolledPuzzleIds((previous) => {
          const next = new Set(previous);
          next.add(puzzle.id);
          return next;
        });
        setRemovedPuzzleIds((previous) => {
          const next = new Set(previous);
          next.delete(puzzle.id);
          return next;
        });
      }
    },
    [practiceService]
  );

  const enrollRecommendedPuzzlesInReview = useCallback(() => {
    if (userPuzzles.length === 0) {
      return;
    }
    const recommendedIds = selectRecommendedGamePuzzleIds(userPuzzles, {
      getUserRating: () => effectiveUserRating,
      excludedPuzzleIds: removedPuzzleIds
    });
    const enrolledIds = new Set<string>();
    for (const puzzle of userPuzzles) {
      if (!recommendedIds.has(puzzle.id)) {
        continue;
      }
      const ctx = reviewContextForUserPuzzle(puzzle);
      if (!practiceService.getReviewQueueState(ctx)) {
        practiceService.enrollReview(ctx);
      }
      enrolledIds.add(puzzle.id);
    }
    if (enrolledIds.size === 0) {
      return;
    }
    setEnrolledPuzzleIds((previous) => {
      const next = new Set(previous);
      for (const id of enrolledIds) {
        next.add(id);
      }
      return next;
    });
  }, [effectiveUserRating, practiceService, removedPuzzleIds, userPuzzles]);

  const enrollAllPuzzlesInReview = useCallback(() => {
    if (userPuzzles.length === 0) {
      return;
    }
    const enrolledIds = new Set<string>();
    for (const puzzle of userPuzzles) {
      const ctx = reviewContextForUserPuzzle(puzzle);
      if (!practiceService.getReviewQueueState(ctx)) {
        practiceService.enrollReview(ctx);
      }
      enrolledIds.add(puzzle.id);
    }
    setEnrolledPuzzleIds((previous) => {
      const next = new Set(previous);
      for (const id of enrolledIds) {
        next.add(id);
      }
      return next;
    });
  }, [practiceService, userPuzzles]);

  const toggleFreeAnalysis = useCallback(() => {
    setFreeAnalysisOpen((value) => {
      const next = !value;
      if (next) {
        setShowEngineArrows(true);
      }
      return next;
    });
  }, []);

  const toggleShowEngineArrows = useCallback(() => {
    setShowEngineArrows((value) => !value);
  }, []);

  const toggleBestMoveReveal = useCallback(async () => {
    if (bestMoveRevealed) {
      setBestMoveRevealed(false);
      return;
    }
    if (lookupRef.current || !currentPlyEval) return;
    cancelFastForward();
    closeWhyRefutation();
    clearExploration();
    if (bestMoveRevealInfo) {
      setBestMoveRevealed(true);
      return;
    }
    if (!canLookup || !engine) return;

    // A PGN with [%eval] can carry a score without a recommended move.
    const { ply } = currentPlyEval;
    const cache = getSharedFenEvalCacheForStore(store);
    const controller = new AbortController();
    lookupRef.current = controller;
    setLookupState("loading");
    try {
      const result = await resolveReviewBestMove(currentPlyEval, engine, cache, controller.signal, parsedGame);
      if (controller.signal.aborted || currentPlyRef.current !== ply) return;
      if (!result) {
        setLookupState("failed");
        return;
      }
      const { correction, move } = result;
      if (correction) {
        const latest = latestEvalsRef.current.find(item => item.ply === ply);
        if (latest?.bestMove || latest?.fenBefore !== correction.fenBefore) {
          setLookupState("idle");
          return;
        }
        if (latestStatusRef.current === "complete") {
          store.saveGamePlyEvaluations(game.id, [storedGamePlyEvalFromEvaluation(game.id, correction, true)], {
            analysisStatus: "complete",
            analysisCheckpointPly: totalPlies
          });
        } else {
          pendingVerdicts.current.set(ply, correction);
        }
        setPlyEvaluations(prev => prev.map(item => item.ply === ply ? correction : item));
        setResolvedBest(null);
        setLookupState("idle");
        return;
      }
      setResolvedBest({ ply, move });
      setLookupState("idle");
      setBestMoveRevealed(true);
    } catch {
      if (!controller.signal.aborted) setLookupState("failed");
    } finally {
      if (lookupRef.current === controller) lookupRef.current = null;
    }
  }, [
    currentPlyEval, engine, store, canLookup, game.id, totalPlies, parsedGame,
    bestMoveRevealInfo,
    bestMoveRevealed,
    cancelFastForward,
    clearExploration,
    closeWhyRefutation
  ]);

  const toggleWhyRefutation = useCallback(() => {
    if (whyOpen) {
      closeWhyRefutation();
      return;
    }
    if (!currentPlyEval || !isSuboptimalClassification(currentPlyEval.classification)) {
      return;
    }
    closeBestMoveReveal();
    clearExploration();
    whyAbortRef.current?.abort();
    const baseFen = currentPlyEval.fenAfter;
    setWhyOpen(true);
    setWhyBaseFen(baseFen);
    setWhyError(null);

    // Prefer cached opponent punishment line from extracted puzzles when legal on fenAfter.
    const matchingPuzzle = userPuzzles.find(
      (puzzle) =>
        puzzle.gamePly === currentPlyEval.ply &&
        puzzle.punishmentLine &&
        puzzle.punishmentLine.length > 0
    );
    if (matchingPuzzle?.punishmentLine) {
      const legalMoves: string[] = [];
      let probeFen = baseFen;
      for (const move of matchingPuzzle.punishmentLine) {
        const applied = tryApplyUciMove(probeFen, move);
        if (!applied) {
          break;
        }
        legalMoves.push(applied.uci);
        probeFen = applied.fen;
      }
      if (legalMoves.length > 0) {
        setWhyLoading(false);
        setWhyMoves(legalMoves);
        setWhyStep(1);
        setWhyAutoPlaying(legalMoves.length > 1);
        return;
      }
    }

    if (!engine) {
      setWhyLoading(false);
      setWhyMoves([]);
      setWhyStep(0);
      setWhyAutoPlaying(false);
      return;
    }

    const controller = new AbortController();
    whyAbortRef.current = controller;
    setWhyLoading(true);
    setWhyMoves([]);
    setWhyStep(0);
    setWhyAutoPlaying(false);

    engine
      .analyze({
        fen: baseFen,
        multiPv: 1,
        depth: freeAnalysisDepth,
        priority: "interactive",
        signal: controller.signal
      })
      .then((lines) => {
        if (controller.signal.aborted) {
          return;
        }
        const top = lines[0];
        const rawPv = top ? (top.pv.length > 0 ? top.pv : [top.move]) : [];
        const legalMoves: string[] = [];
        let probeFen = baseFen;
        for (const move of rawPv.slice(0, 8)) {
          const applied = tryApplyUciMove(probeFen, move);
          if (!applied) {
            break;
          }
          legalMoves.push(applied.uci);
          probeFen = applied.fen;
        }
        setWhyLoading(false);
        setWhyMoves(legalMoves);
        setWhyStep(legalMoves.length > 0 ? 1 : 0);
        setWhyAutoPlaying(legalMoves.length > 1);
      })
      .catch(() => {
        if (controller.signal.aborted) {
          return;
        }
        setWhyLoading(false);
        setWhyAutoPlaying(false);
        setWhyError("engine_unavailable");
      });
  }, [clearExploration, closeBestMoveReveal, closeWhyRefutation, currentPlyEval, engine, freeAnalysisDepth, userPuzzles, whyOpen]);

  const selectWhyStep = useCallback(
    (step: number) => {
      setWhyAutoPlaying(false);
      setWhyStep(Math.max(0, Math.min(whyMoves.length, step)));
    },
    [whyMoves.length]
  );

  const toggleWhyAutoPlay = useCallback(() => {
    if (whyMoves.length === 0) {
      return;
    }
    if (whyAutoPlaying) {
      setWhyAutoPlaying(false);
      return;
    }
    if (whyStep >= whyMoves.length) {
      setWhyStep(1);
      setWhyAutoPlaying(whyMoves.length > 1);
    } else {
      setWhyAutoPlaying(true);
    }
  }, [whyAutoPlaying, whyMoves.length, whyStep]);

  const stepWhyForward = useCallback(() => {
    setWhyAutoPlaying(false);
    setWhyStep((current) => Math.min(whyMoves.length, current + 1));
  }, [whyMoves.length]);

  const stepWhyBackward = useCallback(() => {
    setWhyAutoPlaying(false);
    setWhyStep((current) => Math.max(0, current - 1));
  }, []);

  const playEngineLineMove = useCallback(
    (uci: string) => {
      closeBestMoveReveal();
      handleExplorationMove(uci);
    },
    [closeBestMoveReveal, handleExplorationMove]
  );

  const returnToGameLine = useCallback(() => {
    clearExploration();
  }, [clearExploration]);

  const resumeAnalysis = useCallback(() => {
    pausedByBackgroundRef.current = false;
    if (analysisStatus === "complete") {
      setScanPhase("complete");
      return;
    }
    setScanTrigger((value) => value + 1);
  }, [analysisStatus]);

  const reanalyzeGame = useCallback(() => {
    pausedByBackgroundRef.current = false;
    if (scanAbortRef.current && !scanAbortRef.current.signal.aborted) {
      scanAbortRef.current.abort();
    }
    scanAbortRef.current = null;
    closeBestMoveReveal();
    closeWhyRefutation();
    clearExploration();
    setResolvedBest(null);
    pendingVerdicts.current.clear();
    store.resetGameAnalysis(game.id);
    latestEvalsRef.current = [];
    latestStatusRef.current = "none";
    setPlyEvaluations([]);
    setHighlights([]);
    setScanError(null);
    setAnalysisStatus("none");
    setScanPhase(engine && parsedGame && !parseError ? "scanning_pass1" : "idle");
    setScanTrigger((value) => value + 1);
  }, [clearExploration, closeBestMoveReveal, closeWhyRefutation, engine, game.id, parseError, parsedGame, store]);

  const hasNextCritical = useMemo(() => {
    return criticalPlies.some((ply) => ply > currentPly);
  }, [criticalPlies, currentPly]);

  const jumpToNextCriticalPly = useCallback(() => {
    if (criticalPlies.length === 0) {
      return;
    }
    const anchorPly = fastForwardTargetPlyRef.current ?? currentPly;
    const nextPly = criticalPlies.find((ply) => ply > anchorPly);
    if (nextPly === undefined) {
      return;
    }
    const matchingMomentIndex = keyMoments.findIndex((item) => item.ply === nextPly);
    animateToPly(nextPly, () => {
      if (matchingMomentIndex >= 0) {
        setActiveMomentIndex(matchingMomentIndex);
      }
    });
  }, [animateToPly, criticalPlies, currentPly, keyMoments]);

  const jumpToPrevCriticalPly = useCallback(() => {
    if (criticalPlies.length === 0) {
      return;
    }
    const anchorPly = fastForwardTargetPlyRef.current ?? currentPly;
    let prevPly: number | undefined;
    for (let index = criticalPlies.length - 1; index >= 0; index -= 1) {
      if (criticalPlies[index]! < anchorPly) {
        prevPly = criticalPlies[index];
        break;
      }
    }
    const targetPly = prevPly ?? criticalPlies[criticalPlies.length - 1]!;
    const matchingMomentIndex = keyMoments.findIndex((item) => item.ply === targetPly);
    animateToPly(targetPly, () => {
      if (matchingMomentIndex >= 0) {
        setActiveMomentIndex(matchingMomentIndex);
      }
    });
  }, [animateToPly, criticalPlies, currentPly, keyMoments]);

  const evalGraphPoints = useMemo(
    () => buildEvalGraphPoints(parsedGame, plyEvaluations, keyMoments),
    [keyMoments, parsedGame, plyEvaluations]
  );

  const summary = useMemo(
    () => buildGameReviewSummary(game, plyEvaluations, userPuzzles),
    [game, plyEvaluations, userPuzzles]
  );

  return {
    game,
    parsedGame,
    parseError,
    analysisStatus,
    scanPhase,
    scanProgress: {
      completedPlies: plyEvaluations.length,
      totalPlies
    },
    scanError,
    plyEvaluations,
    evalByPly,
    evalGraphPoints,
    currentPly,
    currentPlyEval,
    currentFen,
    currentScore,
    currentWhiteWinPercent,
    currentLastMoveUci,
    criticalPlies,
    hasNextCritical,
    flipped,
    keyMoments,
    activeMomentIndex: clampedMomentIndex,
    activeMoment,
    boardArrows,
    userPuzzles,
    enrolledPuzzleIds,
    removedPuzzleIds,
    effectiveUserRating,
    summary,
    freeAnalysisOpen,
    freeAnalysisLoading,
    freeAnalysisLines,
    freeAnalysisError,
    showEngineArrows,
    bestMoveRevealed: isBestMoveRevealActive,
    canRevealBestMove,
    lookupState,
    revealedBestMoveSan,
    whyOpen,
    whyLoading,
    whyBaseFen,
    whyMoves,
    whyStep,
    whyAutoPlaying,
    whyError,
    isExploringOffLine,
    explorationPliesCount: explorationMoves.length,
    isFastForwarding,
    selectPly,
    stepFirst,
    stepPrev,
    stepNext,
    stepLast,
    jumpToPrevCriticalPly,
    jumpToNextCriticalPly,
    toggleFlip,
    selectKeyMoment,
    prevKeyMoment,
    nextKeyMoment,
    submitBoardMove,
    togglePuzzleReviewEnrollment,
    enrollRecommendedPuzzlesInReview,
    enrollAllPuzzlesInReview,
    toggleFreeAnalysis,
    toggleShowEngineArrows,
    toggleBestMoveReveal,
    closeBestMoveReveal,
    toggleWhyRefutation,
    closeWhyRefutation,
    selectWhyStep,
    toggleWhyAutoPlay,
    stepWhyBackward,
    stepWhyForward,
    playEngineLineMove,
    returnToGameLine,
    resumeAnalysis,
    reanalyzeGame
  };
}
