const { readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");

describe("react-native-chessboard gesture patch", () => {
  it("rejects opponent-piece drags before the piece can visibly move", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceRejectsOpponentPiecesBeforeRaise(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the opponent-piece drag guard in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("if (!piece || piece[0] !== allowedDragColor)");
    expect(patch).toContain("draggedSquare.set(null);");
  });

  it("accepts fast legal drags before validMoves has returned to the UI thread", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceHandlesPendingValidMoves(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the fast-drag validMoves fallback in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("validMoves.length === 0");
    expect(patch).toContain("handleTryMove, square, targetSquare, true");
  });

  it("accepts fast tap-tap moves before validMoves has returned to the UI thread", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceHandlesPendingTapTarget(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("selects tapped own pieces on the UI thread before React handles valid moves", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceSelectsTappedPiecesImmediately(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the fast tap-tap validMoves fallback in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("tap-tap stays responsive");
    expect(patch).toContain("handleTryMove, selectedSquare, square, true");
    expect(patch).toContain("boardState.selectedSquare.set(square);");
  });

  it("only toggles selection off when the piece was selected before the touch began", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceGuardsSameSquareDeselect(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the touch-start deselect guard in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("selectedAtTouchStart");
    expect(patch).toContain("if (selectedAtTouchStart.get() === square)");
    expect(patch).toContain("selectedAtTouchStart.set(boardState.selectedSquare.get());");
  });

  it("lets tap selection win without waiting for the pan gesture to settle", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceRacesTapBeforePan(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps tap-first gesture competition in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("Tap should not wait for the pan");
    expect(patch).toContain("Gesture.Race(tapGesture, panGesture)");
    expect(patch).toContain("_reactNativeGestureHandler.Gesture.Race(tapGesture, panGesture)");
    expect(patch).not.toContain("+    return Gesture.Simultaneous(tapGesture, panGesture)");
    expect(patch).not.toContain("+    return _reactNativeGestureHandler.Gesture.Simultaneous(tapGesture, panGesture)");
  });

  it("blocks an external scroll from both raw board gestures before composing them", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceBlocksExternalScroll(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the raw-gesture external-scroll block in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("tapGesture.blocksExternalGesture(blocksExternalGesture)");
    expect(patch).toContain("panGesture.blocksExternalGesture(blocksExternalGesture)");
  });

  it("dispatches drops even when a board reset wiped zIndex mid-drag", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceTracksDragActivationLocally(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the gesture-local drag-activation flag in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("const dragActivated = useSharedValue(false);");
    expect(patch).toContain("const wasDragged = dragActivated.get();");
    expect(patch).not.toContain("+        const wasDragged = squareState.zIndex.get() > 0;");
    expect(patch).not.toContain("+      const wasDragged = squareState.zIndex.get() > 0;");
  });

  it("skips the fen-prop board reset when the board already holds that position", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/state/use-board-state.ts"),
      resolve(packageRoot, "lib/module/state/use-board-state.js"),
      resolve(packageRoot, "lib/commonjs/state/use-board-state.js")
    ];

    for (const sourcePath of sources) {
      expectBoardStateSourceSkipsRedundantFenReset(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the redundant fen reset skip in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("if (initialFen && chess.fen() === initialFen)");
  });

  it("reprojects every logical square slot on orientation and size changes", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/state/use-board-state.ts"),
      resolve(packageRoot, "lib/module/state/use-board-state.js"),
      resolve(packageRoot, "lib/commonjs/state/use-board-state.js")
    ];

    for (const sourcePath of sources) {
      expectBoardStateSourceReprojectsAllSquares(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps all-square layout reprojection in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("snap every logical square slot to its new position instantly");
    expect(patch.match(/^-\s+if \(state\.piece\.get\(\) === null\) continue;$/gm)).toHaveLength(3);
  });

  it("snaps a cancelled drag home instead of deriving a drop from it", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];

    for (const sourcePath of sources) {
      expectGestureSourceRejectsCancelledDrops(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the cancelled-drag snap-back in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("onEnd((_event, success) => {");
    expect(patch).toContain("if (!success) {");
  });

  it("migrates piece slots to the destination square at move time", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/state/move-executor.ts"),
      resolve(packageRoot, "lib/module/state/move-executor.js"),
      resolve(packageRoot, "lib/commonjs/state/move-executor.js")
    ];

    for (const sourcePath of sources) {
      expectMoveExecutorMigratesSlotsImmediately(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps the immediate slot migration in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("Migrate the piece to its destination slot immediately");
    expect(patch).toContain("toState.piece.set(finalPieceCode);");
  });

  it("keeps Skia atlas sprite and transform arrays at one fixed length", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const sources = [
      resolve(packageRoot, "src/components/skia/skia-pieces-atlas.tsx"),
      resolve(packageRoot, "lib/module/components/skia/skia-pieces-atlas.js"),
      resolve(packageRoot, "lib/commonjs/components/skia/skia-pieces-atlas.js")
    ];

    for (const sourcePath of sources) {
      expectAtlasSourcePadsParallelArrays(readFileSync(sourcePath, "utf8"), sourcePath);
    }
  });

  it("keeps fixed-length Skia atlas slots in the durable package patch", () => {
    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );

    expect(patch).toContain("const MAX_PIECE_SLOTS = 32;");
    expect(patch).toContain("while (sprites.length < MAX_PIECE_SLOTS)");
    expect(patch).toContain("RSXform(0, 0, -pieceSize, -pieceSize)");
  });

  it("supports premove gesture hooks and speculative piece overrides across all package builds", () => {
    const packageRoot = dirname(require.resolve("react-native-chessboard/package.json"));
    const gestureSources = [
      resolve(packageRoot, "src/hooks/use-board-gesture.ts"),
      resolve(packageRoot, "lib/module/hooks/use-board-gesture.js"),
      resolve(packageRoot, "lib/commonjs/hooks/use-board-gesture.js")
    ];
    for (const sourcePath of gestureSources) {
      const source = readFileSync(sourcePath, "utf8");
      expect(source).toContain("onEmptyOrInvalidTap");
      expect(source).toContain("handleEmptyOrInvalidTap");
    }

    const executorSources = [
      resolve(packageRoot, "src/state/move-executor.ts"),
      resolve(packageRoot, "lib/module/state/move-executor.js"),
      resolve(packageRoot, "lib/commonjs/state/move-executor.js")
    ];
    for (const sourcePath of executorSources) {
      const source = readFileSync(sourcePath, "utf8");
      expect(source).toContain("getPremoveColor");
      expect(source).toContain("getPremoveTargets");
      expect(source).toContain("onPremove");
      expect(source).toContain("onPremoveCancel");
    }

    const stateSources = [
      resolve(packageRoot, "src/state/use-board-state.ts"),
      resolve(packageRoot, "lib/module/state/use-board-state.js"),
      resolve(packageRoot, "lib/commonjs/state/use-board-state.js")
    ];
    for (const sourcePath of stateSources) {
      const source = readFileSync(sourcePath, "utf8");
      expect(source).toContain("pieceOverrides");
      expect(source).toContain("hadPieceOverridesRef");
    }

    const patch = readFileSync(
      resolve(__dirname, "../../../patches/react-native-chessboard@0.2.0.patch"),
      "utf8"
    );
    expect(patch).toContain("premoveColor");
    expect(patch).toContain("pieceOverrides");
    expect(patch).toContain("onEmptyOrInvalidTap");
  });
});

function expectAtlasSourcePadsParallelArrays(source, sourcePath) {
  const maxSlotsIndex = source.indexOf("const MAX_PIECE_SLOTS = 32;");
  const padIndex = source.indexOf("while (sprites.length < MAX_PIECE_SLOTS)");
  const spritePushIndex = source.indexOf("sprites.push(SPRITE_RECTS.wp);", padIndex);
  const transformPushIndex = source.indexOf(
    "RSXform(0, 0, -pieceSize, -pieceSize)",
    spritePushIndex
  );
  const returnIndex = source.indexOf("return {", transformPushIndex);

  expect(maxSlotsIndex).toBeGreaterThanOrEqual(0);
  expect(padIndex).toBeGreaterThan(maxSlotsIndex);
  expect(spritePushIndex).toBeGreaterThan(padIndex);
  expect(transformPushIndex).toBeGreaterThan(spritePushIndex);
  expect(returnIndex).toBeGreaterThan(transformPushIndex);
  expect(sourcePath).toContain("skia-pieces-atlas");
}

function expectGestureSourceBlocksExternalScroll(source, sourcePath) {
  const tapBlockIndex = source.indexOf(
    "tapGesture.blocksExternalGesture(blocksExternalGesture)"
  );
  const panBlockIndex = source.indexOf(
    "panGesture.blocksExternalGesture(blocksExternalGesture)"
  );
  const raceIndex = source.indexOf("Gesture.Race(tapGesture, panGesture)");

  expect(tapBlockIndex).toBeGreaterThanOrEqual(0);
  expect(panBlockIndex).toBeGreaterThan(tapBlockIndex);
  expect(raceIndex).toBeGreaterThan(panBlockIndex);
  expect(sourcePath).toContain("use-board-gesture");
}

function expectGestureSourceRejectsOpponentPiecesBeforeRaise(source, sourcePath) {
  const beginIndex = source.indexOf(".onBegin");
  const beginAllowedColorIndex = source.indexOf("const allowedDragColor = draggableColor ?? turn;", beginIndex);
  const beginRejectIndex = source.indexOf("if (!piece || piece[0] !== allowedDragColor)", beginAllowedColorIndex);
  const beginClearDragIndex = source.indexOf("draggedSquare.set(null);", beginRejectIndex);
  const beginReturnIndex = source.indexOf("return;", beginClearDragIndex);
  const trackDragIndex = source.indexOf("draggedSquare.set(square);", beginIndex);

  expect(beginIndex).toBeGreaterThanOrEqual(0);
  expect(beginAllowedColorIndex).toBeGreaterThan(beginIndex);
  expect(beginRejectIndex).toBeGreaterThan(beginAllowedColorIndex);
  expect(beginClearDragIndex).toBeGreaterThan(beginRejectIndex);
  expect(beginReturnIndex).toBeGreaterThan(beginClearDragIndex);
  expect(trackDragIndex).toBeGreaterThan(beginReturnIndex);

  const startIndex = source.indexOf(".onStart", beginIndex);
  const turnIndex = source.indexOf("const turn = boardState.turn.get();", startIndex);
  const allowedColorIndex = source.indexOf("const allowedDragColor = draggableColor ?? turn;", turnIndex);
  const guardIndex = source.indexOf("const isOwnPiece = piece && piece[0] === allowedDragColor;", allowedColorIndex);
  const rejectIndex = source.indexOf("if (!isOwnPiece)", guardIndex);
  const clearDragIndex = source.indexOf("draggedSquare.set(null);", rejectIndex);
  const rejectReturnIndex = source.indexOf("return;", clearDragIndex);
  const raiseIndex = source.indexOf("squareState.zIndex.set(100);", turnIndex);

  expect(turnIndex).toBeGreaterThanOrEqual(0);
  expect(allowedColorIndex).toBeGreaterThan(turnIndex);
  expect(guardIndex).toBeGreaterThan(allowedColorIndex);
  expect(rejectIndex).toBeGreaterThan(guardIndex);
  expect(clearDragIndex).toBeGreaterThan(rejectIndex);
  expect(rejectReturnIndex).toBeGreaterThan(clearDragIndex);
  expect(raiseIndex).toBeGreaterThan(rejectReturnIndex);

  const rejectSource = source.slice(rejectIndex, rejectReturnIndex);
  expect(rejectSource).not.toContain("boardState.selectedSquare.set(null);");
  expect(rejectSource).not.toContain("boardState.validMoves.set([]);");

  const dragStartEndIndex = source.indexOf(".onUpdate", raiseIndex);
  const dragStartSource = source.slice(raiseIndex, dragStartEndIndex);
  expect(dragStartSource).not.toContain("if (isOwnPiece)");
  const depsIndex = source.lastIndexOf("draggableColor");
  const dependencyListIndex = source.lastIndexOf("handleIllegalMove");
  expect(depsIndex).toBeGreaterThan(rejectReturnIndex);
  expect(depsIndex).toBeLessThan(dependencyListIndex);
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceHandlesPendingValidMoves(source, sourcePath) {
  const beginIndex = source.indexOf(".onBegin");
  const startIndex = source.indexOf(".onStart", beginIndex);
  const earlySelectIndex = source.indexOf("handleSelectPiece, square", beginIndex);

  expect(beginIndex).toBeGreaterThanOrEqual(0);
  expect(startIndex).toBeGreaterThan(beginIndex);
  expect(earlySelectIndex).toBeGreaterThan(beginIndex);
  expect(earlySelectIndex).toBeLessThan(startIndex);

  const tryMoveIndex = source.indexOf("notifyOnInvalid");
  const pendingIndex = source.indexOf("validMoves.length === 0");
  const pendingTryIndex = source.indexOf("handleTryMove, square, targetSquare, true", pendingIndex);

  expect(tryMoveIndex).toBeGreaterThanOrEqual(0);
  expect(source).toContain("moveExecutor.tryMove(from, to).then");
  expect(pendingIndex).toBeGreaterThan(startIndex);
  expect(pendingTryIndex).toBeGreaterThan(pendingIndex);
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceHandlesPendingTapTarget(source, sourcePath) {
  const tapIndex = source.indexOf("Add tap gesture");
  const validMovesIndex = source.indexOf("const validMoves = boardState.validMoves.get();", tapIndex);
  const validTryIndex = source.indexOf("handleTryMove, selectedSquare, square", validMovesIndex);
  const switchOwnPieceIndex = source.indexOf("Tapped on another own piece", validTryIndex);
  const pendingIndex = source.indexOf("validMoves.length === 0", switchOwnPieceIndex);
  const clearSelectionIndex = source.indexOf("boardState.selectedSquare.set(null);", pendingIndex);
  const pendingTryIndex = source.indexOf("handleTryMove, selectedSquare, square, true", pendingIndex);
  const invalidTargetIndex = source.indexOf("Invalid target - deselect", pendingTryIndex);

  expect(tapIndex).toBeGreaterThanOrEqual(0);
  expect(validMovesIndex).toBeGreaterThan(tapIndex);
  expect(validTryIndex).toBeGreaterThan(validMovesIndex);
  expect(switchOwnPieceIndex).toBeGreaterThan(validTryIndex);
  expect(pendingIndex).toBeGreaterThan(switchOwnPieceIndex);
  expect(clearSelectionIndex).toBeGreaterThan(pendingIndex);
  expect(pendingTryIndex).toBeGreaterThan(clearSelectionIndex);
  expect(invalidTargetIndex).toBeGreaterThan(pendingTryIndex);
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceSelectsTappedPiecesImmediately(source, sourcePath) {
  const tapIndex = source.indexOf("Add tap gesture");

  const noSelectionIndex = source.indexOf("No piece selected", tapIndex);
  const firstOwnPieceIndex = source.indexOf("if (isOwnPiece)", noSelectionIndex);
  const firstSelectIndex = source.indexOf("boardState.selectedSquare.set(square);", firstOwnPieceIndex);
  const firstClearMovesIndex = source.indexOf("boardState.validMoves.set([]);", firstSelectIndex);
  const firstScheduleIndex = source.indexOf("handleSelectPiece, square", firstClearMovesIndex);

  expect(tapIndex).toBeGreaterThanOrEqual(0);
  expect(noSelectionIndex).toBeGreaterThan(tapIndex);
  expect(firstOwnPieceIndex).toBeGreaterThan(noSelectionIndex);
  expect(firstSelectIndex).toBeGreaterThan(firstOwnPieceIndex);
  expect(firstClearMovesIndex).toBeGreaterThan(firstSelectIndex);
  expect(firstScheduleIndex).toBeGreaterThan(firstClearMovesIndex);

  const switchOwnPieceIndex = source.indexOf("Tapped on another own piece", firstScheduleIndex);
  const switchOwnPieceGuardIndex = source.indexOf("if (isOwnPiece)", switchOwnPieceIndex);
  const switchSelectIndex = source.indexOf("boardState.selectedSquare.set(square);", switchOwnPieceGuardIndex);
  const switchClearMovesIndex = source.indexOf("boardState.validMoves.set([]);", switchSelectIndex);
  const switchScheduleIndex = source.indexOf("handleSelectPiece, square", switchClearMovesIndex);

  expect(switchOwnPieceIndex).toBeGreaterThan(firstScheduleIndex);
  expect(switchOwnPieceGuardIndex).toBeGreaterThan(switchOwnPieceIndex);
  expect(switchSelectIndex).toBeGreaterThan(switchOwnPieceGuardIndex);
  expect(switchClearMovesIndex).toBeGreaterThan(switchSelectIndex);
  expect(switchScheduleIndex).toBeGreaterThan(switchClearMovesIndex);
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceGuardsSameSquareDeselect(source, sourcePath) {
  // pan.onBegin must snapshot the selection before any early return so the
  // tap handler can distinguish "toggle off" from "keep the selection this
  // same touch just created".
  const beginIndex = source.indexOf(".onBegin");
  const snapshotIndex = source.indexOf("selectedAtTouchStart.set(boardState.selectedSquare.get());", beginIndex);
  const beginRejectIndex = source.indexOf("if (!piece || piece[0] !== allowedDragColor)", beginIndex);

  expect(beginIndex).toBeGreaterThanOrEqual(0);
  expect(snapshotIndex).toBeGreaterThan(beginIndex);
  expect(snapshotIndex).toBeLessThan(beginRejectIndex);

  // onBegin must not re-select an already-selected square (would race a
  // deselect issued by the tap handler on the RN thread).
  const startIndex = source.indexOf(".onStart", beginIndex);
  const beginSelectGuardIndex = source.indexOf("boardState.selectedSquare.get() !== square", beginIndex);
  expect(beginSelectGuardIndex).toBeGreaterThan(beginIndex);
  expect(beginSelectGuardIndex).toBeLessThan(startIndex);

  // Tap Case 2 deselects only when the piece was selected at touch start.
  const tapIndex = source.indexOf("Add tap gesture");
  const sameSquareIndex = source.indexOf("if (square === selectedSquare)", tapIndex);
  const guardIndex = source.indexOf("if (selectedAtTouchStart.get() === square)", sameSquareIndex);
  const clearIndex = source.indexOf("boardState.selectedSquare.set(null);", guardIndex);
  const caseThreeIndex = source.indexOf("Tapped on valid move target", sameSquareIndex);

  expect(tapIndex).toBeGreaterThanOrEqual(0);
  expect(sameSquareIndex).toBeGreaterThan(tapIndex);
  expect(guardIndex).toBeGreaterThan(sameSquareIndex);
  expect(guardIndex).toBeLessThan(caseThreeIndex);
  expect(clearIndex).toBeGreaterThan(guardIndex);
  expect(clearIndex).toBeLessThan(caseThreeIndex);
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceRacesTapBeforePan(source, sourcePath) {
  const tapIndex = source.indexOf("const tapGesture");
  const panIndex = source.indexOf("const panGesture");
  const raceIndex = source.indexOf("Gesture.Race(tapGesture, panGesture)");
  const compiledRaceIndex = source.indexOf("_reactNativeGestureHandler.Gesture.Race(tapGesture, panGesture)");

  expect(tapIndex).toBeGreaterThanOrEqual(0);
  expect(panIndex).toBeGreaterThanOrEqual(0);
  expect(source).not.toContain("Gesture.Simultaneous(tapGesture, panGesture)");
  expect(source).not.toContain("_reactNativeGestureHandler.Gesture.Simultaneous(tapGesture, panGesture)");
  expect(Math.max(raceIndex, compiledRaceIndex)).toBeGreaterThan(Math.max(tapIndex, panIndex));
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceTracksDragActivationLocally(source, sourcePath) {
  // The flag must be a gesture-local shared value, declared before the pan
  // gesture is built.
  const declarationIndex = source.indexOf("const dragActivated = useSharedValue(false);") >= 0
    ? source.indexOf("const dragActivated = useSharedValue(false);")
    : source.indexOf("const dragActivated = (0, _reactNativeReanimated.useSharedValue)(false);");
  const panIndex = source.indexOf("const panGesture");
  const beginIndex = source.indexOf(".onBegin", panIndex);
  expect(declarationIndex).toBeGreaterThanOrEqual(0);
  expect(panIndex).toBeGreaterThan(declarationIndex);
  expect(beginIndex).toBeGreaterThan(panIndex);

  // onStart arms the flag when it accepts the drag (alongside the zIndex
  // raise it used to rely on).
  const startIndex = source.indexOf(".onStart", beginIndex);
  const armIndex = source.indexOf("dragActivated.set(true);", startIndex);
  const raiseIndex = source.indexOf("squareState.zIndex.set(100);", startIndex);
  const updateIndex = source.indexOf(".onUpdate", startIndex);
  expect(armIndex).toBeGreaterThan(startIndex);
  expect(armIndex).toBeLessThan(updateIndex);
  expect(raiseIndex).toBeGreaterThan(startIndex);

  // onEnd decides "was dragged" from the flag, not from zIndex — a board
  // reset landing mid-drag zeroes zIndex and used to swallow the drop.
  const endIndex = source.indexOf(".onEnd", updateIndex);
  const finalizeIndex = source.indexOf(".onFinalize", endIndex);
  const wasDraggedIndex = source.indexOf("const wasDragged = dragActivated.get();", endIndex);
  const disarmIndex = source.indexOf("dragActivated.set(false);", wasDraggedIndex);
  expect(wasDraggedIndex).toBeGreaterThan(endIndex);
  expect(wasDraggedIndex).toBeLessThan(finalizeIndex);
  expect(disarmIndex).toBeGreaterThan(wasDraggedIndex);
  expect(disarmIndex).toBeLessThan(finalizeIndex);
  expect(source).not.toContain("const wasDragged = squareState.zIndex.get() > 0;");

  // onFinalize disarms the flag so cancelled gestures cannot leak an armed
  // state into the next touch.
  const finalizeDisarmIndex = source.indexOf("dragActivated.set(false);", finalizeIndex);
  expect(finalizeDisarmIndex).toBeGreaterThan(finalizeIndex);
  expect(sourcePath).toBeTruthy();
}

function expectGestureSourceRejectsCancelledDrops(source, sourcePath) {
  // pan.onEnd must receive the success flag: RNGH calls onEnd(event, false)
  // when a gesture is CANCELLED from the active state (e.g. a board lock
  // flipping `enabled` mid-drag), and a cancellation must never be treated
  // as a drop at wherever the piece happened to be.
  const panIndex = source.indexOf("const panGesture");
  const updateIndex = source.indexOf(".onUpdate", panIndex);
  const endIndex = source.indexOf(".onEnd((_event, success) => {", updateIndex);
  const wasDraggedIndex = source.indexOf("const wasDragged = dragActivated.get();", endIndex);
  const cancelBranchIndex = source.indexOf("if (!success) {", wasDraggedIndex);
  const cancelSnapIndex = source.indexOf("animations.snapBack", cancelBranchIndex);
  const cancelClearSelectionIndex = source.indexOf("boardState.selectedSquare.set(null);", cancelBranchIndex);
  const ownPieceCheckIndex = source.indexOf("only own pieces can make moves", cancelBranchIndex);

  expect(panIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(updateIndex);
  expect(wasDraggedIndex).toBeGreaterThan(endIndex);
  // The cancellation branch sits after drag-activation filtering and before
  // any drop processing (own-piece checks, target resolution, dispatch).
  expect(cancelBranchIndex).toBeGreaterThan(wasDraggedIndex);
  expect(cancelSnapIndex).toBeGreaterThan(cancelBranchIndex);
  expect(cancelSnapIndex).toBeLessThan(ownPieceCheckIndex);
  expect(cancelClearSelectionIndex).toBeGreaterThan(cancelBranchIndex);
  expect(cancelClearSelectionIndex).toBeLessThan(ownPieceCheckIndex);
  expect(sourcePath).toBeTruthy();
}

function expectMoveExecutorMigratesSlotsImmediately(source, sourcePath) {
  // The sprite slots must match the chess position from the moment the move
  // executes: the destination slot takes the piece immediately and glides in
  // from wherever the piece currently is. Parking the piece in the origin
  // slot until the animation settled made fast re-grabs of a just-moved
  // piece find an empty square and left interrupted glides on stale slots.
  const executeIndex = source.indexOf("const executeMove");
  const migrationCommentIndex = source.indexOf("Migrate the piece to its destination slot immediately", executeIndex);
  const clearFromIndex = source.indexOf("fromState.piece.set(null);", migrationCommentIndex);
  const setToIndex = source.indexOf("toState.piece.set(finalPieceCode);", migrationCommentIndex);
  const raiseToIndex = source.indexOf("toState.zIndex.set(100);", migrationCommentIndex);
  const firstSpringIndex = source.indexOf("withSpring", migrationCommentIndex);
  const commitIndex = source.indexOf("const commitMove", executeIndex);

  expect(executeIndex).toBeGreaterThanOrEqual(0);
  expect(migrationCommentIndex).toBeGreaterThan(executeIndex);
  // Slots migrate before any animation starts.
  expect(clearFromIndex).toBeGreaterThan(migrationCommentIndex);
  expect(clearFromIndex).toBeLessThan(firstSpringIndex);
  expect(setToIndex).toBeGreaterThan(migrationCommentIndex);
  expect(setToIndex).toBeLessThan(firstSpringIndex);
  expect(raiseToIndex).toBeGreaterThan(setToIndex);
  expect(raiseToIndex).toBeLessThan(firstSpringIndex);

  // The settle callback only lowers the piece — no piece writes remain in it,
  // so a cancelled glide can never smear stale slots onto a fresh board.
  const commitEndIndex = source.indexOf("};", commitIndex);
  const commitSource = source.slice(commitIndex, commitEndIndex);
  expect(commitIndex).toBeGreaterThan(setToIndex);
  expect(commitSource).not.toContain("piece.set");
  expect(commitSource).toContain("toState.zIndex.set(0);");

  // The castling rook migrates the same way.
  const rookMigrationIndex = source.indexOf("rookToState.piece.set(rookPiece);", executeIndex);
  const rookSpringIndex = source.indexOf("withSpring", rookMigrationIndex);
  expect(rookMigrationIndex).toBeGreaterThan(executeIndex);
  expect(rookSpringIndex).toBeGreaterThan(rookMigrationIndex);
  expect(sourcePath).toBeTruthy();
}

function expectBoardStateSourceSkipsRedundantFenReset(source, sourcePath) {
  // The fen-prop effect must bail out before touching chess or any square
  // state when the board already holds the incoming position; the redundant
  // rewrite wiped live gesture state (selection, valid moves, zIndex)
  // mid-gesture during the opponent-reply premove window.
  const firstFenGuardIndex = source.indexOf("if (isFirstFenRef.current)");
  const skipIndex = source.indexOf("if (initialFen && chess.fen() === initialFen)", firstFenGuardIndex);
  const skipReturnIndex = source.indexOf("return;", skipIndex);
  const loadIndex = source.indexOf("chess.load(initialFen);", firstFenGuardIndex);
  const resetIndex = source.indexOf("chess.reset();", firstFenGuardIndex);

  expect(firstFenGuardIndex).toBeGreaterThanOrEqual(0);
  expect(skipIndex).toBeGreaterThan(firstFenGuardIndex);
  expect(skipReturnIndex).toBeGreaterThan(skipIndex);
  expect(loadIndex).toBeGreaterThan(skipIndex);
  expect(resetIndex).toBeGreaterThan(skipIndex);
  expect(sourcePath).toBeTruthy();
}

function expectBoardStateSourceReprojectsAllSquares(source, sourcePath) {
  const commentIndex = source.indexOf("snap every logical square slot to its new position instantly");
  const firstLayoutGuardIndex = source.indexOf("if (isFirstLayoutRef.current)", commentIndex);
  const squareLoopIndex = source.indexOf("for (const square of", firstLayoutGuardIndex);
  const positionIndex = source.indexOf("const pos = squareToPosition(square, pieceSize, flipped);", squareLoopIndex);
  const effectEndIndex = source.indexOf("[flipped, pieceSize, squareStates]", positionIndex);
  const layoutLoop = source.slice(squareLoopIndex, effectEndIndex);

  expect(commentIndex).toBeGreaterThanOrEqual(0);
  expect(firstLayoutGuardIndex).toBeGreaterThan(commentIndex);
  expect(squareLoopIndex).toBeGreaterThan(firstLayoutGuardIndex);
  expect(positionIndex).toBeGreaterThan(squareLoopIndex);
  expect(effectEndIndex).toBeGreaterThan(positionIndex);
  expect(layoutLoop).not.toContain("state.piece.get()");
  expect(sourcePath).toBeTruthy();
}
