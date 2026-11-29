import { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeSubtreeFindingSummary,
  type ColorRepertoireAnalysis,
  type OpeningRepertoireTree,
  type RepertoireColor,
  type RepertoireFinding
} from "../../../../../packages/core/src/index.ts";
import { userPuzzleReviewContextFor } from "../../../../../packages/storage/src/game-review-store.ts";
import {
  buildContrastiveSiblingDuelFromFinding,
  buildOpeningPuzzleFromFinding,
  extractCompanionOpeningPuzzleIds,
  openingPuzzleIdFor,
  removableCompanionOpeningPuzzleIds,
  withCompanionOpeningPuzzleIds,
  type StoredOpeningNodeEval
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

export function isOpeningFindingEnrolledInReview(
  service: PracticeService,
  target: RepertoireFinding
): boolean {
  if (!target.bestUci) {
    return false;
  }
  const { id, puzzleKind } = openingPuzzleIdentityFor(target);
  const existing = service.getOpeningPuzzle(id);
  if (!existing) {
    return false;
  }
  return Boolean(service.getReviewQueueState(userPuzzleReviewContextFor({ id, puzzleKind })));
}

export interface SaveOpeningPuzzlesParams {
  service: PracticeService;
  finding: RepertoireFinding;
  tree: OpeningRepertoireTree;
  analysis: ColorRepertoireAnalysis;
  evalByFen: ReadonlyMap<string, StoredOpeningNodeEval>;
  estimatedRating: number;
  nowIso: string;
  recordCompanionForReview?: boolean;
}

export function saveOpeningPuzzlesForFinding({
  service,
  finding,
  tree,
  analysis,
  evalByFen,
  estimatedRating,
  nowIso,
  recordCompanionForReview = false
}: SaveOpeningPuzzlesParams): { primaryId: string; siblingId: string | null } | null {
  if (!finding.bestUci) {
    return null;
  }
  const { id } = openingPuzzleIdentityFor(finding);
  const existing = service.getOpeningPuzzle(id);
  const existingCompanionIds = existing
    ? extractCompanionOpeningPuzzleIds(existing.themes)
    : [];
  const matchingDrillAction = analysis.reinforcementActions.find(
    (action) => action.kind === "short_line_drill" && action.sourceFindingId === finding.id
  );
  const draft = buildOpeningPuzzleFromFinding({
    finding,
    tree,
    estimatedRating,
    nowIso,
    ...(existing ? { existingCreatedAt: existing.createdAt } : {}),
    ...(matchingDrillAction?.expectedOpponentReplies
      ? { expectedOpponentReplies: matchingDrillAction.expectedOpponentReplies }
      : {}),
    evalByFen
  });
  if (!draft) {
    return null;
  }
  let siblingId: string | null = null;
  const siblingDraft = buildContrastiveSiblingDuelFromFinding({
    finding,
    tree,
    evalByFen,
    estimatedRating,
    nowIso
  });
  if (siblingDraft) {
    const existingSibling = service.getOpeningPuzzle(siblingDraft.id);
    const savedSibling = service.upsertOpeningPuzzle({
      ...siblingDraft,
      ...(existingSibling ? { createdAt: existingSibling.createdAt } : {})
    });
    siblingId = savedSibling.id;
  }
  const persistedCompanionIds = recordCompanionForReview
    ? siblingId
      ? [...existingCompanionIds, siblingId]
      : existingCompanionIds
    : existingCompanionIds;
  const savedPrimary = service.upsertOpeningPuzzle({
    ...draft,
    themes: withCompanionOpeningPuzzleIds(draft.themes, persistedCompanionIds)
  });
  return { primaryId: savedPrimary.id, siblingId };
}

export interface ToggleOpeningFindingReviewParams {
  service: PracticeService;
  finding: RepertoireFinding;
  tree: OpeningRepertoireTree;
  analysis: ColorRepertoireAnalysis;
  evalByFen: ReadonlyMap<string, StoredOpeningNodeEval>;
  estimatedRating: number;
  nowIso: string;
}

export function toggleOpeningFindingReview({
  service,
  finding,
  tree,
  analysis,
  evalByFen,
  estimatedRating,
  nowIso
}: ToggleOpeningFindingReviewParams): "enrolled" | "removed" | "noop" {
  if (!finding.bestUci) {
    return "noop";
  }
  const { id, puzzleKind } = openingPuzzleIdentityFor(finding);
  const ctx = userPuzzleReviewContextFor({ id, puzzleKind });
  const existing = service.getOpeningPuzzle(id);
  if (existing && service.getReviewQueueState(ctx)) {
    service.removeReview(ctx);
    const removableCompanions = removableCompanionOpeningPuzzleIds({
      removedPrimaryId: existing.id,
      allOpeningPuzzles: service.listOpeningPuzzles(),
      isEnrolled: (otherId, otherKind) =>
        Boolean(
          service.getReviewQueueState(
            userPuzzleReviewContextFor({ id: otherId, puzzleKind: otherKind })
          )
        )
    });
    for (const companionId of removableCompanions) {
      service.removeReview(
        userPuzzleReviewContextFor({
          id: companionId,
          puzzleKind: "arrow_duel"
        })
      );
    }
    service.upsertOpeningPuzzle({
      ...existing,
      themes: withCompanionOpeningPuzzleIds(existing.themes, []),
      updatedAt: nowIso
    });
    return "removed";
  }

  const saved = saveOpeningPuzzlesForFinding({
    service,
    finding,
    tree,
    analysis,
    evalByFen,
    estimatedRating,
    nowIso,
    recordCompanionForReview: true
  });
  if (!saved) {
    return "noop";
  }
  service.enrollReview(userPuzzleReviewContextFor({ id: saved.primaryId, puzzleKind }));
  if (saved.siblingId) {
    service.enrollReview(
      userPuzzleReviewContextFor({
        id: saved.siblingId,
        puzzleKind: "arrow_duel"
      })
    );
  }
  return "enrolled";
}

export interface UseOpeningRepertoireControllerParams {
  service: PracticeService;
  isGamesTab: boolean;
  currentTimeMs: () => number;
  onReviewMutated: () => void;
  /** When true, skip synchronous persistent SQLite snapshot serialization during active scans. */
  deferPersistentSnapshotRef?: { current: boolean };
}

export function useOpeningRepertoireController({
  service,
  isGamesTab,
  currentTimeMs,
  onReviewMutated,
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
      return;
    }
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
        }
      })
      .catch(() => {
        // Aborted when leaving Openings or changing cohort filter mid-build.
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
    openingRevision,
    openingSnapshotKey,
    openingsActive,
    service
  ]);

  const openingCachedEvals = useMemo<ReadonlyMap<string, StoredOpeningNodeEval>>(() => {
    void openingRevision;
    if (!openingInspectorOpen) {
      return new Map();
    }
    return service.getOpeningNodeEvalsMap();
  }, [openingInspectorOpen, openingRevision, service]);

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
        label: `vs ${opp || "?"} · ${dateStr}`,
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

  const isFindingInReview = useCallback(
    (target: RepertoireFinding) => isOpeningFindingEnrolledInReview(service, target),
    [service]
  );

  const savePuzzlesForActiveNode = useCallback(
    (target: RepertoireFinding, options?: { recordCompanionForReview?: boolean }) => {
      if (!activeOpeningTree || !activeOpeningAnalysis || !openingSnapshot) {
        return null;
      }
      return saveOpeningPuzzlesForFinding({
        service,
        finding: target,
        tree: activeOpeningTree,
        analysis: activeOpeningAnalysis,
        evalByFen: openingCachedEvals,
        estimatedRating: openingSnapshot.estimatedUserRating,
        nowIso: new Date(currentTimeMs()).toISOString(),
        ...(options?.recordCompanionForReview !== undefined
          ? { recordCompanionForReview: options.recordCompanionForReview }
          : {})
      });
    },
    [
      activeOpeningAnalysis,
      activeOpeningTree,
      currentTimeMs,
      openingCachedEvals,
      openingSnapshot,
      service
    ]
  );

  const toggleActiveFindingReview = useCallback(
    (target: RepertoireFinding) => {
      if (!activeOpeningTree || !activeOpeningAnalysis || !openingSnapshot) {
        return;
      }
      const outcome = toggleOpeningFindingReview({
        service,
        finding: target,
        tree: activeOpeningTree,
        analysis: activeOpeningAnalysis,
        evalByFen: openingCachedEvals,
        estimatedRating: openingSnapshot.estimatedUserRating,
        nowIso: new Date(currentTimeMs()).toISOString()
      });
      if (outcome !== "noop") {
        onReviewMutated();
      }
    },
    [
      activeOpeningAnalysis,
      activeOpeningTree,
      currentTimeMs,
      onReviewMutated,
      openingCachedEvals,
      openingSnapshot,
      service
    ]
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
    isFindingInReview,
    openOpeningNode,
    openingCachedEvals,
    openingColor,
    openingsHubUiState,
    openingInspectorOpen,
    openingLoadProgress,
    openingSnapshot,
    openingSnapshotLoading,
    persistOpeningSnapshotNow,
    resolveOpeningSourceGame,
    savePuzzlesForActiveNode,
    setGamesHubView,
    setOpeningColor,
    setOpeningsHubUiState,
    toggleActiveFindingReview
  };
}
