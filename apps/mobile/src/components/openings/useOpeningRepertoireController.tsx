import { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeSubtreeFindingSummary,
  type ColorRepertoireAnalysis,
  type OpeningRepertoireTree,
  type OpeningTriageStatus,
  type RepertoireColor,
  type RepertoireFinding
} from "../../../../../packages/core/src/index.ts";
import {
  userPuzzleReviewContextFor,
  type StoredUserPuzzle
} from "../../../../../packages/storage/src/game-review-store.ts";
import {
  openingPuzzleIdFor,
  type StoredOpeningNodeEval,
  type StoredOpeningTriageDecision
} from "../../../../../packages/storage/src/opening-repertoire-store.ts";
import type {
  OpeningRepertoireBuildProgress,
  OpeningRepertoireCohortFilter,
  OpeningRepertoireSnapshot,
  PracticeService
} from "../../../../../packages/storage/src/practice-service.ts";
import { useTranslation } from "../../i18n/index.ts";
import type { GamesHubView } from "../games/GamesHubScreen.tsx";
import type { OpeningSourceGameMeta } from "./OpeningNodeScreen.tsx";
import type { OpeningNodeSelection, OpeningsHubUiState } from "./OpeningsHubView.tsx";

export interface OpeningPuzzleIdentity {
  id: string;
  isDuel: boolean;
  puzzleKind: "arrow_duel" | "line";
}

export function openingPuzzleIdentityFor(target: RepertoireFinding): OpeningPuzzleIdentity {
  const isDuel = Boolean(
    target.quadrant === "active_leak" &&
      target.playedUci &&
      target.bestUci &&
      target.playedUci !== target.bestUci
  );
  const puzzleKind = isDuel ? ("arrow_duel" as const) : ("line" as const);
  const id = openingPuzzleIdFor({
    color: target.color,
    fenKey: target.fenKey,
    ...(target.playedUci ? { playedUci: target.playedUci } : {}),
    ...(target.bestUci ? { bestUci: target.bestUci } : {}),
    puzzleKind
  });
  return { id, isDuel, puzzleKind };
}

export function resolveOpeningFindingGamePuzzle(
  service: PracticeService,
  target: RepertoireFinding
): StoredUserPuzzle | undefined {
  return service.findGamePuzzleForOpeningNode({
    color: target.color,
    fenKey: target.fenKey,
    ...(target.playedUci ? { playedUci: target.playedUci } : {})
  });
}

export function isOpeningFindingEnrolledInReview(
  service: PracticeService,
  target: RepertoireFinding
): boolean {
  const matched = resolveOpeningFindingGamePuzzle(service, target);
  if (!matched) {
    return false;
  }
  return Boolean(service.getReviewQueueState(userPuzzleReviewContextFor(matched)));
}

export interface SaveOpeningPuzzlesParams {
  service: PracticeService;
  finding: RepertoireFinding;
  tree?: OpeningRepertoireTree;
  analysis?: ColorRepertoireAnalysis;
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
  estimatedRating?: number;
  nowIso?: string;
  recordCompanionForReview?: boolean;
}

/**
 * Resolves the ordinary game-extracted puzzle (`user_puzzles` from `extractor.ts`)
 * corresponding to an opening finding. Never synthesizes a separate `ug_op_*` puzzle.
 */
export function saveOpeningPuzzlesForFinding({
  service,
  finding
}: SaveOpeningPuzzlesParams): { primaryId: string; siblingId: string | null } | null {
  const matched = resolveOpeningFindingGamePuzzle(service, finding);
  if (!matched) {
    return null;
  }
  return { primaryId: matched.id, siblingId: null };
}

export interface ToggleOpeningFindingReviewParams {
  service: PracticeService;
  finding: RepertoireFinding;
  tree?: OpeningRepertoireTree;
  analysis?: ColorRepertoireAnalysis;
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
  estimatedRating?: number;
  nowIso?: string;
}

export function toggleOpeningFindingReview({
  service,
  finding
}: ToggleOpeningFindingReviewParams): "enrolled" | "removed" | "noop" {
  const matched = resolveOpeningFindingGamePuzzle(service, finding);
  if (!matched) {
    return "noop";
  }
  const ctx = userPuzzleReviewContextFor(matched);
  if (service.getReviewQueueState(ctx)) {
    service.removeReview(ctx);
    return "removed";
  }
  service.enrollReview(ctx);
  return "enrolled";
}

