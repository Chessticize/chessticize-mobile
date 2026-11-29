  const [gamesImportModalOpen, setGamesImportModalOpen] = useState(false);
  const gamesHubViewRef = useRef<"games" | "puzzles">("games");
  const [activeGameReviewId, setActiveGameReviewId] = useState<string | null>(
    initialGameReview?.gameId ?? null
  );
  const [activeGameReviewInitialPly, setActiveGameReviewInitialPly] = useState<number | null>(
    initialGameReview?.initialPly ?? null
  );
  const [gamePracticeEntries, setGamePracticeEntries] = useState<ReviewEntry[]>([]);
  const [gamePracticeInitialIndex, setGamePracticeInitialIndex] = useState<number>(0);
  const gamePracticeReturnTabRef = useRef<Tab>("games");
  const gameReviewArbiterRef = useRef<UciEngineArbiter | null>(null);
  useEffect(() => {
    return () => {
      gameReviewArbiterRef.current?.terminate();
      gameReviewArbiterRef.current = null;
    };
  }, []);
  const getSharedGameReviewArbiter = useCallback((): UciEngineArbiter | null => {
    if (gameReviewArbiterRef.current) {
      return gameReviewArbiterRef.current;
    }
    const transport = stockfish.createTransport();
    if (!transport) {
      return null;
    }
    gameReviewArbiterRef.current = new UciEngineArbiter(transport);
    return gameReviewArbiterRef.current;
  }, [stockfish]);
  const activeReviewGame = useMemo(
    () => (tab === "games" && activeGameReviewId !== null
      ? service.getImportedGame(activeGameReviewId) ?? null
      : null),
    [activeGameReviewId, service, tab]
  );
  function startMyGamePuzzlesSessionForOptions(
    options?: MyGamePuzzlesLaunchOptions
  ): void {
    setError(null);
    const kindFilter =
      options?.mode === "arrow_duel"
        ? "arrow_duel"
        : options?.mode === "standard"
          ? "line"
          : undefined;
    const rawStoredPuzzles = service.listUserPuzzles({
      ...(kindFilter ? { puzzleKind: kindFilter } : {}),
      ...(options?.gameId ? { gameId: options.gameId } : {}),
      ...(options?.timeClass ? { timeClass: options.timeClass } : {}),
      ...(options?.themes && options.themes.length > 0 ? { themes: options.themes } : {})
    });
    let orderedPuzzles = rawStoredPuzzles;
    if (options?.puzzleIds && options.puzzleIds.length > 0) {
      const byId = new Map(rawStoredPuzzles.map((puzzle) => [puzzle.id, puzzle]));
      orderedPuzzles = options.puzzleIds
        .map((id) => byId.get(id))
        .filter((item): item is (typeof rawStoredPuzzles)[number] => item !== undefined);
    } else {
      const gameOrder = new Map<string, number>();
      service.listImportedGames().forEach((g, idx) => gameOrder.set(g.id, idx));
      orderedPuzzles = [...rawStoredPuzzles].sort((left, right) => {
        const lOrder = gameOrder.get(left.gameId) ?? Number.MAX_SAFE_INTEGER;
        const rOrder = gameOrder.get(right.gameId) ?? Number.MAX_SAFE_INTEGER;
        if (lOrder !== rOrder) {
          return lOrder - rOrder;
        }
        return left.gamePly - right.gamePly || left.id.localeCompare(right.id);
      });
    }
    if (orderedPuzzles.length === 0) {
      return;
    }
    const entries = orderedPuzzles.map((stored) => {
      const mode: "standard" | "arrow_duel" =
        stored.puzzleKind === "arrow_duel" ? "arrow_duel" : "standard";
      const puzzle = storedUserPuzzleToPuzzle(stored);
      return buildServiceReviewEntry(service, {
        puzzle,
        mode,
        ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`,
        source: "history"
      });
    });
    const clampedIndex = Math.max(
      0,
      Math.min(options?.initialIndex ?? 0, entries.length - 1)
    );
    gamePracticeReturnTabRef.current = tab;
    setGamePracticeInitialIndex(clampedIndex);
    setGamePracticeEntries(entries);
    setTab("games");
  }
  function openUserGameSourceInReview(gameId: string): void {
    if (state?.status === "active") {
      try {
        service.pauseSprint(captureLiveNowIso());
      } catch {
        // Allow navigating back to the source game even if pause is unavailable.
      }
    }
    setState(null);
    setTab("games");
    setActiveGameReviewId(gameId);
  }
  const interactiveStockfishActive =
    reviewAnalysisOpen ||
    (tab === "games" && gamePracticeEntries.length === 0 && activeReviewGame !== null) ||
    tab === "analysis";
  const gamesBatchAnalysis = useGamesBatchAnalysis({
    store: service.gameReviewStore,
    practiceService: service,
    getEngine: getSharedGameReviewArbiter,
    onGameUpdated: () => {
      refreshState();
    },
    suspended: interactiveStockfishActive
  });
