// Mobile platform adapter; kept outside the backend/domain seam.
import { NativeEventEmitter, NativeModules } from "react-native";
import type { UciEngineTransport } from "../../../../packages/core/src/index.ts";

const STOCKFISH_LINE_EVENT = "StockfishEngineLine";
const STOCKFISH_WORKER_LINE_EVENT = "StockfishWorkerLine";

type NativeStockfishEngineModule = {
  start: () => Promise<boolean | void>;
  send: (command: string) => void;
  terminate: () => void;
  getRecommendedBatchWorkers?: () => Promise<number>;
  startWorker?: (workerId: number, threads: number, hashMb: number) => Promise<boolean | void>;
  sendToWorker?: (workerId: number, command: string) => void;
  terminateWorker?: (workerId: number) => void;
};

let singletonTransport: UciEngineTransport | null = null;
let singletonEmitter: NativeEventEmitter | null = null;
let singletonEmitterModule: NativeStockfishEngineModule | null = null;
let prewarmPromise: Promise<boolean> | null = null;
let prewarmReady = false;
let singletonNativeStart: (() => Promise<boolean | void>) | null = null;

function getNativeStockfishModule(): NativeStockfishEngineModule | null {
  const nativeModule = NativeModules?.NativeStockfishEngine as NativeStockfishEngineModule | undefined;
  if (!nativeModule || typeof nativeModule.start !== "function" || typeof nativeModule.send !== "function") {
    return null;
  }
  return nativeModule;
}

function getStockfishEmitter(nativeModule: NativeStockfishEngineModule): NativeEventEmitter {
  if (!singletonEmitter || singletonEmitterModule !== nativeModule) {
    singletonEmitter = new NativeEventEmitter(nativeModule as never);
    singletonEmitterModule = nativeModule;
  }
  return singletonEmitter;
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
      const subscription = emitter.addListener(STOCKFISH_LINE_EVENT, (event: { line?: string }) => {
        if (typeof event.line === "string") {
          listener(event.line);
        }
      });
      return () => subscription.remove();
    },
    terminate: () => {
      prewarmPromise = null;
      prewarmReady = false;
      singletonTransport = null;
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
  const emitter = getStockfishEmitter(nativeModule);

  return {
    start: () => nativeModule.startWorker!(workerId, threads, hashMb) as Promise<void>,
    send: (command: string) => nativeModule.sendToWorker!(workerId, command),
    onLine: (listener: (line: string) => void) => {
      const subscription = emitter.addListener(
        STOCKFISH_WORKER_LINE_EVENT,
        (event: { workerId?: number; line?: string }) => {
          if (event.workerId === workerId && typeof event.line === "string") {
            listener(event.line);
          }
        }
      );
      return () => subscription.remove();
    },
    terminate: () => {
      nativeModule.terminateWorker!(workerId);
    }
  };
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
