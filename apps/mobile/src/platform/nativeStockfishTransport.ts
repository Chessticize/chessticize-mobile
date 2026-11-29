// Mobile platform adapter; kept outside the backend/domain seam.
import { NativeEventEmitter, NativeModules } from "react-native";
import type { UciEngineTransport } from "../../../../packages/core/src/index.ts";

const STOCKFISH_LINE_EVENT = "StockfishEngineLine";
const STOCKFISH_WORKER_LINE_EVENT = "StockfishWorkerLine";
const STOCKFISH_BATCH_LIMIT_EVENT = "StockfishBatchLimitChanged";

type NativeStockfishEngineModule = {
  start: () => Promise<boolean | void>;
  send: (command: string) => void;
  terminate: () => void;
  getRecommendedBatchWorkers?: () => Promise<number>;
  startWorker?: (workerId: number, threads: number, hashMb: number) => Promise<boolean | void>;
  sendToWorker?: (workerId: number, command: string) => void;
  terminateWorker?: (workerId: number) => void;
};

type StockfishLinePayload = {
  line?: string;
  lines?: readonly string[];
};

type StockfishWorkerLinePayload = StockfishLinePayload & {
  workerId?: number;
};

let singletonTransport: UciEngineTransport | null = null;
let singletonEmitter: NativeEventEmitter | null = null;
let singletonEmitterModule: NativeStockfishEngineModule | null = null;
let workerRouterSubscription: { remove: () => void } | null = null;
const workerListenersById = new Map<number, Set<(line: string) => void>>();
let prewarmPromise: Promise<boolean> | null = null;
let prewarmReady = false;
let singletonNativeStart: (() => Promise<boolean | void>) | null = null;

function dispatchLinePayload(
  payload: StockfishLinePayload,
  listener: (line: string) => void
): void {
  if (Array.isArray(payload.lines)) {
    for (const line of payload.lines) {
      if (typeof line === "string") {
        listener(line);
      }
    }
    return;
  }
  if (typeof payload.line === "string") {
    listener(payload.line);
  }
}

function getNativeStockfishModule(): NativeStockfishEngineModule | null {
  const nativeModule = NativeModules?.NativeStockfishEngine as NativeStockfishEngineModule | undefined;
  if (!nativeModule || typeof nativeModule.start !== "function" || typeof nativeModule.send !== "function") {
    return null;
  }
  return nativeModule;
}

function resetWorkerRouter(): void {
  workerRouterSubscription?.remove();
  workerRouterSubscription = null;
  workerListenersById.clear();
}

function getStockfishEmitter(nativeModule: NativeStockfishEngineModule): NativeEventEmitter {
  if (!singletonEmitter || singletonEmitterModule !== nativeModule) {
    resetWorkerRouter();
    singletonEmitter = new NativeEventEmitter(nativeModule as never);
    singletonEmitterModule = nativeModule;
  }
  return singletonEmitter;
}

function ensureWorkerRouter(nativeModule: NativeStockfishEngineModule): void {
  const emitter = getStockfishEmitter(nativeModule);
  if (workerRouterSubscription) {
    return;
  }
  workerRouterSubscription = emitter.addListener(
    STOCKFISH_WORKER_LINE_EVENT,
    (event: StockfishWorkerLinePayload) => {
      const workerId = event.workerId;
      if (typeof workerId !== "number") {
        return;
      }
      const listeners = workerListenersById.get(workerId);
      if (!listeners || listeners.size === 0) {
        return;
      }
      for (const listener of listeners) {
        dispatchLinePayload(event, listener);
      }
    }
  );
}

export function createNativeStockfishTransport(): UciEngineTransport | null {
  const nativeModule = getNativeStockfishModule();
  if (!nativeModule) {
    return null;
  }
  if (singletonTransport) {
    return singletonTransport;
  }

  const emitter = getStockfishEmitter(nativeModule);
  singletonNativeStart = () => nativeModule.start();
  singletonTransport = {
    start: () => nativeModule.start() as Promise<void>,
    send: (command: string) => nativeModule.send(command),
    onLine: (listener: (line: string) => void) => {
      const subscription = emitter.addListener(STOCKFISH_LINE_EVENT, (event: StockfishLinePayload) => {
        dispatchLinePayload(event, listener);
      });
      return () => subscription.remove();
    },
    terminate: () => {
      prewarmPromise = null;
      prewarmReady = false;
      singletonTransport = null;
      resetWorkerRouter();
      singletonEmitter = null;
      singletonEmitterModule = null;
      singletonNativeStart = null;
      nativeModule.terminate();
    }
  };
  return singletonTransport;
}

