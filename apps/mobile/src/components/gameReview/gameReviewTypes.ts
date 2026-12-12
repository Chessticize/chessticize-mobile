import type React from "react";
import type { MoveResult } from "react-native-chessboard";
import type {
  AnalysisScore,
  EngineAnalysisLine,
  EngineSearchRequest,
  GameHighlightMoment,
  GamePlyEvaluation,
  GameReviewEngine,
  MoveClassification,
  ParsedGame,
  PuzzleExtractionEngine
} from "../../../../../packages/core/src/index.ts";
import type {
  GameAnalysisStatus,
  GameReviewStore,
  StoredImportedGame,
  StoredUserPuzzle
} from "../../../../../packages/storage/src/game-review-store.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";

export interface GameReviewLiveEngine extends GameReviewEngine, PuzzleExtractionEngine {
  analyze(request: EngineSearchRequest): Promise<EngineAnalysisLine[]>;
}

export type GameReviewScanPhase =
  | "idle"
  | "scanning_pass1"
  | "extracting_pass2"
  | "complete"
  | "paused"
  | "error";

export type GameReviewBoardProps = {
  boardSize?: number;
  colors?: Record<string, string | undefined>;
  fen: string;
  flipped?: boolean;
  gestureEnabled?: boolean;
  onMove?: (result: MoveResult) => void;
  spriteSource?: unknown;
  squareHighlights?: ReadonlyArray<{ square: string; color: string }>;
  withLetters?: boolean;
  withNumbers?: boolean;
};

export type GameReviewBoardComponent = React.ComponentType<GameReviewBoardProps>;

export type KeyMomentPuzzleItem = {
  id: string;
  kind: "puzzle";
  ply: number;
  moveNumber: number;
  puzzle: StoredUserPuzzle;
  playedMoveUci?: string;
  playedMoveSan?: string;
  bestMoveUci?: string;
  bestMoveSan?: string;
  bestEvalLabel?: string;
  playedEvalLabel?: string;
  escapedPunishment: boolean;
  decisionFen: string;
};

export type KeyMomentHighlightItem = {
  id: string;
  kind: "highlight";
  ply: number;
  moveNumber: number;
  highlight: GameHighlightMoment;
  fenBefore: string;
  fenAfter: string;
};

export type KeyMomentSwingItem = {
  id: string;
  kind: "swing";
  ply: number;
  moveNumber: number;
  color: "w" | "b";
  classification: MoveClassification;
  playedMoveUci: string;
  playedMoveSan: string;
  bestMoveUci?: string;
  bestMoveSan?: string;
  evalAfterLabel: string;
  fenBefore: string;
  fenAfter: string;
};

export type KeyMomentItem = KeyMomentPuzzleItem | KeyMomentHighlightItem | KeyMomentSwingItem;

export type GameReviewBoardArrow = {
  move: string;
  role: "candidate" | "best" | "blunder" | "engine" | "highlight";
  selected?: boolean;
};

export type SideClassificationCounts = {
  accuracy: number;
  best: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
  missedWin: number;
};

export type GameReviewSummaryData = {
  white: SideClassificationCounts;
  black: SideClassificationCounts;
  userColor: "w" | "b";
  puzzles: StoredUserPuzzle[];
};

export type GameReviewEvalGraphPoint = {
  ply: number;
  moveNumber: number;
  color?: "w" | "b";
  san?: string;
  whiteWinPercent: number;
  score: AnalysisScore;
  classification?: MoveClassification;
  isHighlight?: boolean;
  isKeyMoment?: boolean;
};

export interface UseGameReviewControllerParams {
  game: StoredImportedGame;
  store: GameReviewStore;
  practiceService: PracticeService;
  engine?: GameReviewLiveEngine | null;
  initialHighlights?: readonly GameHighlightMoment[];
  initialPly?: number;
  initialFreeAnalysisOpen?: boolean;
  pass1Depth?: number;
  pass1Nodes?: number;
  freeAnalysisDepth?: number;
  checkpointIntervalPlies?: number;
  animateKeyMomentJump?: boolean;
}

export interface GameReviewController {
  game: StoredImportedGame;
  parsedGame: ParsedGame | null;
  parseError: string | null;
  analysisStatus: GameAnalysisStatus;
  scanPhase: GameReviewScanPhase;
  scanProgress: { completedPlies: number; totalPlies: number };
  scanError: string | null;
  plyEvaluations: GamePlyEvaluation[];
  evalByPly: ReadonlyMap<number, GamePlyEvaluation>;
  evalGraphPoints: GameReviewEvalGraphPoint[];
  currentPly: number;
  currentPlyEval: GamePlyEvaluation | null;
  currentFen: string;
  currentScore: AnalysisScore;
  currentWhiteWinPercent: number;
  currentLastMoveUci: string | null;
  criticalPlies: number[];
  hasNextCritical: boolean;
  flipped: boolean;
  keyMoments: KeyMomentItem[];
  activeMomentIndex: number;
  activeMoment: KeyMomentItem | null;
  boardArrows: GameReviewBoardArrow[];
  userPuzzles: StoredUserPuzzle[];
  enrolledPuzzleIds: ReadonlySet<string>;
  removedPuzzleIds: ReadonlySet<string>;
  effectiveUserRating: number | undefined;
  summary: GameReviewSummaryData;
  freeAnalysisOpen: boolean;
  freeAnalysisLoading: boolean;
  freeAnalysisLines: EngineAnalysisLine[];
  freeAnalysisError: string | null;
  showEngineArrows: boolean;
  bestMoveRevealed: boolean;
  canRevealBestMove: boolean;
  lookupState: "idle" | "loading" | "failed";
  revealedBestMoveSan: string | null;
  whyOpen: boolean;
  whyLoading: boolean;
  whyBaseFen: string | null;
  whyMoves: string[];
  whyStep: number;
  whyAutoPlaying: boolean;
  whyError: string | null;
  isExploringOffLine: boolean;
  explorationPliesCount: number;
  isFastForwarding: boolean;
  selectPly: (ply: number) => void;
  stepFirst: () => void;
  stepPrev: () => void;
  stepNext: () => void;
  stepLast: () => void;
  jumpToPrevCriticalPly: () => void;
  jumpToNextCriticalPly: () => void;
  toggleFlip: () => void;
  selectKeyMoment: (index: number) => void;
  prevKeyMoment: () => void;
  nextKeyMoment: () => void;
  submitBoardMove: (uci: string) => void;
  togglePuzzleReviewEnrollment: (puzzle: StoredUserPuzzle) => void;
  enrollRecommendedPuzzlesInReview: () => void;
  enrollAllPuzzlesInReview: () => void;
  toggleFreeAnalysis: () => void;
  toggleShowEngineArrows: () => void;
  toggleBestMoveReveal: () => void;
  closeBestMoveReveal: () => void;
  toggleWhyRefutation: () => void;
  closeWhyRefutation: () => void;
  selectWhyStep: (step: number) => void;
  toggleWhyAutoPlay: () => void;
  stepWhyBackward: () => void;
  stepWhyForward: () => void;
  playEngineLineMove: (uci: string) => void;
  returnToGameLine: () => void;
  resumeAnalysis: () => void;
  reanalyzeGame: () => void;
}
