import { useEffect, useRef } from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  importChessComGames,
  importLichessGames,
  type GameImportHttpClient
} from "../../../../../packages/core/src/index.ts";
import type { LinkedGameAccount } from "../../../../../packages/storage/src/game-review-store.ts";
import { DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES } from "../../../../../packages/storage/src/practice-store.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import { createPublicGameImportClient } from "../../platform/publicGameImportClient.ts";

export const AUTO_SYNC_STALE_MS = DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES * 60 * 1000;

export function linkedAccountsNeedingAutoSync(
  accounts: readonly LinkedGameAccount[],
  nowMs: number,
  staleMs: number = AUTO_SYNC_STALE_MS
): LinkedGameAccount[] {
  const effectiveStaleMs = Math.max(0, staleMs);
  return accounts.filter((account) => {
    if (!account.lastSyncedAt) {
      return true;
    }
    const lastSyncedMs = Date.parse(account.lastSyncedAt);
    if (!Number.isFinite(lastSyncedMs)) {
      return true;
    }
    return nowMs - lastSyncedMs >= effectiveStaleMs;
  });
}

const INITIAL_LAUNCH_DELAY_MS = 3500;
const FOREGROUND_RESUME_DELAY_MS = 2000;
const INTER_ACCOUNT_YIELD_MS = 100;
const BACKGROUND_INITIAL_SYNC_MAX_GAMES = 50;
const BACKGROUND_INCREMENTAL_SYNC_MAX_GAMES = 25;

export interface UseBackgroundGamesAutoSyncParams {
  service: PracticeService;
  getNowMs: () => number;
  /** Skip opportunistic sync while active gameplay or analysis is running. */
  paused?: boolean;
  /** Disable entirely (e.g. when running inside isolated previews). */
  disabled?: boolean;
  /** Optional injected HTTP client for deterministic tests. */
  httpClient?: GameImportHttpClient;
  /** Override launch delay for tests (default: 2500ms). */
  launchDelayMs?: number;
  /** Called ONLY when at least one new or updated game was imported. */
  onGamesMutated?: () => void;
}

/**
 * Low-priority, quiet app-launch and foreground-resume games sync.
 * Runs after startup interactions settle without waiting for the user to open the Games tab,
 * respects `autoSyncCooldownMinutes`, yields between accounts, never surfaces error banners,
 * and only triggers a UI refresh when new/updated games are actually stored.
 */
export function useBackgroundGamesAutoSync({
  service,
  getNowMs,
  paused = false,
  disabled = false,
  httpClient,
  launchDelayMs = INITIAL_LAUNCH_DELAY_MS,
  onGamesMutated
}: UseBackgroundGamesAutoSyncParams): void {
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const getNowMsRef = useRef(getNowMs);
  getNowMsRef.current = getNowMs;
  const onGamesMutatedRef = useRef(onGamesMutated);
  onGamesMutatedRef.current = onGamesMutated;
  const httpClientPropRef = useRef(httpClient);
  httpClientPropRef.current = httpClient;
  const defaultHttpClientRef = useRef<GameImportHttpClient | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;

    const runQuietSync = async (): Promise<void> => {
      if (!mountedRef.current || pausedRef.current || inFlightRef.current) {
        return;
      }
      const configuredMinutes =
        service.getSettings().gameReview?.autoSyncCooldownMinutes ??
        DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES;
      if (configuredMinutes <= 0) {
        return;
      }
      const cooldownMs = configuredMinutes * 60 * 1000;
      const nowMs = getNowMsRef.current();
      const staleAccounts = linkedAccountsNeedingAutoSync(
        service.listLinkedAccounts(),
        nowMs,
        cooldownMs
      );
      if (staleAccounts.length === 0) {
        return;
      }

      const client =
        httpClientPropRef.current ??
        (defaultHttpClientRef.current ??= createPublicGameImportClient());

      inFlightRef.current = true;
      let totalChanged = 0;
      try {
        for (let i = 0; i < staleAccounts.length; i += 1) {
          if (!mountedRef.current || pausedRef.current) {
            break;
          }
          const account = staleAccounts[i]!;
          const maxGames = account.lastSyncedAt
            ? BACKGROUND_INCREMENTAL_SYNC_MAX_GAMES
            : BACKGROUND_INITIAL_SYNC_MAX_GAMES;
          try {
            const drafts =
              account.platform === "chess_com"
                ? await importChessComGames(client, {
                    username: account.username,
                    maxGames,
                    ...(account.lastSyncedAt ? { since: account.lastSyncedAt } : {})
                  })
                : await importLichessGames(client, {
                    username: account.username,
                    maxGames,
                    ...(account.lastSyncedAt ? { since: account.lastSyncedAt } : {})
                  });
            if (!mountedRef.current) {
              break;
            }
            const syncedAt = new Date(getNowMsRef.current()).toISOString();
            const result = service.upsertImportedGames(drafts, syncedAt);
            service.upsertLinkedAccount({
              platform: account.platform,
              username: account.username,
              lastSyncedAt: syncedAt,
              createdAt: account.createdAt
            });
            totalChanged += result.inserted + result.updated;
          } catch {
            // Quiet opportunistic sync never surfaces blocking banners on transient errors.
          }
          if (i + 1 < staleAccounts.length && mountedRef.current) {
            await new Promise<void>((resolve) => setTimeout(resolve, INTER_ACCOUNT_YIELD_MS));
          }
        }
        if (mountedRef.current && totalChanged > 0) {
          onGamesMutatedRef.current?.();
        }
      } finally {
        inFlightRef.current = false;
      }
    };

    const scheduleSync = (delayMs: number): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      timer = setTimeout(() => {
        timer = null;
        if (!mountedRef.current || pausedRef.current) {
          return;
        }
        void runQuietSync();
      }, delayMs);
    };

    scheduleSync(launchDelayMs);

    let prevAppState: AppStateStatus = AppState.currentState ?? "active";
    const subscription = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      const wasBackgrounded = prevAppState === "background" || prevAppState === "inactive";
      prevAppState = nextState;
      if (wasBackgrounded && nextState === "active") {
        scheduleSync(FOREGROUND_RESUME_DELAY_MS);
      }
    });

    return () => {
      subscription.remove();
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [disabled, launchDelayMs, service]);
}
