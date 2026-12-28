const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { androidAdbPath } = require('./androidNetwork');
const {
  findExactAndroidNotificationRow,
  waitForAndTapExactAndroidNotificationFromPublicUi,
  waitForAndTapExactAndroidNotificationRow,
} = require('./androidSystemNotification');

const ANDROID_UI_DIAGNOSTICS_DIR = path.resolve(__dirname, '../artifacts/android-ui');
const PREDICTIVE_BACK_STARTED_MARKER = 'CHESSTICIZE_PREDICTIVE_BACK_STARTED';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function frameFor(detoxElement) {
  const attributes = await detoxElement.getAttributes();
  if (Array.isArray(attributes)) {
    return attributes[0].frame;
  }
  return attributes.frame;
}

async function boardTapTargets(testID, move, flipped = false) {
  const board = element(by.id(testID));
  const boardFrame = await frameFor(board);
  const androidMetrics = device.getPlatform() === 'android' ? androidDisplayMetrics() : null;
  const pointForSquare = (square) => {
    if (!androidMetrics) {
      return boardPoint(boardFrame, square, flipped);
    }
    return androidBoardTapPoint(boardFrame, square, flipped, androidMetrics).point;
  };
  return {
    board,
    from: pointForSquare(move.slice(0, 2)),
    to: pointForSquare(move.slice(2, 4)),
  };
}

async function playBoardMove(testID, move, flipped = false) {
  // Practice and Review render the same public blocker while a blunder entry,
  // reply, or reset animation owns the real board. Coordinate gestures must
  // wait for that UI lock to leave instead of racing the native board.
  await waitFor(element(by.id('board-input-blocker'))).not.toExist().withTimeout(10000);
  const board = element(by.id(testID));
  const boardFrame = await frameFor(board);
  const platform = device.getPlatform();
  const androidMetrics = platform === 'android' ? androidDisplayMetrics() : null;
  const pointForSquare = (square) => {
    if (!androidMetrics) {
      return boardPoint(boardFrame, square, flipped);
    }
    return androidBoardTapPoint(boardFrame, square, flipped, androidMetrics).point;
  };
  if (androidMetrics) {
    const { units } = androidBoardTapPoint(boardFrame, move.slice(0, 2), flipped, androidMetrics);
    console.log(
      `[android-board-tap] units=${units} frame=${boardFrame.width}x${boardFrame.height} `
      + `display=${androidMetrics.widthPixels}x${androidMetrics.heightPixels}@${androidMetrics.densityDpi}`
    );
  }
  await tapAfterIosModalTransition(board, pointForSquare(move.slice(0, 2)));
  await sleep(250);
  await board.tapAtPoint(pointForSquare(move.slice(2, 4)));
  const promotion = move.slice(4, 5).toLowerCase();
  if (promotion) {
    if (!/^[qrbn]$/.test(promotion)) {
      throw new Error(`Unsupported promotion piece in move "${move}"`);
    }
    const promotionChoice = element(by.id(`promotion-choice-${promotion}`));
    // The picker is a native Modal. On iOS it can exist before its fade-in is
    // ready, and UIKit discards taps sent during that transition, which left
    // the picker open. Wait for the visible control and let the transition
    // settle before choosing.
    await waitFor(promotionChoice).toBeVisible().withTimeout(10000);
    if (device.getPlatform() === 'ios') {
      await sleep(IOS_MODAL_TRANSITION_SETTLE_MS);
    }
    await promotionChoice.tap();
    await waitFor(promotionChoice).not.toExist().withTimeout(10000);
  }
}

const IOS_MODAL_TRANSITION_SETTLE_MS = 750;
const IOS_MODAL_DISMISSAL_BUDGET_MS = 3000;

// After a promotion the picker can leave the hierarchy before UIKit removes
// its transition view. Retry only a tap blocked by that system overlay; every
// other failure stays immediate.
async function tapAfterIosModalTransition(target, point, budgetMs = IOS_MODAL_DISMISSAL_BUDGET_MS) {
  const startedAt = Date.now();
  while (true) {
    try {
      await target.tapAtPoint(point);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const blockedByTransition = device.getPlatform() === 'ios'
        && message.includes('UITransitionView')
        && message.includes('not hittable');
      if (!blockedByTransition || Date.now() - startedAt >= budgetMs) {
        throw error;
      }
      await sleep(100);
    }
  }
}

async function dragAndroidElementToElement(
  sourceTestID,
  targetTestID,
  environment = process.env,
  run = execFileSync
) {
  if (device.getPlatform() !== 'android') {
    throw new Error('Android system drag requires an Android device');
  }
  const sourceFrame = await frameFor(element(by.id(sourceTestID)));
  const targetFrame = await frameFor(element(by.id(targetTestID)));
  const startX = Math.round(sourceFrame.x + sourceFrame.width * 0.5);
  const startY = Math.round(sourceFrame.y + sourceFrame.height * 0.5);
  const endX = Math.round(targetFrame.x + targetFrame.width * 0.5);
  const endY = Math.round(targetFrame.y + targetFrame.height * 0.9);
  const moveCommands = Array.from({ length: 24 }, (_, index) => {
    const progress = (index + 1) / 24;
    const x = Math.round(startX + (endX - startX) * progress);
    const y = Math.round(startY + (endY - startY) * progress);
    return `input touchscreen motionevent MOVE ${x} ${y} && sleep 0.02`;
  });
  const gestureScript = [
    'set -e',
    `input touchscreen motionevent DOWN ${startX} ${startY}`,
    // Leave enough margin for the app's 180 ms JS drag-arm timer even when the
    // emulator's UI and JS threads are briefly contended.
    'sleep 0.8',
    ...moveCommands,
    'sleep 0.2',
    `input touchscreen motionevent UP ${endX} ${endY}`,
  ].join(' && ');
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  run(adb, ['-s', serial, 'shell', 'sh', '-c', gestureScript], { encoding: 'utf8' });
  await sleep(750);
}

