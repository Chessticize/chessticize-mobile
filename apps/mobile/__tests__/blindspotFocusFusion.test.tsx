import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { ThemeProvider } from "../src/theme/index.ts";
import {
  TacticalProfileFlow,
  TacticalProfileHomeCard
} from "../src/components/TacticalProfileSection.tsx";
import type { TacticalProfilePresentation } from "../src/components/tacticalProfilePresentation.ts";
import { InGameDiagnosisCard } from "../src/components/games/InGameDiagnosisCard.tsx";
import {
  diagnoseInGameWeaknesses,
  type DiagnosisAnalyzedGameInput,
  type DiagnosisUserPuzzleInput
} from "../../../packages/core/src/index.ts";

function renderWithTheme(element: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<ThemeProvider>{element}</ThemeProvider>);
  });
  return renderer;
}

function findByTestID(
  root: ReactTestInstance,
  testID: string
): ReactTestInstance | null {
  return root.findAll((node) => node.props?.testID === testID)[0] ?? null;
}

function textOf(node: ReactTestInstance): string {
  const parts: string[] = [];
  for (const child of node.children) {
    if (typeof child === "string") {
      parts.push(child);
    } else {
      parts.push(textOf(child));
    }
  }
  return parts.join("");
}

describe("Issue #775 Blindspot & Training Focus UI provenance", () => {
  test("TacticalProfileHomeCard and TacticalProfileFlow render From your games & Pack + Games badges", () => {
    const presentation: TacticalProfilePresentation = {
      phase: "ready",
      assurance: "validated",
      screen: "home",
      activeTaskFamily: "arrow_duel",
      homeLeadSignalId: "arrow_duel:pin",
      signals: [
        {
          id: "arrow_duel:pin",
          taskFamily: "arrow_duel",
          themeKey: "pin",
          themeLabel: "Pins",
          kind: "solve_rate",
          distinctPuzzleCount: 11,
          distinctSessionCount: 9,
          priorityLabel: "Recommended",
          status: "recommended",
          provenance: "games",
          inGamePuzzleCount: 11,
          inGameGameCount: 9
        },
        {
          id: "arrow_duel:fork",
          taskFamily: "arrow_duel",
          themeKey: "fork",
          themeLabel: "Forks",
          kind: "solve_rate",
          distinctPuzzleCount: 24,
          distinctSessionCount: 6,
          priorityLabel: "Recommended · strong evidence",
          status: "recommended",
          provenance: "pack_and_games",
          inGamePuzzleCount: 10,
          inGameGameCount: 7
        }
      ],
      onIntent: jest.fn()
    };

    const home = renderWithTheme(<TacticalProfileHomeCard presentation={presentation} />);
    const homeBadge = findByTestID(home.root, "training-focus-provenance-badge");
    expect(homeBadge).not.toBeNull();
    expect(textOf(homeBadge!)).toContain("From your games");
    const homeEvidence = findByTestID(home.root, "tactical-profile-evidence-arrow_duel:pin");
    expect(textOf(homeEvidence!)).toContain("11 in 9 games");
    act(() => home.unmount());

    const flow = renderWithTheme(
      <TacticalProfileFlow presentation={{ ...presentation, screen: "profile" }} />
    );
    const gamesBadge = findByTestID(flow.root, "tactical-profile-provenance-arrow_duel:pin");
    const packAndGamesBadge = findByTestID(flow.root, "tactical-profile-provenance-arrow_duel:fork");
    expect(gamesBadge).not.toBeNull();
    expect(packAndGamesBadge).not.toBeNull();
    expect(textOf(gamesBadge!)).toContain("From your games");
    expect(textOf(packAndGamesBadge!)).toContain("Pack + Games");
    act(() => flow.unmount());
  });

  test("InGameDiagnosisCard shows Practice blindspot CTA only for statistically significant blindspots", () => {
    const games: DiagnosisAnalyzedGameInput[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `g${idx}`,
      timeClass: "rapid",
      userColor: "w",
      whiteAccuracy: 80,
      blackAccuracy: 80,
      analysisStatus: "complete"
    }));

    // 1) Normal baseline errors -> no significant blindspot -> CTA stays hidden
    const normalPuzzles: DiagnosisUserPuzzleInput[] = [
      { gameId: "g0", momentKind: "own_mistake_punished", puzzleKind: "arrow_duel", themes: ["fork"], clockRemainingSec: 200, timeSpentSec: 12 },
      { gameId: "g1", momentKind: "own_mistake_punished", puzzleKind: "arrow_duel", themes: ["fork"], clockRemainingSec: 200, timeSpentSec: 12 },
      { gameId: "g2", momentKind: "own_mistake_punished", puzzleKind: "arrow_duel", themes: ["pin"], clockRemainingSec: 200, timeSpentSec: 12 }
    ];
    const normalDiag = diagnoseInGameWeaknesses({ games, puzzles: normalPuzzles, userRating: 1500 });
    expect(normalDiag.significantBlindspots).toHaveLength(0);

    const normalTree = renderWithTheme(
      <InGameDiagnosisCard diagnosis={normalDiag} onPracticeBlindspotTheme={jest.fn()} />
    );
    expect(findByTestID(normalTree.root, "games-diagnosis-practice-blindspot")).toBeNull();
    act(() => normalTree.unmount());

    // 2) Statistically significant pin blindspot -> shows From your games badge & Practice blindspot CTA
    const blindspotPuzzles: DiagnosisUserPuzzleInput[] = [];
    for (let i = 0; i < 10; i += 1) {
      blindspotPuzzles.push({
        gameId: `g${i}`,
        momentKind: "own_blunder_punished",
        puzzleKind: "arrow_duel",
        themes: ["pin"],
        clockRemainingSec: 200,
        timeSpentSec: 14
      });
    }
    const fillerThemes = ["fork", "hangingPiece", "discoveredAttack", "sacrifice", "skewer"];
    for (let i = 0; i < 10; i += 1) {
      blindspotPuzzles.push({
        gameId: `g${i}`,
        momentKind: "own_mistake_punished",
        puzzleKind: "arrow_duel",
        themes: [fillerThemes[i % fillerThemes.length]!],
        clockRemainingSec: 200,
        timeSpentSec: 14
      });
    }
    const sigDiag = diagnoseInGameWeaknesses({ games, puzzles: blindspotPuzzles, userRating: 1500 });
    expect(sigDiag.significantBlindspots[0]?.theme).toBe("pin");

    const onPractice = jest.fn();
    const sigTree = renderWithTheme(
      <InGameDiagnosisCard diagnosis={sigDiag} onPracticeBlindspotTheme={onPractice} />
    );
    const cta = findByTestID(sigTree.root, "games-diagnosis-practice-blindspot");
    const provenance = findByTestID(sigTree.root, "games-diagnosis-provenance-badge");
    expect(cta).not.toBeNull();
    expect(provenance).not.toBeNull();
    act(() => {
      cta!.props.onPress();
    });
    expect(onPractice).toHaveBeenCalledWith("pin", expect.objectContaining({ statisticallySignificant: true }));
    act(() => sigTree.unmount());
  });
});
