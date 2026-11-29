import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  classifyMaiaTimeControl,
  createMaiaGameState,
  DEFAULT_PREMOVE_MODE,
  type GameColor,
  type HumanPolicyModel,
  type MaiaGameState,
  type MaiaRatingRecord,
  type MaiaSetupPreferences,
  type MaiaThinkingPace,
  type MaiaTimeClass
} from "../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import type { MoveFeedbackClient } from "../../platform/moveFeedback.ts";
import { createNativeHumanPolicyModel } from "../../platform/nativeHumanPolicy.ts";
import { MaiaPlayGameView, type MaiaPlayBoardComponent } from "./MaiaPlayGameView.tsx";
import { MaiaPlaySetupView } from "./MaiaPlaySetupView.tsx";

export interface MaiaOpeningSeed {
  initialFen: string;
  userColor: GameColor;
  opponentRating?: number;
  openingLabel?: string;
  targetPlies?: number;
}

export interface MaiaPlayScreenProps {
  service: PracticeService;
  policyModel?: HumanPolicyModel | null;
  moveFeedbackClient?: MoveFeedbackClient | null;
  BoardComponent?: MaiaPlayBoardComponent;
  initialMode?: "setup" | "resume_if_active";
  seedLaunch?: MaiaOpeningSeed | null;
  onOpenGameReview: (savedGameId: string) => void;
  onStoreMutated?: () => void;
  onBack: () => void;
}