// Fresh installs can present Welcome only after the Sprint rules close.
// Use the visible Skip action before interacting with Practice underneath.
async function dismissWelcomeIfPresent() {
  // The sheet mounts after the guide's state update. Returning users
  // who reset the Sprint rules may already have completed Welcome.
  await waitFor(element(by.id('practice-sprint-rules-open'))).toExist().withTimeout(10000);
  const deadline = Date.now() + 2000;
  while (!(await detoxElementExists('welcome-onboarding-sheet'))) {
    if (Date.now() >= deadline) {
      return;
    }
    await sleep(100);
  }
  const skip = element(by.id('welcome-onboarding-skip'));
  await waitFor(skip).toBeVisible().withTimeout(5000);
  if (device.getPlatform() === 'ios') {
    await sleep(IOS_MODAL_TRANSITION_SETTLE_MS);
  }
  await skip.tap();
  await waitFor(element(by.id('welcome-onboarding-sheet'))).not.toExist().withTimeout(5000);
  if (device.getPlatform() === 'ios') {
    await sleep(IOS_MODAL_TRANSITION_SETTLE_MS);
  }
}

async function startSelectedPracticeRun() {
  await element(by.id('practice-main-scroll')).scrollTo('top', 0.5, 0.5);
  if (await detoxElementExists('practice-sprint-rules-dismiss')) {
    await waitForVisibleInPracticeScroll('practice-sprint-rules-dismiss', 100);
    await tapUntilExists('practice-sprint-rules-dismiss', 'practice-sprint-rules-open', 3);
    await dismissWelcomeIfPresent();
    await element(by.id('practice-main-scroll')).scrollTo('top', 0.5, 0.5);
  }
  await waitFor(element(by.id('practice-run-start'))).toBeVisible().withTimeout(10000);
  await element(by.id('practice-run-start')).tap();
  await completeFirstUseSessionGuides();
  await waitFor(element(by.id('session-board'))).toExist().withTimeout(15000);
}

async function startPracticeMode(mode) {
  const runCardId = `practice-run-${mode}`;
  await waitForVisibleInPracticeScroll(runCardId);
  await element(by.id(`practice-run-select-${mode}`)).tap();
  await startSelectedPracticeRun();
}

async function completeFirstUseSessionGuides() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (await detoxElementExists('session-board')) {
      return;
    }
    if (await detoxElementExists('practice-session-guide-start')) {
      try {
        // The guide callout is a modal overlay and can cover the point where
        // a scroll gesture would start, so only scroll when the guide's
        // action is not already on screen.
        if (!(await detoxElementIsVisible('practice-session-guide-start'))) {
          await element(by.id('practice-main-scroll')).scrollTo('top', 0.5, 0.5);
          await waitFor(element(by.id('practice-session-guide-start')))
            .toBeVisible()
            .whileElement(by.id('practice-main-scroll'))
            .scroll(100, 'down', 0.5, 0.5);
        }
        await element(by.id('practice-session-guide-start')).tap();
      } catch (error) {
        // The guide can remount while Detox resolves its scroll, visibility, or
        // press action. Retry a known native visibility/null race while the
        // public action remains available, accept a public successor state,
        // and preserve every unrelated failure.
        await sleep(250);
        const guideStillAvailable = await detoxElementExists('practice-session-guide-start');
        const sessionStarted = await detoxElementExists('session-board');
        const sessionStarting = await detoxElementExists('sprint-loading-overlay');
        if (
          !guideStillAvailable
          && !sessionStarted
          && !sessionStarting
          && !isTransientGuideInteractionError(error)
        ) {
          throw error;
        }
      }
      await sleep(250);
      continue;
    }
    if (await detoxElementExists('sprint-loading-overlay')) {
      await waitFor(element(by.id('session-board'))).toExist().withTimeout(15000);
      return;
    }
    await sleep(250);
  }
  await waitFor(element(by.id('session-board'))).toExist().withTimeout(15000);
}

async function dismissRunNameKeyboard() {
  await element(by.id('practice-run-name-input')).tapReturnKey();
  await element(by.id('practice-main-scroll')).scrollTo('top', 0.5, 0.5);
  await waitFor(element(by.id('practice-run-editor-title'))).toBeVisible().withTimeout(5000);
  await element(by.id('practice-run-editor-title')).tap();
  await sleep(500);
}

function isTransientGuideInteractionError(error) {
  const message = error?.message ?? String(error);
  return /visibility|doesn't match the selected view|was null|timeout expired/i.test(message);
}

async function detoxElementExists(testID) {
  try {
    await element(by.id(testID)).getAttributes();
    return true;
  } catch {
    return false;
  }
}

async function detoxElementIsVisible(testID) {
  try {
    await expect(element(by.id(testID))).toBeVisible();
    return true;
  } catch {
    return false;
  }
}

function bringAndroidAppToForeground(
  launchArgs = {},
  environment = process.env,
  run = execFileSync
) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  const args = [
    '-s',
    serial,
    'shell',
    'am',
    'start',
    '-W',
    '-n',
    'com.chessticize.mobile/.MainActivity',
  ];
  for (const [key, value] of Object.entries(launchArgs)) {
    if (value !== undefined && value !== null) {
      args.push('--es', key, String(value));
    }
  }
  run(adb, args, { encoding: 'utf8' });
}