export function createNativeStockfishWorkerTransport(
  workerId: number,
  options: { threads?: number; hashMb?: number } = {}
): UciEngineTransport | null {
  const nativeModule = getNativeStockfishModule();
  if (
    !nativeModule ||
    typeof nativeModule.startWorker !== "function" ||
    typeof nativeModule.sendToWorker !== "function" ||
    typeof nativeModule.terminateWorker !== "function"
  ) {
    return null;
  }
  if (!Number.isInteger(workerId) || workerId <= 0) {
    return createNativeStockfishTransport();
  }

  const threads = Math.max(1, Math.floor(options.threads ?? 1));
  const hashMb = Math.max(1, Math.floor(options.hashMb ?? 16));

  return {
    start: () => nativeModule.startWorker!(workerId, threads, hashMb) as Promise<void>,
    send: (command: string) => nativeModule.sendToWorker!(workerId, command),
    onLine: (listener: (line: string) => void) => {
      ensureWorkerRouter(nativeModule);
      let bucket = workerListenersById.get(workerId);
      if (!bucket) {
        bucket = new Set();
        workerListenersById.set(workerId, bucket);
      }
      bucket.add(listener);
      return () => {
        const current = workerListenersById.get(workerId);
        if (current) {
          current.delete(listener);
          if (current.size === 0) {
            workerListenersById.delete(workerId);
          }
        }
        if (workerListenersById.size === 0 && workerRouterSubscription) {
          workerRouterSubscription.remove();
          workerRouterSubscription = null;
        }
      };
    },
    terminate: () => {
      workerListenersById.delete(workerId);
      if (workerListenersById.size === 0 && workerRouterSubscription) {
        workerRouterSubscription.remove();
        workerRouterSubscription = null;
      }
      nativeModule.terminateWorker!(workerId);
    }
  };
}

export function subscribeNativeStockfishBatchLimit(
  listener: (recommendedWorkers: number) => void
): () => void {
  const nativeModule = getNativeStockfishModule();
  if (!nativeModule) {
    return () => undefined;
  }
  const emitter = getStockfishEmitter(nativeModule);
  const subscription = emitter.addListener(
    STOCKFISH_BATCH_LIMIT_EVENT,
    (event: { recommendedWorkers?: number }) => {
      const count = event?.recommendedWorkers;
      if (typeof count === "number" && Number.isFinite(count) && count >= 1) {
        listener(Math.min(4, Math.floor(count)));
      }
    }
  );
  return () => subscription.remove();
}

export async function getRecommendedNativeStockfishBatchWorkers(): Promise<number> {
  const nativeModule = getNativeStockfishModule();
  if (!nativeModule || typeof nativeModule.getRecommendedBatchWorkers !== "function") {
    return 1;
  }
  try {
    const count = await nativeModule.getRecommendedBatchWorkers();
    if (typeof count === "number" && Number.isFinite(count) && count >= 1) {
      return Math.min(4, Math.floor(count));
    }
    return 1;
  } catch {
    return 1;
  }
}

export function prewarmNativeStockfishTransport(): Promise<boolean> {
  const transport = createNativeStockfishTransport();
  if (!transport) {
    return Promise.resolve(false);
  }
  if (prewarmPromise) {
    return prewarmPromise;
  }

  if (prewarmReady) {
    return cachePrewarmAttempt((async () => {
      try {
        const created = await singletonNativeStart?.();
        if (created !== true) {
          return true;
        }
        return runPrewarmHandshake(transport);
      } catch {
        return false;
      }
    })());
  }

  return cachePrewarmAttempt(runPrewarmHandshake(transport));
}

function runPrewarmHandshake(transport: UciEngineTransport): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let uciAcknowledged = false;
    let cleanup: (() => void) | null = null;
    const timer = setTimeout(() => {
      finish(false);
    }, 1500);

    function finish(result: boolean): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      cleanup?.();
      resolve(result);
    }

    cleanup = transport.onLine((line) => {
      if (line === "uciok" && !uciAcknowledged) {
        uciAcknowledged = true;
        transport.send("setoption name MultiPV value 3");
        transport.send("isready");
      } else if (line === "readyok" && uciAcknowledged) {
        finish(true);
      }
    });

    transport.start().then(
      () => {
        transport.send("uci");
      },
      () => {
        finish(false);
      }
    );
  });
}

function cachePrewarmAttempt(attempt: Promise<boolean>): Promise<boolean> {
  const cached = attempt.then((result) => {
    if (prewarmPromise === cached) {
      prewarmReady = result;
    }
    return result;
  }).finally(() => {
    if (prewarmPromise === cached) {
      prewarmPromise = null;
    }
  });
  prewarmPromise = cached;
  return cached;
}
