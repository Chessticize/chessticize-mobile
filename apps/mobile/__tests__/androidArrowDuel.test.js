const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { validationStepsForApiLevel } = require('../scripts/android-validation-matrix');

const appRoot = join(__dirname, '..');
function read(relativePath) {
  return readFileSync(join(appRoot, relativePath), 'utf8');
}

describe('Android Arrow Duel release slice', () => {
  it('keeps the deterministic completion override behind the native test harness', () => {
    const app = read('App.tsx');
    const launchConfig = read('src/platform/testLaunchConfig.ts');
    const nativeLaunchConfig = read(
      'android/app/src/main/java/com/chessticize/mobile/ChessticizeTestLaunchConfigModule.kt'
    );
    const screen = read('src/components/PracticePocScreen.tsx');
    const sessionController = read('src/components/practice/session/usePracticeSessionController.tsx');

    const sessionControllerCall = screen.match(/usePracticeSessionController\(\{[\s\S]*?\n {2}\}\);/)?.[0] ?? '';

    expect(launchConfig).toContain('resolveTestArrowDuelTargetCorrectFromLaunchConfig');
    expect(nativeLaunchConfig).toContain('chessticizeArrowDuelTargetCorrect');
    expect(nativeLaunchConfig).toContain('put("arrowDuelTargetCorrect", it)');
    expect(app).toContain('resolveTestArrowDuelTargetCorrectFromLaunchConfig()');
    expect(app).toContain('arrowDuelTargetCorrect={arrowDuelTargetCorrect}');
    expect(sessionControllerCall).toContain('arrowDuelTargetCorrect,');
    expect(sessionController).toContain('nextMode === "arrow_duel" && arrowDuelTargetCorrect !== undefined');
  });

  it('runs the complete offline Arrow Duel journey through Android public UI', () => {
    const fixture = require('../../../fixtures/puzzles/android-arrow-duel.fixture.json');
    const helpers = read('e2e/helpers.js');
    const journey = read('e2e/android-arrow-duel.e2e.js');
    const suiteConfig = read('e2e/suiteConfig.js');

    expect(fixture).toEqual(expect.objectContaining({
      puzzleSelectionSeed: 'android-arrow-duel-v2:90087',
      targetCorrect: 1,
      candidates: ['c3e4', 'h4f6'],
      wrongMove: 'c3e4',
      correctMove: 'h4f6',
      expectedRatingAfter: 775,
      puzzle: expect.objectContaining({
        id: '03wH4',
        solutionMoves: ['c3e4', 'g7a1', 'd5d1', 'a1d1']
      })
    }));
    expect(suiteConfig).toContain('android-arrow-duel.e2e.js');
    expect(suiteConfig).toContain("activeSuite === 'android-arrow-duel'");
    expect(journey).toContain('setAndroidNetworkEnabled(false)');
    expect(journey).toContain('resetAppState: true');
    expect(journey).toContain('chessticizeArrowDuelTargetCorrect');
    expect(journey).toContain('chessticizePuzzleSelectionId: fixture.puzzle.id');
    expect(journey).toContain('waitForElementAccessibilityLabelContaining');
    expect(journey).toContain('fixture.wrongMove');
    expect(journey).toContain('fixture.correctMove');
    expect(journey).toContain("by.id('arrow-duel-reply-challenge')");
    expect(journey).toContain("by.id('arrow-duel-what-if-action')");
    expect(journey).toContain('fixture.puzzle.solutionMoves[1]');
    expect(journey).toContain("waitForElementTextContaining('sprint-result-solved', '0 / '");
    expect(journey).toContain("toHaveText('No more puzzles')");
    expect(journey).not.toContain('sleep(1800)');
    expect(journey).toContain("by.id('sprint-result-outcome')");
    expect(journey).toContain("by.id('sprint-result-reason')");
    expect(journey).toContain('device.pressBack()');
    expect(journey).toContain("const result = element(by.text('Correct')).atIndex(0)");
    expect(journey).toContain('await result.tap()');
    expect(journey).not.toContain('resultAttributes');
    expect(journey).toContain('device.terminateApp()');
    expect(journey).toContain('deleteData: false');
    expect(journey).toContain("element(by.id('history-filter-toggle')).tap()");
    expect(journey).toContain("tapHistoryChip('history-rating-filters', 'history-rating-arrow_duel 5/30')");
    expect(journey).toContain("waitForVisibleInPracticeScroll('history-attention-all')");
    expect(journey).toContain('waitForHistoryFiltersCollapsed()');
    expect(journey).not.toContain(
      "waitFor(element(by.id('history-advanced-filters'))).not.toExist()"
    );
    expect(helpers).toContain("by.id('history-advanced-filters-motion')");
    expect(helpers).toContain('not.toBeVisible()');
    expect(helpers).toContain("'Show history filters'");
    expect(journey).not.toContain("by.id('history-rating-arrow duel 5/30')");
    expect(journey).toContain("by.id('review-analysis-button')");
    expect(journey).toContain("expect(element(by.id('history-attempt-detail'))).not.toExist()");
    expect(journey).toContain("expect(element(by.id('review-accessible-moves-open'))).not.toExist()");
    expect(journey).toContain("waitForVisibleInPracticeScroll('review-schedule-control')");
    expect(journey).toContain('review-analysis-engine-status');
    expect(journey).not.toContain('PracticeService');
    expect(journey).not.toContain('run-as');
    expect(validationStepsForApiLevel(36))
      .toContainEqual({ kind: 'detox', suite: 'android-arrow-duel' });
  });
});
