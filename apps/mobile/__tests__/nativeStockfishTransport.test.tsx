import { NativeModules } from "react-native";
import {
  createNativeStockfishTransport,
  createNativeStockfishWorkerTransport,
  getRecommendedNativeStockfishBatchWorkers,
  prewarmNativeStockfishTransport,
  subscribeNativeStockfishBatchLimit
} from "../src/platform/nativeStockfishTransport";

type StockfishLineListener = (event: { line?: string }) => void;

describe("native Stockfish transport", () => {
  afterEach(() => {
    createNativeStockfishTransport()?.terminate();
    delete (NativeModules as Record<string, unknown>).NativeStockfishEngine;
  });

  it("falls back when the native module is absent", () => {
    expect(createNativeStockfishTransport()).toBeNull();
  });

  it("forwards UCI commands and native Stockfish output lines", async () => {
    const commands: string[] = [];
    const listeners = new Set<StockfishLineListener>();
    const start = jest.fn(async () => {});
    const send = jest.fn((command: string) => {
      commands.push(command);
    });
    const terminate = jest.fn();

    (NativeModules as Record<string, unknown>).NativeStockfishEngine = {
      start,
      send,
      terminate,
      __addListener: (eventName: string, listener: StockfishLineListener) => {
        expect(eventName).toBe("StockfishEngineLine");
        listeners.add(listener);
        return {
          remove: () => {
            listeners.delete(listener);
          }
        };
      }
    };

    const transport = createNativeStockfishTransport();
    expect(transport).not.toBeNull();

    const lines: string[] = [];
    const unsubscribe = transport!.onLine((line) => {
      lines.push(line);
    });

    await transport!.start();
    transport!.send("position fen 8/8/8/8/8/8/2Q5/k1K5 w - - 0 1");
    transport!.send("go depth 20");
    for (const listener of listeners) {
      listener({ line: "info depth 20 multipv 1 score mate 1 pv c2b1" });
      listener({ line: "bestmove c2b1" });
      listener({});
    }
    unsubscribe();
    for (const listener of listeners) {
      listener({ line: "info depth 20 multipv 2 score cp 42 pv c2a4" });
    }
    transport!.terminate();

    expect(start).toHaveBeenCalledTimes(1);
    expect(commands).toEqual(["position fen 8/8/8/8/8/8/2Q5/k1K5 w - - 0 1", "go depth 20"]);
    expect(lines).toEqual(["info depth 20 multipv 1 score mate 1 pv c2b1", "bestmove c2b1"]);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it("reuses the completed handshake while the singleton native runner stays alive", async () => {
    const commands: string[] = [];
    const listeners = new Set<StockfishLineListener>();
    const start = jest.fn(async () => false);
    const send = jest.fn((command: string) => {
      commands.push(command);
    });
    const terminate = jest.fn();

    (NativeModules as Record<string, unknown>).NativeStockfishEngine = {
      start,
      send,
      terminate,
      __addListener: (eventName: string, listener: StockfishLineListener) => {
        expect(eventName).toBe("StockfishEngineLine");
        listeners.add(listener);
        return {
          remove: () => {
            listeners.delete(listener);
          }
        };
      }
    };

    const prewarm = prewarmNativeStockfishTransport();
    await Promise.resolve();
    expect(commands).toEqual(["uci"]);
    for (const listener of listeners) {
      listener({ line: "uciok" });
    }
    expect(commands).toEqual(["uci", "setoption name MultiPV value 3", "isready"]);
    for (const listener of listeners) {
      listener({ line: "readyok" });
    }
    await expect(prewarm).resolves.toBe(true);
    await expect(prewarmNativeStockfishTransport()).resolves.toBe(true);

    expect(start).toHaveBeenCalledTimes(2);

    start.mockRejectedValueOnce(new Error("runner recreation failed"));
    await expect(prewarmNativeStockfishTransport()).resolves.toBe(false);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("repeats the UCI handshake when Activity recreation destroyed the native runner", async () => {
    const commands: string[] = [];
    const listeners = new Set<StockfishLineListener>();
    let runnerAlive = false;
    const start = jest.fn(async () => {
      const created = !runnerAlive;
      runnerAlive = true;
      return created;
    });

    (NativeModules as Record<string, unknown>).NativeStockfishEngine = {
      start,
      send: (command: string) => {
        commands.push(command);
      },
      terminate: jest.fn(() => {
        runnerAlive = false;
      }),
      __addListener: (_eventName: string, listener: StockfishLineListener) => {
        listeners.add(listener);
        return {
          remove: () => {
            listeners.delete(listener);
          }
        };
      }
    };

    const firstPrewarm = prewarmNativeStockfishTransport();
    await Promise.resolve();
    for (const listener of listeners) {
      listener({ line: "uciok" });
      listener({ line: "readyok" });
    }
    await expect(firstPrewarm).resolves.toBe(true);

    runnerAlive = false;
    const recreatedPrewarm = prewarmNativeStockfishTransport();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(commands.filter((command) => command === "uci")).toHaveLength(2);
    for (const listener of listeners) {
      listener({ line: "uciok" });
      listener({ line: "readyok" });
    }

    await expect(recreatedPrewarm).resolves.toBe(true);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("fails prewarming when the engine never completes the UCI handshake", async () => {
    jest.useFakeTimers();
    const listeners = new Set<StockfishLineListener>();

    (NativeModules as Record<string, unknown>).NativeStockfishEngine = {
      start: jest.fn(async () => {}),
      send: jest.fn(),
      terminate: jest.fn(),
      __addListener: (_eventName: string, listener: StockfishLineListener) => {
        listeners.add(listener);
        return {
          remove: () => {
            listeners.delete(listener);
          }
        };
      }
    };

    try {
      const prewarm = prewarmNativeStockfishTransport();
      await Promise.resolve();
      for (const listener of listeners) {
        listener({ line: "readyok" });
      }
      jest.advanceTimersByTime(1500);

      await expect(prewarm).resolves.toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("routes shared-NNUE worker commands and isolates StockfishWorkerLine events by workerId", async () => {
    const workerListeners = new Set<(event: { workerId?: number; line?: string }) => void>();
    const startWorker = jest.fn(async () => true);
    const sendToWorker = jest.fn();
    const terminateWorker = jest.fn();
    const getRecommendedBatchWorkers = jest.fn(async () => 3);

    (NativeModules as Record<string, unknown>).NativeStockfishEngine = {
      start: jest.fn(async () => true),
      send: jest.fn(),
      terminate: jest.fn(),
      startWorker,
      sendToWorker,
      terminateWorker,
      getRecommendedBatchWorkers,
      __addListener: (
        eventName: string,
        listener: (event: { workerId?: number; line?: string }) => void
      ) => {
        expect(eventName).toBe("StockfishWorkerLine");
        workerListeners.add(listener);
        return {
          remove: () => {
            workerListeners.delete(listener);
          }
        };
      }
    };

    await expect(getRecommendedNativeStockfishBatchWorkers()).resolves.toBe(3);

    const w1 = createNativeStockfishWorkerTransport(1, { threads: 1, hashMb: 16 });
    const w2 = createNativeStockfishWorkerTransport(2, { threads: 1, hashMb: 16 });
    expect(w1).not.toBeNull();
    expect(w2).not.toBeNull();

    const w1Lines: string[] = [];
    const w2Lines: string[] = [];
    const unsub1 = w1!.onLine((line) => w1Lines.push(line));
    const unsub2 = w2!.onLine((line) => w2Lines.push(line));

    await w1!.start();
    await w2!.start();
    w1!.send("go depth 10");
    w2!.send("go depth 12");

    for (const listener of workerListeners) {
      listener({ workerId: 1, line: "bestmove e2e4" });
      listener({ workerId: 2, line: "bestmove d2d4" });
    }

    unsub1();
    unsub2();
    w1!.terminate();
    w2!.terminate();

    expect(startWorker).toHaveBeenCalledWith(1, 1, 16);
    expect(startWorker).toHaveBeenCalledWith(2, 1, 16);
    expect(sendToWorker).toHaveBeenCalledWith(1, "go depth 10");
    expect(sendToWorker).toHaveBeenCalledWith(2, "go depth 12");
    expect(w1Lines).toEqual(["bestmove e2e4"]);
    expect(w2Lines).toEqual(["bestmove d2d4"]);
    expect(terminateWorker).toHaveBeenCalledWith(1);
    expect(terminateWorker).toHaveBeenCalledWith(2);
  });

  it("shares one native StockfishWorkerLine listener across workers, unpacks batched lines, and relays StockfishBatchLimitChanged", () => {
    let workerSubscriptionCount = 0;
    const workerListeners = new Set<(event: { workerId?: number; line?: string; lines?: string[] }) => void>();
    const limitListeners = new Set<(event: { recommendedWorkers?: number }) => void>();

    (NativeModules as Record<string, unknown>).NativeStockfishEngine = {
      start: jest.fn(async () => true),
      send: jest.fn(),
      terminate: jest.fn(),
      startWorker: jest.fn(async () => true),
      sendToWorker: jest.fn(),
      terminateWorker: jest.fn(),
      getRecommendedBatchWorkers: jest.fn(async () => 4),
      __addListener: (eventName: string, listener: (event: Record<string, unknown>) => void) => {
        if (eventName === "StockfishWorkerLine") {
          workerSubscriptionCount += 1;
          workerListeners.add(listener as never);
          return { remove: () => workerListeners.delete(listener as never) };
        }
        if (eventName === "StockfishBatchLimitChanged") {
          limitListeners.add(listener as never);
          return { remove: () => limitListeners.delete(listener as never) };
        }
        return { remove: () => undefined };
      }
    };

    const w1 = createNativeStockfishWorkerTransport(1);
    const w2 = createNativeStockfishWorkerTransport(2);
    const w3 = createNativeStockfishWorkerTransport(3);
    const received1: string[] = [];
    const received2: string[] = [];
    const unsub1 = w1!.onLine((line) => received1.push(line));
    const unsub2 = w2!.onLine((line) => received2.push(line));
    const unsub3 = w3!.onLine(() => undefined);

    // All three workers share a single NativeEventEmitter subscription
    expect(workerSubscriptionCount).toBe(1);

    for (const listener of workerListeners) {
      listener({
        workerId: 1,
        lines: ["info depth 13 multipv 1 score cp 20 pv e2e4", "bestmove e2e4"]
      });
      listener({ workerId: 2, line: "bestmove d2d4" });
    }

    expect(received1).toEqual([
      "info depth 13 multipv 1 score cp 20 pv e2e4",
      "bestmove e2e4"
    ]);
    expect(received2).toEqual(["bestmove d2d4"]);

    const limits: number[] = [];
    const unsubLimit = subscribeNativeStockfishBatchLimit((limit) => limits.push(limit));
    for (const listener of limitListeners) {
      listener({ recommendedWorkers: 2 });
      listener({ recommendedWorkers: 1 });
      listener({ recommendedWorkers: 8 }); // clamped to 4
    }
    expect(limits).toEqual([2, 1, 4]);

    unsubLimit();
    unsub1();
    unsub2();
    unsub3();
    expect(workerListeners.size).toBe(0);
  });
});
