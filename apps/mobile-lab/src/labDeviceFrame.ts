export type LabSafeAreaInsets = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type LabDeviceViewport = {
  width: number;
  height: number;
  insets: LabSafeAreaInsets;
};

export const LAB_DEVICE_VIEWPORTS = {
  compactPhone: {
    width: 320,
    height: 693,
    insets: { top: 47, right: 0, bottom: 34, left: 0 }
  },
  phonePortrait: {
    width: 402,
    height: 874,
    insets: { top: 62, right: 0, bottom: 34, left: 0 }
  },
  largePhone: {
    width: 430,
    height: 932,
    insets: { top: 59, right: 0, bottom: 34, left: 0 }
  },
  phoneLandscape: {
    width: 874,
    height: 402,
    insets: { top: 0, right: 62, bottom: 21, left: 62 }
  },
  tabletPortrait: {
    width: 820,
    height: 1180,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  regularWidth: {
    width: 1180,
    height: 820,
    insets: { top: 0, right: 0, bottom: 20, left: 0 }
  },
  // Full-screen iPad Pro 11-inch and 13-inch (M5) windows in both
  // orientations, for checking layouts on the two iPad sizes.
  ipad11Portrait: {
    width: 834,
    height: 1194,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  ipad11Landscape: {
    width: 1194,
    height: 834,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  ipad13Portrait: {
    width: 1032,
    height: 1376,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  ipad13Landscape: {
    width: 1376,
    height: 1032,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  // iPhone Duo outer display, with the measured 84-point hardware column on
  // the right (adaptivePracticeLayout.test.tsx).
  duoOuter: {
    width: 466,
    height: 678,
    insets: { top: 0, right: 84, bottom: 34, left: 0 }
  },
  // iPad Split View and Stage Manager windows. The simulator cannot resize
  // these headlessly, so the Lab is where their layouts are reviewed. Sizes
  // match the windows in adaptivePracticeLayout.test.tsx.
  splitViewHalf: {
    width: 684,
    height: 1032,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  splitViewThird: {
    width: 458,
    height: 1032,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  stageManagerShort: {
    width: 800,
    height: 600,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  // Active Run measured on the unfolded iOS 27.1 simulator: 2853 x 2007
  // pixels at 3x, right hardware column 84 points, bottom safe area 34.
  duoInnerLandscape: {
    width: 951,
    height: 669,
    insets: { top: 0, right: 84, bottom: 34, left: 0 }
  },
  // The other inner-display poses. Insets are not yet measured (Device Hub
  // drives fold and Split View), so these use the iPad-style status bar and
  // home indicator; adaptivePracticeLayout.test.tsx covers one-sided columns.
  duoInnerPortrait: {
    width: 669,
    height: 951,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  duoSplitViewHalf: {
    width: 475,
    height: 669,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  duoSplitViewThird: {
    width: 317,
    height: 669,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  },
  // Calibrated Android phone and tablet presets matching adaptivePracticeLayout.test.tsx.
  androidPhonePortrait: {
    width: 412,
    height: 915,
    insets: { top: 24, right: 0, bottom: 48, left: 0 }
  },
  androidTabletLandscape: {
    width: 1280,
    height: 800,
    insets: { top: 24, right: 0, bottom: 48, left: 0 }
  },
  androidTabletPortrait: {
    width: 800,
    height: 1280,
    insets: { top: 24, right: 0, bottom: 48, left: 0 }
  }
} as const satisfies Record<string, LabDeviceViewport>;

const deviceViewports = Object.values(LAB_DEVICE_VIEWPORTS);
const zeroInsets: LabSafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

type StorybookViewportGlobal = string | {
  value?: string;
  isRotated?: boolean;
};

export function labDeviceViewportForGlobal(
  viewportGlobal: StorybookViewportGlobal | undefined
): LabDeviceViewport | null {
  const viewportKey = typeof viewportGlobal === "string"
    ? viewportGlobal
    : viewportGlobal?.value;
  if (!viewportKey || !(viewportKey in LAB_DEVICE_VIEWPORTS)) {
    return null;
  }

  const selected = LAB_DEVICE_VIEWPORTS[
    viewportKey as keyof typeof LAB_DEVICE_VIEWPORTS
  ];
  const isRotated = typeof viewportGlobal !== "string"
    && viewportGlobal?.isRotated === true;
  if (!isRotated) {
    return selected;
  }

  const matchingOrientation = deviceViewports.find((candidate) => (
    candidate.width === selected.height && candidate.height === selected.width
  ));
  if (matchingOrientation) {
    return matchingOrientation;
  }

  return {
    width: selected.height,
    height: selected.width,
    insets: {
      top: selected.insets.left,
      right: selected.insets.top,
      bottom: selected.insets.right,
      left: selected.insets.bottom
    }
  };
}

export function labSafeAreaMetricsForViewport(width: number, height: number): {
  frame: { x: number; y: number; width: number; height: number };
  insets: LabSafeAreaInsets;
} {
  const roundedWidth = Math.round(width);
  const roundedHeight = Math.round(height);
  const profile = deviceViewports.find((candidate) => (
    candidate.width === roundedWidth && candidate.height === roundedHeight
  ));

  return {
    frame: { x: 0, y: 0, width, height },
    insets: { ...(profile?.insets ?? zeroInsets) }
  };
}
