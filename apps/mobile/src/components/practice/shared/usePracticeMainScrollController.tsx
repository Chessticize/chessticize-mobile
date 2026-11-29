import { useCallback, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ScrollView } from "react-native";
import type { GestureType } from "react-native-gesture-handler";
import type {
  NativeRunReorderMeasureElement,
  NativeRunReorderScrollController,
  NativeRunReorderScrollSnapshot
} from "../home/PracticeHome.tsx";

// Owns the Practice main scroll view ref, layout/offset metrics, and the
// native Run-reorder gesture/auto-scroll controller bridge.
export function usePracticeMainScrollController() {
  const practiceMainScrollRef = useRef<ScrollView | null>(null);
  const [practiceScrollHandler, setPracticeScrollHandler] = useState<ScrollView | null>(null);
  const setPracticeMainScrollRef = useCallback((scrollView: ScrollView | null) => {
    practiceMainScrollRef.current = scrollView;
    if (scrollView) {
      setPracticeScrollHandler((current) => current === scrollView ? current : scrollView);
    }
  }, []);
  const practiceScrollGestureRef = useMemo<RefObject<GestureType | undefined>>(() => ({
    current: practiceScrollHandler
      ? practiceScrollHandler as unknown as GestureType
      : undefined
  }), [practiceScrollHandler]);
  const practiceMainScrollMetricsRef = useRef({
    contentHeight: 0,
    offsetY: 0,
    reorderWindowBottom: 0,
    reorderWindowTop: 0,
    viewportHeight: 0,
    windowBottom: 0,
    windowTop: 0
  });
  const nativeRunReorderScrollController = useMemo<NativeRunReorderScrollController>(() => ({
    scrollGestureRef: practiceScrollGestureRef,
    getSnapshot(): NativeRunReorderScrollSnapshot | null {
      const metrics = practiceMainScrollMetricsRef.current;
      if (
        metrics.viewportHeight <= 0
        || metrics.windowBottom <= metrics.windowTop
        || metrics.reorderWindowBottom <= metrics.reorderWindowTop
      ) {
        return null;
      }
      return { ...metrics };
    },
    refreshBounds(reorderElement?: NativeRunReorderMeasureElement | null): void {
      practiceMainScrollRef.current?.getNativeScrollRef()?.measureInWindow((_x, y, _width, height) => {
        const metrics = practiceMainScrollMetricsRef.current;
        metrics.windowTop = y;
        metrics.windowBottom = y + (height > 0 ? height : metrics.viewportHeight);
      });
      reorderElement?.measureInWindow((_x, y, _width, height) => {
        const metrics = practiceMainScrollMetricsRef.current;
        metrics.reorderWindowTop = y;
        metrics.reorderWindowBottom = y + height;
      });
    },
    scrollBy(deltaY: number): number {
      const metrics = practiceMainScrollMetricsRef.current;
      const maxOffsetY = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
      const reorderDeltaLimit = deltaY < 0
        ? Math.min(0, metrics.reorderWindowTop - metrics.windowTop)
        : Math.max(0, metrics.reorderWindowBottom - metrics.windowBottom);
      const boundedDeltaY = deltaY < 0
        ? Math.max(deltaY, reorderDeltaLimit)
        : Math.min(deltaY, reorderDeltaLimit);
      const nextOffsetY = Math.max(0, Math.min(maxOffsetY, metrics.offsetY + boundedDeltaY));
      const appliedDeltaY = nextOffsetY - metrics.offsetY;
      if (appliedDeltaY === 0 || !practiceMainScrollRef.current) {
        return 0;
      }
      metrics.offsetY = nextOffsetY;
      metrics.reorderWindowTop -= appliedDeltaY;
      metrics.reorderWindowBottom -= appliedDeltaY;
      practiceMainScrollRef.current.scrollTo({ animated: false, y: nextOffsetY });
      return appliedDeltaY;
    }
  }), [practiceScrollGestureRef]);

  return {
    nativeRunReorderScrollController,
    practiceMainScrollMetricsRef,
    practiceMainScrollRef,
    practiceScrollGestureRef,
    setPracticeMainScrollRef
  };
}