export interface UseOpeningRepertoireControllerParams {
  service: PracticeService;
  isGamesTab: boolean;
  currentTimeMs: () => number;
  onReviewMutated: () => void;
  onSyncOpportunity?: (reason: string) => void;
  /** When true, skip synchronous persistent SQLite snapshot serialization during active scans. */
  deferPersistentSnapshotRef?: { current: boolean };
}

export function useOpeningRepertoireController({
  service,
  isGamesTab,
  currentTimeMs: _currentTimeMs,
  onReviewMutated,
  onSyncOpportunity,
  deferPersistentSnapshotRef
}: UseOpeningRepertoireControllerParams) {
  const { t } = useTranslation();
  const [activeOpeningNode, setActiveOpeningNode] = useState<OpeningNodeSelection | null>(null);
  const [gamesHubView, setGamesHubView] = useState<GamesHubView>("games");
  const [openingColor, setOpeningColor] = useState<RepertoireColor>("w");
  const [openingsHubUiState, setOpeningsHubUiState] = useState<OpeningsHubUiState>({
    watchlistOpen: false,
    resolvedOpen: false,
    showAllLeaks: false,
    showAllBlindSpots: false
  });
  const [openingCohortFilter, setOpeningCohortFilter] = useState<OpeningRepertoireCohortFilter>({
    excludeBotGames: true
  });
  const [openingRevision, setOpeningRevision] = useState(0);
  const openingCohortKey = useMemo(
    () => JSON.stringify(openingCohortFilter),
    [openingCohortFilter]
  );
  const openingSnapshotKey = `${openingRevision}:${openingCohortKey}`;
  const [asyncOpeningEntry, setAsyncOpeningEntry] = useState<{
    key: string;
    cohortKey: string;
    snapshot: OpeningRepertoireSnapshot;
  } | null>(null);
  const [openingLoadProgress, setOpeningLoadProgress] =
    useState<OpeningRepertoireBuildProgress | null>(null);
  const [openingLoadError, setOpeningLoadError] = useState<string | null>(null);
  const [openingLoadRetryToken, setOpeningLoadRetryToken] = useState(0);

  const openingInspectorOpen = activeOpeningNode !== null;
  const openingsActive = isGamesTab && (gamesHubView === "openings" || openingInspectorOpen);

  // Pure O(1) RAM-only peek during render (ZERO SQLite reads or JSON.parse on render!) so
  // switching to Openings commits the SegmentedControl highlight & spinner on the very first frame.
  const cachedOpeningSnapshot = useMemo(() => {
    void openingRevision;
    if (!openingsActive) {
      return null;
    }
    return service.peekInMemoryOpeningRepertoireSnapshot(openingCohortFilter);
  }, [openingCohortFilter, openingRevision, openingsActive, service]);

  const exactAsyncSnapshot =
    asyncOpeningEntry?.key === openingSnapshotKey ? asyncOpeningEntry.snapshot : null;
  // Keep displaying the latest snapshot for the same cohort filter while `openingRevision`
  // refreshes asynchronously (stale-while-revalidate) so incremental analysis progress never
  // flashes the loading spinner or drops `openingSnapshot` to null.
  const sameCohortAsyncSnapshot =
    asyncOpeningEntry?.cohortKey === openingCohortKey ? asyncOpeningEntry.snapshot : null;
  const openingSnapshot = openingsActive
    ? exactAsyncSnapshot &&
      (!cachedOpeningSnapshot ||
        (cachedOpeningSnapshot.treesLoaded === false && exactAsyncSnapshot.treesLoaded !== false))
      ? exactAsyncSnapshot
      : (cachedOpeningSnapshot ?? sameCohortAsyncSnapshot)
    : null;
  const openingSnapshotLoading =
    openingsActive &&
    openingLoadError === null &&
    (openingSnapshot === null || (openingInspectorOpen && openingSnapshot.treesLoaded === false));

  // Warm the WeakMap subtree summary + eval map only when full trees are already hydrated in RAM.
  useEffect(() => {
    if (
      !openingsActive ||
      !openingSnapshot ||
      openingSnapshot.treesLoaded === false ||
      openingInspectorOpen
    ) {
      return;
    }
    const timer = setTimeout(() => {
      service.getOpeningNodeEvalsMap();
      computeSubtreeFindingSummary(openingSnapshot.trees.white, openingSnapshot.analysis.white);
      computeSubtreeFindingSummary(openingSnapshot.trees.black, openingSnapshot.analysis.black);
    }, 100);
    return () => {
      clearTimeout(timer);
    };
  }, [openingInspectorOpen, openingSnapshot, openingsActive, service]);

  useEffect(() => {
    if (!openingsActive) {
      setAsyncOpeningEntry(null);
      setOpeningLoadProgress(null);
      setOpeningLoadError(null);
      return;
    }
    setOpeningLoadError(null);
    const requireFullTrees = openingInspectorOpen;
    if (cachedOpeningSnapshot && (!requireFullTrees || cachedOpeningSnapshot.treesLoaded !== false)) {
      setAsyncOpeningEntry({
        key: openingSnapshotKey,
        cohortKey: openingCohortKey,
        snapshot: cachedOpeningSnapshot
      });
      setOpeningLoadProgress(null);
      return;
    }
    const controller = new AbortController();
    void service
      .getOpeningRepertoireSnapshotAsync(
        openingCohortFilter,
        undefined,
        13,
        controller.signal,
        (progress) => {
          if (!controller.signal.aborted) {
            setOpeningLoadProgress(progress);
          }
        },
        !(deferPersistentSnapshotRef?.current ?? false),
        { requireFullTrees }
      )
      .then((built) => {
        if (!controller.signal.aborted) {
          setAsyncOpeningEntry({
            key: openingSnapshotKey,
            cohortKey: openingCohortKey,
            snapshot: built
          });
          setOpeningLoadProgress(null);
          setOpeningLoadError(null);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setOpeningLoadProgress(null);
        setOpeningLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      controller.abort();
    };
  }, [
    cachedOpeningSnapshot,
    deferPersistentSnapshotRef,
    openingCohortFilter,
    openingCohortKey,
    openingInspectorOpen,
    openingLoadRetryToken,
    openingRevision,
    openingSnapshotKey,
    openingsActive,
    service
  ]);

  const retryOpeningLoad = useCallback(() => {
    setOpeningLoadError(null);
    setOpeningLoadRetryToken((n) => n + 1);
  }, []);

  const openingCachedEvals = useMemo<ReadonlyMap<string, StoredOpeningNodeEval>>(() => {
    void openingRevision;
    if (!openingInspectorOpen) {
      return new Map();
    }
    return service.getOpeningNodeEvalsMap();
  }, [openingInspectorOpen, openingRevision, service]);

  // Pure O(1) RAM-only triage access: loaded asynchronously with `openingSnapshot` (or peeked from
  // RAM cache if already warm), ensuring ZERO synchronous SQLite queries during React render.
  const openingTriageDecisions = useMemo<readonly StoredOpeningTriageDecision[]>(() => {
    void openingRevision;
    if (!openingsActive) {
      return [];
    }
    return openingSnapshot?.triageDecisions ?? service.peekInMemoryOpeningTriageDecisions() ?? [];
  }, [openingRevision, openingSnapshot, openingsActive, service]);

  const handleTriageOpeningFinding = useCallback(
    (params: {
      color: RepertoireColor;
      fenKey: string;
      moveUci?: string;
      status: OpeningTriageStatus;
    }) => {
      const outcome = service.setOpeningTriageDecision(
        params,
        new Date(_currentTimeMs()).toISOString()
      );
      setOpeningRevision((r) => r + 1);
      if (outcome.unenrolledPuzzleIds.length > 0) {
        onReviewMutated();
      }
      onSyncOpportunity?.("opening_triage");
    },
    [_currentTimeMs, onReviewMutated, onSyncOpportunity, service]
  );

  const bumpOpeningRevision = useCallback(() => {
    setOpeningRevision((r) => r + 1);
  }, []);

  const persistOpeningSnapshotNow = useCallback(() => {
    service.persistCachedOpeningRepertoireSnapshot(openingCohortFilter);
  }, [openingCohortFilter, service]);

  const handleOpeningCohortFilterChange = useCallback((next: OpeningRepertoireCohortFilter) => {
    setOpeningCohortFilter((prev) => {
      const same =
        prev.platform === next.platform &&
        prev.username === next.username &&
        prev.timeClass === next.timeClass &&
        prev.excludeBotGames === next.excludeBotGames &&
        (prev.timeClasses?.join(",") ?? "") === (next.timeClasses?.join(",") ?? "");
      return same ? prev : next;
    });
  }, []);

  const openOpeningNode = useCallback((selection: OpeningNodeSelection) => {
    setOpeningColor(selection.color);
    setActiveOpeningNode(selection);
  }, []);

  const closeOpeningInspector = useCallback(() => {
    setActiveOpeningNode(null);
  }, []);

  const handleOpeningNodeChange = useCallback(
    (fenKey: string, nextFinding?: RepertoireFinding) => {
      setActiveOpeningNode((prev) => {
        if (!prev || prev.fenKey === fenKey) {
          return prev;
        }
        return {
          color: prev.color,
          fenKey,
          ...(nextFinding ? { finding: nextFinding } : {})
        };
      });
    },
    []
  );

  const resolveOpeningSourceGame = useCallback(
    (gameId: string): OpeningSourceGameMeta | undefined => {
      const game = service.getImportedGame(gameId);
      if (!game) return undefined;
      const opp = game.userColor === "w" ? game.black.username : game.white.username;
      const dateStr = game.playedAt.slice(0, 10);
      const result =
        game.winner === "none"
          ? t("games.result.draw")
          : game.winner === game.userColor
            ? t("games.result.win")
            : t("games.result.loss");
      return {
        label: `${opp || "?"} · ${dateStr}`,
        result
      };
    },
    [service, t]
  );

  const activeOpeningTree = useMemo(() => {
    if (!activeOpeningNode || !openingSnapshot || openingSnapshot.treesLoaded === false) {
      return null;
    }
    return activeOpeningNode.color === "w"
      ? openingSnapshot.trees.white
      : openingSnapshot.trees.black;
  }, [activeOpeningNode, openingSnapshot]);

  const activeOpeningAnalysis = useMemo(() => {
    if (!activeOpeningNode || !openingSnapshot) return null;
    return activeOpeningNode.color === "w"
      ? openingSnapshot.analysis.white
      : openingSnapshot.analysis.black;
  }, [activeOpeningNode, openingSnapshot]);

  const resolveGamePuzzleForFinding = useCallback(
    (target: RepertoireFinding) => resolveOpeningFindingGamePuzzle(service, target),
    [service]
  );

  const isFindingInReview = useCallback(
    (target: RepertoireFinding) => isOpeningFindingEnrolledInReview(service, target),
    [service]
  );

  const savePuzzlesForActiveNode = useCallback(
    (target: RepertoireFinding) =>
      saveOpeningPuzzlesForFinding({
        service,
        finding: target
      }),
    [service]
  );

  const toggleActiveFindingReview = useCallback(
    (target: RepertoireFinding) => {
      const outcome = toggleOpeningFindingReview({
        service,
        finding: target
      });
      if (outcome !== "noop") {
        onReviewMutated();
      }
    },
    [onReviewMutated, service]
  );

  return {
    activeOpeningAnalysis,
    activeOpeningNode,
    activeOpeningTree,
    bumpOpeningRevision,
    closeOpeningInspector,
    gamesHubView,
    handleOpeningCohortFilterChange,
    handleOpeningNodeChange,
    handleTriageOpeningFinding,
    isFindingInReview,
    openOpeningNode,
    openingCachedEvals,
    openingColor,
    openingsHubUiState,
    openingInspectorOpen,
    openingLoadError,
    openingLoadProgress,
    openingSnapshot,
    openingSnapshotLoading,
    openingTriageDecisions,
    persistOpeningSnapshotNow,
    resolveGamePuzzleForFinding,
    resolveOpeningSourceGame,
    retryOpeningLoad,
    savePuzzlesForActiveNode,
    setGamesHubView,
    setOpeningColor,
    setOpeningsHubUiState,
    toggleActiveFindingReview
  };
}
