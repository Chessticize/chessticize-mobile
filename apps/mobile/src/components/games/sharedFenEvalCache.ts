import {
  createBoundedFenEvalCache,
  type FenEvalCache
} from "../../../../../packages/core/src/index.ts";

const MAX_SHARED_FEN_CACHE_ENTRIES = 10_000;
const cacheByStore = new WeakMap<object, FenEvalCache>();

/**
 * Returns a shared, bounded Pass-1 FEN evaluation cache scoped to the given `store`
 * instance so single-game foreground review and background batch analysis share opening
 * transpositions across the session while keeping isolated test stores independent.
 */
export function getSharedFenEvalCacheForStore(store: object): FenEvalCache {
  let cache = cacheByStore.get(store);
  if (!cache) {
    cache = createBoundedFenEvalCache(MAX_SHARED_FEN_CACHE_ENTRIES);
    cacheByStore.set(store, cache);
  }
  return cache;
}