function grantAndroidRuntimePermission(
  appId,
  permission,
  environment = process.env,
  run = execFileSync
) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  const shell = (...args) => run(adb, ['-s', serial, 'shell', ...args], { encoding: 'utf8' });
  shell('pm', 'clear-permission-flags', appId, permission, 'user-set');
  shell('pm', 'clear-permission-flags', appId, permission, 'user-fixed');
  shell('pm', 'grant', appId, permission);
}

function findAndroidSystemNode(
  hierarchy,
  candidates,
  { clickableAncestor = false, exact = false } = {}
) {
  const normalizedCandidates = candidates.map((candidate) => String(candidate).toLowerCase());
  const ancestorStack = [];
  const nodeTokens = hierarchy.match(/<\/?node\b[^>]*\/?\s*>/g) ?? [];
  for (const node of nodeTokens) {
    if (node.startsWith('</')) {
      ancestorStack.pop();
      continue;
    }
    const attributes = ['resource-id', 'text', 'content-desc'].map((attribute) =>
      node.match(new RegExp(`${attribute}="([^"]*)"`))?.[1]?.toLowerCase() ?? ''
    );
    const matches = normalizedCandidates.some((candidate) => attributes.some((value) => {
      if (exact) {
        return value === candidate || value.endsWith(`/id/${candidate}`);
      }
      return value.includes(candidate);
    }));
    if (matches) {
      if (!clickableAncestor) {
        return node;
      }
      const clickableNode = [node, ...ancestorStack.slice().reverse()]
        .find((candidateNode) => /\bclickable="true"/.test(candidateNode));
      if (clickableNode) {
        return clickableNode;
      }
    }
    if (!node.endsWith('/>')) {
      ancestorStack.push(node);
    }
  }
  return null;
}

function findPendingAndroidAlarms(state, action) {
  const lines = state.split('\n');
  const pendingHeader = /^(\s*)(\d+) pending alarms:\s*$/;
  const pendingHeaderIndex = lines.findIndex((line) => pendingHeader.test(line));
  if (pendingHeaderIndex < 0) {
    throw new Error('Android alarm state omitted the pending alarms section');
  }
  const headerMatch = lines[pendingHeaderIndex].match(pendingHeader);
  const pendingIndent = headerMatch[1].length;
  const declaredPendingCount = Number(headerMatch[2]);
  const nextSectionOffset = lines.slice(pendingHeaderIndex + 1).findIndex((line) => {
    if (!line.trim()) {
      return false;
    }
    return (line.match(/^\s*/)?.[0].length ?? 0) <= pendingIndent;
  });
  const pendingSectionEnd = nextSectionOffset < 0
    ? lines.length
    : pendingHeaderIndex + 1 + nextSectionOffset;
  const pendingLines = lines.slice(pendingHeaderIndex + 1, pendingSectionEnd);
  const alarmHeader = /^\s*(?:RTC_WAKEUP|RTC|ELAPSED_WAKEUP|ELAPSED) #\d+:/;
  const headers = pendingLines
    .map((line, index) => alarmHeader.test(line) ? index : -1)
    .filter((index) => index >= 0);
  if (headers.length !== declaredPendingCount) {
    throw new Error(
      `Android alarm state declared ${declaredPendingCount} pending alarms but exposed ${headers.length}`
    );
  }
  return headers.flatMap((start, headerIndex) => {
    const end = headers[headerIndex + 1] ?? pendingLines.length;
    const block = pendingLines.slice(start, end).join('\n');
    if (!block.includes(action)) {
      return [];
    }
    const trigger = block.match(/\borigWhen[= ]+(\d+)/)
      ?? block.match(/\bwhenElapsed[= ]+(\d+)/)
      ?? block.match(/\bwhen[= ]+(\d+)/);
    const identity = pendingLines
      .slice(start, end)
      .find((line) => line.includes(action))
      ?.trim();
    if (!trigger || !identity) {
      throw new Error(`Android alarm omitted trigger or identity:\n${block}`);
    }
    return [{ identity, triggerMs: Number(trigger[1]), raw: block }];
  });
}

function performAndroidPredictiveBackGesture(
  environment = process.env,
  run = execFileSync
) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  run(adb, [
    '-s', serial, 'shell', 'cmd', 'overlay', 'enable-exclusive', '--category',
    'com.android.internal.systemui.navbar.gestural'
  ], { encoding: 'utf8' });
  const sizeOutput = String(
    run(adb, ['-s', serial, 'shell', 'wm', 'size'], { encoding: 'utf8' }) ?? ''
  );
  const { widthPixels, heightPixels } = parseAndroidDisplaySize(sizeOutput);
  const centerY = Math.round(heightPixels / 2);
  const endX = Math.round(widthPixels * 0.4);
  run(adb, [
    '-s', serial, 'shell', 'input', 'swipe', '1', String(centerY), String(endX), String(centerY), '500'
  ], { encoding: 'utf8' });
}