function makeGameId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function MaiaPlayScreen({
  service,
  policyModel: injectedPolicyModel,
  moveFeedbackClient = null,
  BoardComponent,
  initialMode = "resume_if_active",
  seedLaunch = null,
  onOpenGameReview,
  onStoreMutated,
  onBack
}: MaiaPlayScreenProps): React.JSX.Element {
  const isEphemeralSeed = Boolean(seedLaunch);
  const [revision, setRevision] = useState(0);
  const [preferences, setPreferences] = useState<MaiaSetupPreferences>(() =>
    service.getMaiaSetupPreferences()
  );
  const preferencesRef = useRef<MaiaSetupPreferences>(preferences);
  preferencesRef.current = preferences;
  // Null means Maia's rating tracks the user's current rating for the selected time class.
  const [customOpponentRating, setCustomOpponentRating] = useState<number | null>(null);
  const customOpponentRatingRef = useRef<number | null>(customOpponentRating);
  customOpponentRatingRef.current = customOpponentRating;

  const createSeededGame = useCallback(
    (seed: MaiaOpeningSeed): MaiaGameState => {
      const basePrefs = preferencesRef.current;
      const timeClass = classifyMaiaTimeControl(basePrefs.timeControl);
      const ratingRecord = service.getMaiaRating(timeClass);
      const seededPrefs: MaiaSetupPreferences = {
        ...basePrefs,
        rated: false,
        colorPreference: seed.userColor,
        ...(seed.opponentRating !== undefined ? { opponentRating: seed.opponentRating } : {})
      };
      return createMaiaGameState({
        id: makeGameId(),
        preferences: seededPrefs,
        userRating: ratingRecord.rating,
        matchUserRating: seed.opponentRating === undefined,
        initialFen: seed.initialFen,
        ...(seed.targetPlies !== undefined ? { targetPlies: seed.targetPlies } : {})
      });
    },
    [service]
  );

  const initialResumable = useMemo(() => {
    if (seedLaunch) return null;
    const saved = service.getActiveMaiaGame();
    return saved && saved.status === "playing" ? saved : null;
  }, [seedLaunch, service]);

  const [activeGame, setActiveGame] = useState<MaiaGameState | null>(() => {
    if (seedLaunch) {
      return createSeededGame(seedLaunch);
    }
    return initialMode === "resume_if_active" ? initialResumable : null;
  });
  const [view, setView] = useState<"setup" | "game">(() => {
    if (seedLaunch) return "game";
    return initialMode === "resume_if_active" && initialResumable ? "game" : "setup";
  });

  // Lazy native Maia-2 model lifecycle (unloaded cleanly on unmount when owned by this screen).
  const ownedNativeModelRef = useRef<ReturnType<typeof createNativeHumanPolicyModel>>(null);
  const resolvedPolicyModel = useMemo<HumanPolicyModel | null>(() => {
    if (injectedPolicyModel !== undefined) {
      return injectedPolicyModel;
    }
    ownedNativeModelRef.current ??= createNativeHumanPolicyModel();
    return ownedNativeModelRef.current;
  }, [injectedPolicyModel]);

  useEffect(() => {
    return () => {
      void ownedNativeModelRef.current?.unload();
      ownedNativeModelRef.current = null;
    };
  }, []);

  const ratingsByClass = useMemo<Record<MaiaTimeClass, MaiaRatingRecord>>(() => {
    void revision;
    return {
      blitz: service.getMaiaRating("blitz"),
      rapid: service.getMaiaRating("rapid"),
      classical: service.getMaiaRating("classical")
    };
  }, [revision, service]);

  const storedResumable = useMemo(() => {
    void revision;
    const saved = service.getActiveMaiaGame();
    return saved && saved.status === "playing" ? saved : null;
  }, [revision, service]);

  const handlePatchPreferences = useCallback(
    (patch: Partial<MaiaSetupPreferences>) => {
      if (patch.opponentRating !== undefined) {
        customOpponentRatingRef.current = patch.opponentRating;
        setCustomOpponentRating(patch.opponentRating);
      }
      const next: MaiaSetupPreferences = {
        ...preferencesRef.current,
        ...patch
      };
      preferencesRef.current = next;
      setPreferences(next);
      service.saveMaiaSetupPreferences(next);
      onStoreMutated?.();
    },
    [onStoreMutated, service]
  );

  const handleMatchUserRating = useCallback(() => {
    customOpponentRatingRef.current = null;
    setCustomOpponentRating(null);
  }, []);

  const handleChangeInitialRating = useCallback(
    (timeClass: MaiaTimeClass, rating: number) => {
      service.setInitialMaiaRating(timeClass, rating);
      setRevision((r) => r + 1);
      onStoreMutated?.();
    },
    [onStoreMutated, service]
  );

  const startNewGameWithPrefs = useCallback(
    (prefs: MaiaSetupPreferences) => {
      // Ephemeral FEN-seeded opening sparring must NEVER overwrite an active rated Maia game.
      if (isEphemeralSeed) {
        return;
      }
      const timeClass = classifyMaiaTimeControl(prefs.timeControl);
      const ratingRecord = service.getMaiaRating(timeClass);
      const override = customOpponentRatingRef.current;
      const effectivePrefs: MaiaSetupPreferences =
        override !== null ? { ...prefs, opponentRating: override } : prefs;
      const game = createMaiaGameState({
        id: makeGameId(),
        preferences: effectivePrefs,
        userRating: ratingRecord.rating,
        matchUserRating: override === null
      });
      service.saveMaiaSetupPreferences(effectivePrefs);
      service.saveActiveMaiaGame(game);
      setActiveGame(game);
      setView("game");
      setRevision((r) => r + 1);
      onStoreMutated?.();
    },
    [isEphemeralSeed, onStoreMutated, service]
  );

  const handleStartGame = useCallback(() => {
    startNewGameWithPrefs(preferencesRef.current);
  }, [startNewGameWithPrefs]);

  const handleResumeGame = useCallback(() => {
    const saved = service.getActiveMaiaGame();
    if (saved && saved.status === "playing") {
      setActiveGame(saved);
      setView("game");
    }
  }, [service]);

  const handlePersistState = useCallback(
    (state: MaiaGameState) => {
      // Ephemeral FEN-seeded opening sparring never overwrites a saved rated Maia game.
      if (!isEphemeralSeed) {
        service.saveActiveMaiaGame(state);
      }
      setActiveGame(state);
    },
    [isEphemeralSeed, service]
  );

  const handleFinishGame = useCallback(
    (state: MaiaGameState): MaiaGameState => {
      const completed = service.completeMaiaGame(state, undefined, undefined, {
        ephemeral: isEphemeralSeed
      });
      setActiveGame(completed.state);
      setRevision((r) => r + 1);
      onStoreMutated?.();
      return completed.state;
    },
    [isEphemeralSeed, onStoreMutated, service]
  );

  const handleThinkingPaceChanged = useCallback(
    (thinkingPace: MaiaThinkingPace) => {
      const nextPrefs: MaiaSetupPreferences = {
        ...preferencesRef.current,
        thinkingPace
      };
      preferencesRef.current = nextPrefs;
      setPreferences(nextPrefs);
      service.saveMaiaSetupPreferences(nextPrefs);
    },
    [service]
  );

  const handleRematch = useCallback(() => {
    if (seedLaunch) {
      const nextGame = createSeededGame(seedLaunch);
      setActiveGame(nextGame);
      setView("game");
      return;
    }
    const current = preferencesRef.current;
    const nextPrefs: MaiaSetupPreferences =
      current.colorPreference === "w"
        ? { ...current, colorPreference: "b" }
        : current.colorPreference === "b"
          ? { ...current, colorPreference: "w" }
          : current;
    preferencesRef.current = nextPrefs;
    setPreferences(nextPrefs);
    startNewGameWithPrefs(nextPrefs);
  }, [createSeededGame, seedLaunch, startNewGameWithPrefs]);

  if (view === "game" && activeGame) {
    return (
      <MaiaPlayGameView
        key={activeGame.id}
        BoardComponent={BoardComponent}
        initialState={activeGame}
        moveFeedbackClient={moveFeedbackClient}
        moveFeedbackSettings={service.getSettings().moveFeedback}
        policyModel={resolvedPolicyModel}
        premoveMode={service.getSettings().premoveMode ?? DEFAULT_PREMOVE_MODE}
        onExit={() => {
          setRevision((r) => r + 1);
          onBack();
        }}
        onFinishGame={handleFinishGame}
        {...(isEphemeralSeed
          ? {}
          : {
              onNewSetup: () => {
                setRevision((r) => r + 1);
                setView("setup");
              }
            })}
        onPersistState={handlePersistState}
        onRematch={handleRematch}
        onReviewGame={onOpenGameReview}
        onThinkingPaceChanged={handleThinkingPaceChanged}
      />
    );
  }

  return (
    <MaiaPlaySetupView
      activeGame={storedResumable}
      customOpponentRating={customOpponentRating}
      preferences={preferences}
      ratingsByClass={ratingsByClass}
      onBack={onBack}
      onChangeInitialRating={handleChangeInitialRating}
      onMatchUserRating={handleMatchUserRating}
      onPatchPreferences={handlePatchPreferences}
      onResumeGame={handleResumeGame}
      onStartGame={handleStartGame}
    />
  );
}
