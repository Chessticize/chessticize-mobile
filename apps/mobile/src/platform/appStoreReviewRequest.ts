import { NativeModules } from "react-native";

export interface AppStoreReviewRequestClient {
  /** Resolves true only when the native platform review flow is invoked. */
  requestReview(): Promise<boolean>;
  cancelReview?(): void;
  readonly firstStudyMs?: number;
  rememberStudy?(atMs: number): void;
}

type NativeAppStoreReviewRequestModule = {
  requestReview?: () => Promise<unknown>;
  cancelReview?: () => void;
  firstStudyMs?: number;
  rememberStudy?: (atMs: number) => void;
};

export class FakeAppStoreReviewRequestClient
implements AppStoreReviewRequestClient {
  requestCount = 0;
  firstStudyMs = 0;
  rememberStudy(atMs: number) {
    this.firstStudyMs = atMs;
  }

  async requestReview(): Promise<boolean> {
    this.requestCount += 1;
    return true;
  }
}

export function createNativeAppStoreReviewRequestClient(
  nativeModule: NativeAppStoreReviewRequestModule | undefined =
    NativeModules?.AppStoreReviewRequest as
      | NativeAppStoreReviewRequestModule
      | undefined
): AppStoreReviewRequestClient | null {
  if (!nativeModule || typeof nativeModule.requestReview !== "function") {
    return null;
  }
  let firstStudyMs = nativeModule.firstStudyMs ?? 0;
  return {
    get firstStudyMs() { return firstStudyMs; },
    rememberStudy(atMs) {
      nativeModule.rememberStudy?.(atMs);
      firstStudyMs = atMs;
    },
    cancelReview() { nativeModule.cancelReview?.(); },
    async requestReview(): Promise<boolean> {
      return await nativeModule.requestReview?.() === true;
    }
  };
}