function beginAndroidPredictiveBackGesture(
  { cancel = false, durationMs = 1800 } = {},
  environment = process.env,
  run = execFileSync,
  spawnProcess = spawn
) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  run(adb, [
    '-s', serial, 'shell', 'cmd', 'overlay', 'enable-exclusive', '--category',
    'com.android.internal.systemui.navbar.gestural'
  ], { encoding: 'utf8' });
  const sizeOutput = String(
    run(adb, ['-s', serial, 'shell', 'wm', 'size'], { encoding: 'utf8' }) ?? ''
  );
  const { widthPixels, heightPixels } = parseAndroidDisplaySize(sizeOutput);
  if (cancel) {
    const centerY = Math.round(heightPixels / 2);
    const earlyX = Math.round(widthPixels * 0.1);
    const activatedX = Math.round(widthPixels * 0.45);
    const returningX = Math.round(widthPixels * 0.24);
    const retreatX = Math.max(2, Math.round(widthPixels * 0.03));
    const boundedDurationMs = Math.max(200, durationMs);
    const stepDelaySeconds = (boundedDurationMs / 6 / 1000).toFixed(3);
    const holdDelaySeconds = (boundedDurationMs / 2 / 1000).toFixed(3);
    const gestureScript = [
      'set -e',
      `input touchscreen motionevent DOWN 1 ${centerY}`,
      `sleep ${stepDelaySeconds}`,
      `input touchscreen motionevent MOVE ${earlyX} ${centerY}`,
      `sleep ${stepDelaySeconds}`,
      `input touchscreen motionevent MOVE ${activatedX} ${centerY}`,
      String.raw`printf '%s\n' ${PREDICTIVE_BACK_STARTED_MARKER}`,
      `sleep ${holdDelaySeconds}`,
      `input touchscreen motionevent MOVE ${returningX} ${centerY}`,
      `sleep ${stepDelaySeconds}`,
      `input touchscreen motionevent MOVE ${retreatX} ${centerY}`,
      `sleep ${stepDelaySeconds}`,
      `input touchscreen motionevent UP ${retreatX} ${centerY}`,
    ].join(' && ');
    const child = spawnProcess(
      adb,
      ['-s', serial, 'shell', 'sh', '-c', gestureScript],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stderr = '';
    let stdout = '';
    let startedSettled = false;
    let resolveStarted;
    let rejectStarted;
    const started = new Promise((resolve, reject) => {
      resolveStarted = resolve;
      rejectStarted = reject;
    });
    const completion = new Promise((resolve, reject) => {
      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
        if (!startedSettled && stdout.includes(PREDICTIVE_BACK_STARTED_MARKER)) {
          startedSettled = true;
          resolveStarted();
        }
      });
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.once('error', (error) => {
        if (!startedSettled) {
          startedSettled = true;
          rejectStarted(error);
        }
        reject(error);
      });
      child.once('close', (code) => {
        if (code !== 0) {
          const error = new Error(
            `Cancelled Predictive Back gesture exited ${code}: ${stderr.trim()}`
          );
          if (!startedSettled) {
            startedSettled = true;
            rejectStarted(error);
          }
          reject(error);
          return;
        }
        if (!startedSettled) {
          const error = new Error(
            `Cancelled Predictive Back gesture never emitted ${PREDICTIVE_BACK_STARTED_MARKER}.`
          );
          startedSettled = true;
          rejectStarted(error);
          reject(error);
          return;
        }
        resolve();
      });
    });
    return {
      started,
      completion: () => completion,
    };
  }
  const centerY = Math.round(heightPixels / 2);
  const endX = Math.round(widthPixels * 0.7);
  const child = spawnProcess(adb, [
    '-s', serial, 'shell', 'input', 'swipe', '1', String(centerY), String(endX), String(centerY), String(durationMs)
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const completion = new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Predictive Back gesture exited ${code}: ${stderr.trim()}`));
      }
    });
  });
  return {
    started: Promise.resolve(),
    completion: () => completion,
  };
}

function androidAppIsResumed(
  environment = process.env,
  run = execFileSync
) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  const activityState = String(run(adb, [
    '-s', serial, 'shell', 'dumpsys', 'activity', 'activities'
  ], { encoding: 'utf8' }) ?? '');
  return activityState
    .split('\n')
    .some((line) => /(?:mResumedActivity|topResumedActivity)/.test(line)
      && line.includes('com.chessticize.mobile'));
}

function collectAndroidUiDiagnostics(
  environment = process.env,
  run = execFileSync,
  fileSystem = fs,
  log = console.log,
  outputDirectory = ANDROID_UI_DIAGNOSTICS_DIR
) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  const runDiagnostic = (label, args, options) => {
    try {
      return run(adb, ['-s', serial, ...args], options);
    } catch (error) {
      const detail = error?.stderr ?? error?.stdout ?? error?.message ?? String(error);
      log(`[android-ui-diagnostics] ${label} failed\n${String(detail)}`);
      return null;
    }
  };
  const writeDiagnostic = (filename, contents) => {
    if (contents === null || contents === undefined) {
      return;
    }
    try {
      fileSystem.writeFileSync(path.join(outputDirectory, filename), contents);
    } catch (error) {
      log(`[android-ui-diagnostics] unable to write ${filename}: ${error?.message ?? String(error)}`);
    }
  };

  try {
    fileSystem.mkdirSync(outputDirectory, { recursive: true });
  } catch (error) {
    log(`[android-ui-diagnostics] unable to create artifact directory: ${error?.message ?? String(error)}`);
  }

  const windowDump = runDiagnostic(
    'dumpsys window',
    ['shell', 'dumpsys', 'window', 'windows'],
    { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 30000 }
  );
  const activityDump = runDiagnostic(
    'dumpsys activity activities',
    ['shell', 'dumpsys', 'activity', 'activities'],
    { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 30000 }
  );
  const focusSources = [windowDump, activityDump].filter((source) => source !== null);
  const focus = focusSources.length === 0
    ? null
    : focusSources
      .map(String)
      .join('\n')
      .split('\n')
      .filter((line) => /mCurrentFocus|mFocusedApp|mResumedActivity|topResumedActivity/.test(line))
      .join('\n') || '[no current focus fields found]';
  if (focus !== null) {
    log(`[android-ui-diagnostics] current focus\n${focus}`);
    writeDiagnostic('current-focus.txt', focus);
  }

  const pid = runDiagnostic(
    'pidof app',
    ['shell', 'pidof', 'com.chessticize.mobile'],
    { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 30000 }
  );
  const processDump = runDiagnostic(
    'dumpsys activity processes',
    ['shell', 'dumpsys', 'activity', 'processes', 'com.chessticize.mobile'],
    { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 30000 }
  );
  const processState = [
    `pid=${pid === null ? '<unavailable>' : String(pid).trim() || '<not running>'}`,
    processDump === null ? '[process dump unavailable]' : String(processDump).trim(),
  ].join('\n');
  log(`[android-ui-diagnostics] process state\n${processState}`);
  writeDiagnostic('process-state.txt', processState);

  const rawLogcat = runDiagnostic(
    'logcat',
    ['logcat', '-d', '-v', 'threadtime', '-t', '2000'],
    { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 30000 }
  );
  const logcat = rawLogcat === null
    ? null
    : String(rawLogcat)
      .split('\n')
      .filter((line) => (
        /chessticize|ReactNative|AndroidRuntime|FATAL EXCEPTION|SoLoader|TurboModule|Hermes|ReactHost|ReactInstance|com\.facebook\.react/i
          .test(line)
      ))
      .join('\n') || '[no React Native or app logcat lines found]';
  if (logcat !== null) {
    log(`[android-ui-diagnostics] filtered logcat\n${logcat}`);
    writeDiagnostic('logcat.txt', logcat);
  }

  runDiagnostic(
    'uiautomator dump',
    ['shell', 'uiautomator', 'dump', '/sdcard/chessticize-window.xml'],
    { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 30000 }
  );
  const hierarchy = runDiagnostic(
    'uiautomator hierarchy read',
    ['exec-out', 'cat', '/sdcard/chessticize-window.xml'],
    { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 30000 }
  );
  if (hierarchy !== null) {
    log(`[android-ui-diagnostics] hierarchy\n${String(hierarchy)}`);
    writeDiagnostic('window.xml', hierarchy);
  }

  const screenshot = runDiagnostic(
    'screenshot',
    ['exec-out', 'screencap', '-p'],
    { maxBuffer: 25 * 1024 * 1024, timeout: 30000 }
  );
  writeDiagnostic('screenshot.png', screenshot);
  log(`[android-ui-diagnostics] artifacts=${outputDirectory}`);
}

async function withAndroidUiDiagnostics(
  action,
  collectDiagnostics = collectAndroidUiDiagnostics,
  log = console.log
) {
  try {
    await action();
  } catch (error) {
    try {
      collectDiagnostics();
    } catch (diagnosticsError) {
      log(
        `[android-ui-diagnostics] collection failed: ${diagnosticsError?.message ?? String(diagnosticsError)}`
      );
    }
    throw error;
  }
}

async function launchWithDisabledSynchronization(
  options = {},
  targetDevice = device,
  foregroundAndroidApp = bringAndroidAppToForeground
) {
  const platform = targetDevice.getPlatform();
  const {
    enableTestControls = true,
    ...appLaunchOptions
  } = options;
  const launchOptions = {
    ...appLaunchOptions,
    launchArgs: {
      DTXDisableMainRunLoopSync: 'YES',
      detoxEnableSynchronization: 0,
      ...(platform === 'ios' && enableTestControls
        ? { chessticizeEnableTestControls: 1 }
        : {}),
      ...(options.launchArgs ?? {})
    }
  };
  await targetDevice.launchApp(launchOptions);
  if (platform === 'android') {
    await foregroundAndroidApp(launchOptions.launchArgs);
  }
  await targetDevice.disableSynchronization();
}

async function launchWithFreshAndroidRuntimePermission(
  resetPermission,
  launch = launchWithDisabledSynchronization,
  waitForFreshInstallReady = async () => {}
) {
  await launch({
    newInstance: true,
    delete: true,
  });
  await waitForFreshInstallReady();
  resetPermission();
  await launch({
    newInstance: true,
    delete: false,
  });
}

async function selectTestPuzzleSource(source) {
  const sourceButtonId = `test-puzzle-source-${source}`;
  await waitForVisibleInPracticeScroll(sourceButtonId);
  await element(by.id(sourceButtonId)).tap();
}

async function waitForVisibleInPracticeScroll(testID, visibilityPercent = 75) {
  const target = element(by.id(testID));
  await waitFor(target).toExist().withTimeout(180000);
  try {
    await expect(target).toBeVisible(visibilityPercent);
    return;
  } catch {
    // The common case is already visible. Only normalize and search the
    // scroll view when the target actually needs scrolling; Android's
    // scrollTo can otherwise wait indefinitely for an already-satisfied edge.
  }
  // The full-screen Sprint Result (#609) owns its own scroll view.
  const scrollID = await existingTestID('sprint-result-scroll') ? 'sprint-result-scroll' : 'practice-main-scroll';
  await element(by.id(scrollID)).scrollTo('top', 0.5, 0.5);
  await waitFor(target)
    .toBeVisible(visibilityPercent)
    .whileElement(by.id(scrollID))
    .scroll(100, 'down', 0.5, 0.5);
}

async function existingTestID(testID) {
  try {
    await expect(element(by.id(testID))).toExist();
    return true;
  } catch {
    return false;
  }
}

async function tapUntilExists(tapTestID, expectedTestID, attempts) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await element(by.id(tapTestID)).tap();
    try {
      await waitFor(element(by.id(expectedTestID))).toExist().withTimeout(15000);
      return;
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) {
        await waitForVisibleInPracticeScroll(tapTestID);
        await sleep(500);
      }
    }
  }
  throw lastError;
}

async function tapUntilAnyExists(tapTestID, expectedTestIDs, attempts) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await element(by.id(tapTestID)).tap();
    try {
      const startedAt = Date.now();
      while (Date.now() - startedAt < 15000) {
        for (const expectedTestID of expectedTestIDs) {
          if (await detoxElementExists(expectedTestID)) {
            return;
          }
        }
        await sleep(250);
      }
      throw new Error(`None of the expected elements appeared: ${expectedTestIDs.join(', ')}`);
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) {
        await waitForVisibleInPracticeScroll(tapTestID);
        await sleep(500);
      }
    }
  }
  throw lastError;
}

async function waitForElementTextContaining(testID, expected, timeoutMs, pollIntervalMs = 500) {
  const startedAt = Date.now();
  let lastText = '';
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const attributes = await element(by.id(testID)).getAttributes();
      lastText = textFromAttributes(attributes);
      if (lastText.includes(expected)) {
        return;
      }
    } catch (error) {
      lastText = error?.message ?? String(error);
    }
    await sleep(pollIntervalMs);
  }
  throw new Error(`Timed out waiting for ${testID} to contain "${expected}". Last text: "${lastText}"`);
}

async function waitForRunningStockfishDepth(
  testID,
  minimumDepth,
  timeoutMs,
  {
    comparison = 'at-least',
    now = Date.now,
    pollIntervalMs = 25,
    readText = elementText,
    wait = sleep,
  } = {}
) {
  const startedAt = now();
  let lastText = '';
  while (now() - startedAt < timeoutMs) {
    try {
      lastText = await readText(testID);
      const depth = Number(lastText.match(/Depth (\d+)\/20/)?.[1] ?? 0);
      const reachedMinimum = comparison === 'above'
        ? depth > minimumDepth
        : depth >= minimumDepth;
      if (reachedMinimum) {
        return depth;
      }
    } catch (error) {
      lastText = error?.message ?? String(error);
    }
    await wait(pollIntervalMs);
  }
  const comparisonDescription = comparison === 'above' ? ` above depth ${minimumDepth}` : '';
  throw new Error(
    `Timed out waiting for an active Stockfish search${comparisonDescription}. Last text: "${lastText}"`
  );
}

async function waitForElementAccessibilityLabelContaining(
  testID,
  expected,
  timeoutMs,
  pollIntervalMs = 500
) {
  const startedAt = Date.now();
  let lastLabel = '';
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const attributes = await element(by.id(testID)).getAttributes();
      lastLabel = accessibilityLabelFromAttributes(attributes);
      if (lastLabel.includes(expected)) {
        return;
      }
    } catch (error) {
      lastLabel = error?.message ?? String(error);
    }
    await sleep(pollIntervalMs);
  }
  throw new Error(
    `Timed out waiting for ${testID} accessibility label to contain "${expected}". `
    + `Last label: "${lastLabel}"`
  );
}

async function waitForMistakeCount(count, timeoutMs = 30000) {
  await waitFor(element(by.label(`Mistakes ${count} of 3`)).atIndex(0)).toExist().withTimeout(timeoutMs);
}

function textFromAttributes(attributes) {
  const first = Array.isArray(attributes) ? attributes[0] : attributes;
  return String(first?.text ?? first?.label ?? first?.value ?? '');
}

async function elementText(testID) {
  const attributes = await element(by.id(testID)).getAttributes();
  return textFromAttributes(attributes);
}

function accessibilityLabelFromAttributes(attributes) {
  const first = Array.isArray(attributes) ? attributes[0] : attributes;
  return String(first?.label ?? '');
}

function boardPoint(frame, square, flipped = false) {
  const file = square.charCodeAt(0) - 'a'.charCodeAt(0);
  const rank = Number(square[1]);
  const squareSize = frame.width / 8;
  const col = flipped ? 7 - file : file;
  const row = flipped ? rank - 1 : 8 - rank;
  return {
    x: (col + 0.5) * squareSize,
    y: (row + 0.5) * squareSize
  };
}

function androidDisplayMetrics(environment = process.env, run = execFileSync) {
  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  const densityOutput = String(
    run(adb, ['-s', serial, 'shell', 'wm', 'density'], { encoding: 'utf8' }) ?? ''
  );
  const sizeOutput = String(
    run(adb, ['-s', serial, 'shell', 'wm', 'size'], { encoding: 'utf8' }) ?? ''
  );
  return {
    densityDpi: parseAndroidDisplayDensity(densityOutput),
    ...parseAndroidDisplaySize(sizeOutput),
  };
}

async function setAndroidDisplayOrientation(
  orientation,
  environment = process.env,
  run = execFileSync,
  {
    maxAttempts = 20,
    pollIntervalMs = 100,
    wait = sleep,
  } = {}
) {
  const requestedRotation = orientation === 'landscape'
    ? 1
    : orientation === 'portrait'
      ? 0
      : null;
  if (requestedRotation === null) {
    throw new Error(`Unsupported Android display orientation ${JSON.stringify(orientation)}`);
  }

  const adb = androidAdbPath(environment);
  const serial = environment.DETOX_ANDROID_DEVICE || 'emulator-5554';
  const shell = (...args) => String(
    run(adb, ['-s', serial, 'shell', ...args], { encoding: 'utf8' }) ?? ''
  );
  const initialRotationState = shell('wm', 'user-rotation').trim();
  if (!/^(?:free|lock\s+[0-3])$/.test(initialRotationState)) {
    throw new Error('Android device does not support wm user-rotation display control');
  }

  shell('wm', 'user-rotation', 'lock', String(requestedRotation));
  let rotationState = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    rotationState = shell('wm', 'user-rotation').trim();
    const actualRotation = Number(/^lock\s+([0-3])$/.exec(rotationState)?.[1]);
    if (actualRotation === requestedRotation) {
      return { actualRotation, requestedRotation };
    }
    if (attempt < maxAttempts) {
      await wait(pollIntervalMs);
    }
  }
  throw new Error(
    `Android display rotation did not apply after ${maxAttempts} attempts: `
    + `requested=${requestedRotation}, last state=${JSON.stringify(rotationState)}`
  );
}

function parseAndroidDisplayDensity(output) {
  const overrideDensity = output.match(/Override density:\s*(\d+)/)?.[1];
  const physicalDensity = output.match(/Physical density:\s*(\d+)/)?.[1];
  const densityDpi = Number(overrideDensity ?? physicalDensity);
  if (!Number.isFinite(densityDpi) || densityDpi <= 0) {
    throw new Error(`Unable to resolve Android display density from ${JSON.stringify(output.trim())}`);
  }
  return densityDpi;
}

function parseAndroidDisplaySize(output) {
  const overrideSize = output.match(/Override size:\s*(\d+)x(\d+)/);
  const physicalSize = output.match(/Physical size:\s*(\d+)x(\d+)/);
  const match = overrideSize ?? physicalSize;
  const widthPixels = Number(match?.[1]);
  const heightPixels = Number(match?.[2]);
  if (!Number.isFinite(widthPixels) || widthPixels <= 0 || !Number.isFinite(heightPixels) || heightPixels <= 0) {
    throw new Error(`Unable to resolve Android display size from ${JSON.stringify(output.trim())}`);
  }
  return { widthPixels, heightPixels };
}

function normalizeAndroidTapPoint(point, densityDpi) {
  if (!Number.isFinite(densityDpi) || densityDpi <= 0) {
    throw new Error(`Android display density must be positive; received ${densityDpi}`);
  }
  const densityScale = densityDpi / 160;
  return {
    x: point.x / densityScale,
    y: point.y / densityScale,
  };
}

function classifyAndroidBoardFrameUnits(frame, metrics) {
  const { densityDpi, heightPixels, widthPixels } = metrics;
  if (
    !Number.isFinite(frame?.width) || frame.width <= 0
    || !Number.isFinite(frame?.height) || frame.height <= 0
    || !Number.isFinite(widthPixels) || widthPixels <= 0
    || !Number.isFinite(heightPixels) || heightPixels <= 0
    || !Number.isFinite(densityDpi) || densityDpi <= 0
  ) {
    throw new Error('Unable to classify Android board frame units from invalid frame or display metrics');
  }

  const displayShortPixels = Math.min(widthPixels, heightPixels);
  const displayShortDp = displayShortPixels / (densityDpi / 160);
  const pixelRatio = frame.width / displayShortPixels;
  const dpRatio = frame.width / displayShortDp;
  // Compare both interpretations in physical display space. Maintained
  // large-screen profiles center a bounded board that may occupy less than
  // 65% of the short edge (for example, 1106 px on a 1768 px foldable), while
  // still remaining substantially larger than an accidentally pixel-scaled
  // dp frame. Exactly one interpretation must remain plausible.
  const isPhysicalBoardSized = (ratio) => ratio >= 0.45 && ratio <= 1.05;
  const couldBePixels = isPhysicalBoardSized(pixelRatio);
  const couldBeDp = isPhysicalBoardSized(dpRatio);

  if (couldBePixels !== couldBeDp) {
    return couldBePixels ? 'pixels' : 'dp';
  }
  throw new Error(
    `Unable to classify Android board frame units: frame=${frame.width}x${frame.height}, `
    + `display=${widthPixels}x${heightPixels}@${densityDpi}, `
    + `pixelRatio=${pixelRatio.toFixed(3)}, dpRatio=${dpRatio.toFixed(3)}`
  );
}

function androidBoardTapPoint(frame, square, flipped, metrics) {
  const units = classifyAndroidBoardFrameUnits(frame, metrics);
  const point = boardPoint(frame, square, flipped);
  return {
    point: units === 'pixels' ? normalizeAndroidTapPoint(point, metrics.densityDpi) : point,
    units,
  };
}

// Top-level tabs are native items (#612). The iPad floating tab bar exposes a
// tab's test ID on both its cell and its item view, so match the first.
function topLevelTab(tabTestID) {
  return element(by.id(tabTestID)).atIndex(0);
}

async function openTab(tabTestID, contentTestID) {
  await waitFor(topLevelTab(tabTestID)).toExist().withTimeout(180000);
  await topLevelTab(tabTestID).tap();
  // The screen content mounts in the selected native tab after JavaScript
  // handles the selection (#612). Container panels are taller than the
  // viewport, so assert on a child.
  await waitFor(element(by.id('practice-main-scroll'))).toExist().withTimeout(10000);
  // iPad content underlaps native top tabs. Start the gesture at the
  // viewport center so the floating bar cannot intercept it.
  await element(by.id('practice-main-scroll')).scrollTo('top', 0.5, 0.5);
  // The native tab switch animates; let a target near the top settle before
  // scrolling for one further down.
  try {
    await waitFor(element(by.id(contentTestID))).toBeVisible().withTimeout(3000);
    return;
  } catch {
    // Not in the first viewport: scroll for it below.
  }
  await waitForVisibleInPracticeScroll(contentTestID);
}

async function waitForHistoryFiltersCollapsed() {
  await waitForElementAccessibilityLabelContaining(
    'history-filter-toggle',
    'Show history filters',
    10000
  );
  // The filter content is transparent, which Detox reads as not visible even
  // while open, so assert on the motion clip whose height collapses to zero.
  await waitFor(element(by.id('history-advanced-filters-motion')))
    .not.toBeVisible()
    .withTimeout(10000);
}

// The History chip rows scroll horizontally, so a chip at the trailing edge
// (All Time, 1400+) is only partly on screen until its row scrolls.
async function tapHistoryChip(rowTestID, chipTestID) {
  await waitFor(element(by.id(chipTestID)))
    .toBeVisible()
    .whileElement(by.id(rowTestID))
    .scroll(120, 'right');
  await element(by.id(chipTestID)).tap();
}

// The active-filter summary is a row of label views, not one text node, and the
// platforms flatten them into siblings of the summary, so an ancestor match
// finds nothing. Each label text carries a testID keyed by its own text.
function historyActiveFilterLabel(label) {
  return element(by.id(`history-active-filter-label-${label}`));
}

async function waitForHistoryActiveFilterLabel(label, timeoutMs = 10000) {
  await waitFor(historyActiveFilterLabel(label)).toExist().withTimeout(timeoutMs);
}

async function waitForHistoryActiveFilterLabelAbsent(label, timeoutMs = 10000) {
  await waitFor(historyActiveFilterLabel(label)).not.toExist().withTimeout(timeoutMs);
}

async function openStandardHistoryTrend() {
  await openTab('history-tab', 'history-filter-toggle');
  if (!(await detoxElementIsVisible('history-rating-standard 5/20'))) {
    await waitFor(element(by.id('history-filter-toggle'))).toBeVisible().withTimeout(10000);
    await element(by.id('history-filter-toggle')).tap();
    await waitFor(element(by.id('history-range-filters'))).toBeVisible().withTimeout(10000);
  }
  await waitFor(element(by.id('history-rating-standard 5/20')))
    .toBeVisible()
    .whileElement(by.id('history-rating-filters'))
    .scroll(120, 'right');
  await element(by.id('history-rating-standard 5/20')).tap();
  await waitFor(element(by.id('history-performance-card'))).toExist().withTimeout(10000);
  await waitFor(element(by.id('history-chart-line'))).toExist().withTimeout(10000);
}

async function historyAttemptRowTestIDForResult(resultLabel) {
  const matches = element(by.text(resultLabel));
  for (let index = 0; index < 20; index += 1) {
    let attributes;
    try {
      attributes = await matches.atIndex(index).getAttributes();
    } catch {
      break;
    }
    const candidates = Array.isArray(attributes) ? attributes : [attributes];
    for (const candidate of candidates) {
      const identifier = candidate?.identifier;
      if (typeof identifier === 'string' && /^history-attempt-.+-result$/.test(identifier)) {
        return identifier.replace(/-result$/, '');
      }
    }
  }
  throw new Error(`Could not resolve a History attempt row with result "${resultLabel}"`);
}

async function failStandardSprint() {
  await selectTestPuzzleSource('familiar15');
  await startPracticeMode('standard');
  await waitForVisibleInPracticeScroll('session-board');

  await playBoardMove('session-board', 'c2b3');
  await waitForMistakeCount(1);
  await sleep(1600);
  await playBoardMove('session-board', 'c4b5');
  await waitForMistakeCount(2);
  await sleep(1600);
  await playBoardMove('session-board', 'g6g5', true);

  await waitFor(element(by.text('Sprint failed'))).toBeVisible().withTimeout(30000);
}

module.exports = {
  dismissWelcomeIfPresent,
  androidAppIsResumed,
  beginAndroidPredictiveBackGesture,
  bringAndroidAppToForeground,
  collectAndroidUiDiagnostics,
  completeFirstUseSessionGuides,
  dismissRunNameKeyboard,
  dragAndroidElementToElement,
  elementText,
  historyAttemptRowTestIDForResult,
  openTab,
  topLevelTab,
  openStandardHistoryTrend,
  launchWithDisabledSynchronization,
  launchWithFreshAndroidRuntimePermission,
  sleep,
  frameFor,
  findAndroidSystemNode,
  findExactAndroidNotificationRow,
  findPendingAndroidAlarms,
  grantAndroidRuntimePermission,
  playBoardMove,
  performAndroidPredictiveBackGesture,
  setAndroidDisplayOrientation,
  startPracticeMode,
  startSelectedPracticeRun,
  selectTestPuzzleSource,
  tapAfterIosModalTransition,
  waitForVisibleInPracticeScroll,
  waitForHistoryFiltersCollapsed,
  tapHistoryChip,
  waitForHistoryActiveFilterLabel,
  waitForHistoryActiveFilterLabelAbsent,
  tapUntilAnyExists,
  tapUntilExists,
  waitForElementAccessibilityLabelContaining,
  waitForElementTextContaining,
  waitForAndTapExactAndroidNotificationFromPublicUi,
  waitForAndTapExactAndroidNotificationRow,
  waitForRunningStockfishDepth,
  withAndroidUiDiagnostics,
  accessibilityLabelFromAttributes,
  textFromAttributes,
  boardPoint,
  boardTapTargets,
  androidBoardTapPoint,
  parseAndroidDisplayDensity,
  parseAndroidDisplaySize,
  failStandardSprint
};
