#import "NativeStockfishEngine.h"

#import <UIKit/UIKit.h>
#import <os/lock.h>

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "../../../native/stockfish/Bridge/StockfishRunner.h"

using Chessticize::StockfishBridge::StockfishRunner;

namespace {

constexpr NSString* StockfishLineEvent = @"StockfishEngineLine";
constexpr NSString* StockfishWorkerLineEvent = @"StockfishWorkerLine";
constexpr NSString* StockfishBatchLimitEvent = @"StockfishBatchLimitChanged";
constexpr uint64_t kFlagshipMinMemoryBytes = 5500ULL * 1024ULL * 1024ULL;

unsigned int recommendedBatchWorkersForCurrentDeviceState() {
  NSProcessInfo* info = [NSProcessInfo processInfo];
  const NSUInteger cores = info.processorCount;
  const unsigned long long ramBytes = info.physicalMemory;

  unsigned int baseWorkers = 1;
  if (cores >= 6 && ramBytes >= kFlagshipMinMemoryBytes) {
    baseWorkers = 4;
  } else if (cores >= 6) {
    baseWorkers = 3;
  } else if (cores >= 4) {
    baseWorkers = 2;
  }

  if (info.isLowPowerModeEnabled) {
    return 1;
  }

  switch (info.thermalState) {
    case NSProcessInfoThermalStateSerious:
    case NSProcessInfoThermalStateCritical:
      return 1;
    case NSProcessInfoThermalStateFair:
      return std::min(baseWorkers, 2u);
    case NSProcessInfoThermalStateNominal:
    default:
      return baseWorkers;
  }
}

struct LineCoalescer {
  os_unfair_lock lock = OS_UNFAIR_LOCK_INIT;
  NSMutableArray<NSString*>* pending = nil;
  BOOL flushScheduled = NO;

  LineCoalescer() : pending([[NSMutableArray alloc] initWithCapacity:8]) {}
};

std::string toStdString(NSString* value) {
  return value == nil ? std::string() : std::string([value UTF8String]);
}

NSString* toNSString(std::string_view value) {
  return [[NSString alloc] initWithBytes:value.data()
                                  length:value.size()
                                encoding:NSUTF8StringEncoding];
}

void setFailureReason(NSString** failureReason, NSString* reason) {
  if (failureReason != nullptr) {
    *failureReason = reason;
  }
}

bool loadBundledNetworkPaths(
    std::vector<std::string>* networkPaths,
    NSString** failureReason) {
  NSString* manifestPath = [[NSBundle mainBundle] pathForResource:@"stockfish-artifacts" ofType:@"json"];
  if (manifestPath == nil) {
    setFailureReason(failureReason, @"The Stockfish artifact manifest is missing from the app bundle.");
    return false;
  }

  NSError* readError = nil;
  NSData* manifestData = [NSData dataWithContentsOfFile:manifestPath
                                                options:0
                                                  error:&readError];
  if (manifestData == nil) {
    setFailureReason(failureReason, readError.localizedDescription);
    return false;
  }

  NSError* parseError = nil;
  id root = [NSJSONSerialization JSONObjectWithData:manifestData options:0 error:&parseError];
  if (![root isKindOfClass:[NSDictionary class]]) {
    setFailureReason(
        failureReason,
        parseError.localizedDescription ?: @"The Stockfish artifact manifest is invalid.");
    return false;
  }

  id declaredNetworks = [(NSDictionary*)root objectForKey:@"nnue"];
  if (![declaredNetworks isKindOfClass:[NSArray class]] || [(NSArray*)declaredNetworks count] != 2) {
    setFailureReason(
        failureReason,
        @"The Stockfish artifact manifest must declare the big and small NNUE networks.");
    return false;
  }

  NSRegularExpression* canonicalName = [NSRegularExpression
      regularExpressionWithPattern:@"^nn-[a-f0-9]{12}\\.nnue$"
                           options:0
                             error:nil];
  for (id relativePath in (NSArray*)declaredNetworks) {
    if (![relativePath isKindOfClass:[NSString class]]) {
      setFailureReason(failureReason, @"The Stockfish artifact manifest contains an invalid NNUE path.");
      return false;
    }
    NSString* fileName = [(NSString*)relativePath lastPathComponent];
    NSRange fullRange = NSMakeRange(0, fileName.length);
    if ([canonicalName numberOfMatchesInString:fileName options:0 range:fullRange] != 1) {
      setFailureReason(failureReason, @"The Stockfish artifact manifest contains an invalid NNUE filename.");
      return false;
    }
    NSString* bundledPath = [[NSBundle mainBundle] pathForResource:fileName ofType:nil];
    if (bundledPath == nil) {
      setFailureReason(
          failureReason,
          [NSString stringWithFormat:@"The bundled Stockfish NNUE network %@ is missing.", fileName]);
      return false;
    }
    networkPaths->push_back(toStdString(bundledPath));
  }
  return true;
}

}  // namespace

struct WorkerSlot {
  dispatch_queue_t queue;
  std::shared_ptr<StockfishRunner> runner;
  std::shared_ptr<LineCoalescer> coalescer;
};

@implementation NativeStockfishEngine {
  dispatch_queue_t _engineQueue;
  std::unique_ptr<StockfishRunner> _runner;
  std::shared_ptr<LineCoalescer> _primaryCoalescer;
  std::unordered_map<int, WorkerSlot> _workers;
  id _memoryWarningObserver;
  id _thermalStateObserver;
  id _powerStateObserver;
  std::atomic<unsigned int> _lastEmittedBatchLimit;
}

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (instancetype)init {
  if ((self = [super init])) {
    _engineQueue = dispatch_queue_create("app.chessticize.stockfish", DISPATCH_QUEUE_SERIAL);
    _primaryCoalescer = std::make_shared<LineCoalescer>();
    _lastEmittedBatchLimit.store(recommendedBatchWorkersForCurrentDeviceState(), std::memory_order_relaxed);
    __weak NativeStockfishEngine* weakSelf = self;
    NSNotificationCenter* center = [NSNotificationCenter defaultCenter];
    _memoryWarningObserver = [center
        addObserverForName:UIApplicationDidReceiveMemoryWarningNotification
                    object:nil
                     queue:nil
                usingBlock:^(__unused NSNotification* note) {
                  NativeStockfishEngine* strongSelf = weakSelf;
                  if (strongSelf == nil) {
                    return;
                  }
                  dispatch_async(strongSelf->_engineQueue, ^{
                    [strongSelf tearDownAllWorkersLocked];
                  });
                }];
    void (^onThermalOrPowerChange)(NSNotification*) = ^(__unused NSNotification* note) {
      NativeStockfishEngine* strongSelf = weakSelf;
      if (strongSelf == nil) {
        return;
      }
      [strongSelf emitBatchLimitIfChanged];
    };
    _thermalStateObserver = [center
        addObserverForName:NSProcessInfoThermalStateDidChangeNotification
                    object:nil
                     queue:nil
                usingBlock:onThermalOrPowerChange];
    _powerStateObserver = [center
        addObserverForName:NSProcessInfoPowerStateDidChangeNotification
                    object:nil
                     queue:nil
                usingBlock:onThermalOrPowerChange];
  }
  return self;
}

- (void)dealloc {
  NSNotificationCenter* center = [NSNotificationCenter defaultCenter];
  if (_memoryWarningObserver != nil) {
    [center removeObserver:_memoryWarningObserver];
    _memoryWarningObserver = nil;
  }
  if (_thermalStateObserver != nil) {
    [center removeObserver:_thermalStateObserver];
    _thermalStateObserver = nil;
  }
  if (_powerStateObserver != nil) {
    [center removeObserver:_powerStateObserver];
    _powerStateObserver = nil;
  }
}

- (void)emitBatchLimitIfChanged {
  const unsigned int nextLimit = recommendedBatchWorkersForCurrentDeviceState();
  const unsigned int prevLimit =
      _lastEmittedBatchLimit.exchange(nextLimit, std::memory_order_relaxed);
  if (prevLimit == nextLimit) {
    return;
  }
  __weak NativeStockfishEngine* weakSelf = self;
  dispatch_async(dispatch_get_main_queue(), ^{
    NativeStockfishEngine* strongSelf = weakSelf;
    if (strongSelf == nil) {
      return;
    }
    [strongSelf sendEventWithName:StockfishBatchLimitEvent
                             body:@{ @"recommendedWorkers": @(nextLimit) }];
  });
}

- (void)enqueueCoalescedLine:(NSString*)nativeLine
                   coalescer:(const std::shared_ptr<LineCoalescer>&)coalescer
                   eventName:(NSString*)eventName
                    workerId:(int)workerId {
  if (nativeLine == nil || !coalescer) {
    return;
  }
  BOOL shouldSchedule = NO;
  os_unfair_lock_lock(&coalescer->lock);
  [coalescer->pending addObject:nativeLine];
  if (!coalescer->flushScheduled) {
    coalescer->flushScheduled = YES;
    shouldSchedule = YES;
  }
  os_unfair_lock_unlock(&coalescer->lock);

  if (!shouldSchedule) {
    return;
  }
  __weak NativeStockfishEngine* weakSelf = self;
  std::shared_ptr<LineCoalescer> captured = coalescer;
  dispatch_async(dispatch_get_main_queue(), ^{
    NativeStockfishEngine* strongSelf = weakSelf;
    NSArray<NSString*>* batch = nil;
    os_unfair_lock_lock(&captured->lock);
    if (captured->pending.count > 0) {
      batch = [captured->pending copy];
      [captured->pending removeAllObjects];
    }
    captured->flushScheduled = NO;
    os_unfair_lock_unlock(&captured->lock);

    if (strongSelf == nil || batch == nil || batch.count == 0) {
      return;
    }
    NSDictionary* body = workerId > 0
        ? @{ @"workerId": @(workerId), @"lines": batch }
        : @{ @"lines": batch };
    [strongSelf sendEventWithName:eventName body:body];
  });
}

- (void)tearDownAllWorkersLocked {
  for (auto& entry : _workers) {
    dispatch_queue_t workerQueue = entry.second.queue;
    std::shared_ptr<StockfishRunner> runner = std::move(entry.second.runner);
    if (runner) {
      dispatch_async(workerQueue, ^{
        runner->handle("stop");
      });
    }
  }
  _workers.clear();
}

- (BOOL)ensurePrimaryRunnerLockedWithFailureReason:(NSString**)failureReason
                                           created:(BOOL*)createdOut {
  BOOL created = self->_runner == nullptr;
  if (createdOut != nullptr) {
    *createdOut = created;
  }
  if (!created) {
    return YES;
  }
  std::vector<std::string> networkPaths;
  if (!loadBundledNetworkPaths(&networkPaths, failureReason)) {
    return NO;
  }
  __weak NativeStockfishEngine* weakSelf = self;
  std::shared_ptr<LineCoalescer> coalescer = self->_primaryCoalescer;
  self->_runner = std::make_unique<StockfishRunner>(
      [weakSelf, coalescer](std::string line) {
        NativeStockfishEngine* strongSelf = weakSelf;
        if (strongSelf == nil) {
          return;
        }
        [strongSelf enqueueCoalescedLine:toNSString(line)
                               coalescer:coalescer
                               eventName:StockfishLineEvent
                                workerId:0];
      },
      networkPaths[0],
      networkPaths[1]);
  return YES;
}

- (NSArray<NSString*>*)supportedEvents {
  return @[ StockfishLineEvent, StockfishWorkerLineEvent, StockfishBatchLimitEvent ];
}

RCT_REMAP_METHOD(start,
                 startWithResolver:(RCTPromiseResolveBlock)resolve
                 rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(_engineQueue, ^{
    @try {
      BOOL created = NO;
      NSString* failureReason = nil;
      if (![self ensurePrimaryRunnerLockedWithFailureReason:&failureReason created:&created]) {
        reject(@"stockfish_start_failed", failureReason, nil);
        return;
      }
      resolve(@(created));
    } @catch (NSException* exception) {
      reject(@"stockfish_start_failed", exception.reason, nil);
    }
  });
}

RCT_REMAP_METHOD(getRecommendedBatchWorkers,
                 getRecommendedBatchWorkersWithResolver:(RCTPromiseResolveBlock)resolve
                 rejecter:(__unused RCTPromiseRejectBlock)reject) {
  const unsigned int limit = recommendedBatchWorkersForCurrentDeviceState();
  _lastEmittedBatchLimit.store(limit, std::memory_order_relaxed);
  resolve(@(limit));
}

RCT_REMAP_METHOD(startWorker,
                 startWorker:(nonnull NSNumber*)workerIdNumber
                 threads:(nonnull NSNumber*)threadsNumber
                 hashMb:(nonnull NSNumber*)hashMbNumber
                 resolver:(RCTPromiseResolveBlock)resolve
                 rejecter:(RCTPromiseRejectBlock)reject) {
  const int workerId = [workerIdNumber intValue];
  const unsigned int threads = std::max(1, [threadsNumber intValue]);
  const unsigned int hashMb = std::max(1, [hashMbNumber intValue]);

  dispatch_async(_engineQueue, ^{
    @try {
      BOOL primaryCreated = NO;
      NSString* failureReason = nil;
      if (![self ensurePrimaryRunnerLockedWithFailureReason:&failureReason created:&primaryCreated]) {
        reject(@"stockfish_start_failed", failureReason, nil);
        return;
      }
      if (workerId <= 0) {
        resolve(@(primaryCreated));
        return;
      }
      if (self->_workers.find(workerId) != self->_workers.end()) {
        resolve(@NO);
        return;
      }
      std::string queueLabel = "app.chessticize.stockfish.worker." + std::to_string(workerId);
      dispatch_queue_t workerQueue =
          dispatch_queue_create(queueLabel.c_str(), DISPATCH_QUEUE_SERIAL);
      std::shared_ptr<LineCoalescer> coalescer = std::make_shared<LineCoalescer>();
      __weak NativeStockfishEngine* weakSelf = self;
      auto worker = self->_runner->spawnSharedWorker(
          [weakSelf, workerId, coalescer](std::string line) {
            NativeStockfishEngine* strongSelf = weakSelf;
            if (strongSelf == nil) {
              return;
            }
            [strongSelf enqueueCoalescedLine:toNSString(line)
                                   coalescer:coalescer
                                   eventName:StockfishWorkerLineEvent
                                    workerId:workerId];
          },
          threads,
          hashMb);
      std::shared_ptr<StockfishRunner> sharedWorker(worker.release());
      self->_workers.emplace(
          workerId, WorkerSlot{ workerQueue, std::move(sharedWorker), std::move(coalescer) });
      resolve(@YES);
    } @catch (NSException* exception) {
      reject(@"stockfish_worker_start_failed", exception.reason, nil);
    }
  });
}

RCT_EXPORT_METHOD(send:(NSString*)command) {
  std::string nativeCommand = toStdString(command);
  dispatch_async(_engineQueue, ^{
    if (self->_runner == nullptr) {
      return;
    }
    self->_runner->handle(nativeCommand);
  });
}

RCT_EXPORT_METHOD(sendToWorker:(nonnull NSNumber*)workerIdNumber command:(NSString*)command) {
  const int workerId = [workerIdNumber intValue];
  std::string nativeCommand = toStdString(command);
  dispatch_async(_engineQueue, ^{
    if (workerId <= 0) {
      if (self->_runner != nullptr) {
        self->_runner->handle(nativeCommand);
      }
      return;
    }
    auto it = self->_workers.find(workerId);
    if (it == self->_workers.end() || it->second.runner == nullptr) {
      return;
    }
    std::shared_ptr<StockfishRunner> worker = it->second.runner;
    dispatch_queue_t workerQueue = it->second.queue;
    dispatch_async(workerQueue, ^{
      worker->handle(nativeCommand);
    });
  });
}

RCT_EXPORT_METHOD(terminateWorker:(nonnull NSNumber*)workerIdNumber) {
  const int workerId = [workerIdNumber intValue];
  dispatch_async(_engineQueue, ^{
    if (workerId <= 0) {
      return;
    }
    auto it = self->_workers.find(workerId);
    if (it == self->_workers.end()) {
      return;
    }
    dispatch_queue_t workerQueue = it->second.queue;
    std::shared_ptr<StockfishRunner> runner = std::move(it->second.runner);
    self->_workers.erase(it);
    if (runner) {
      dispatch_async(workerQueue, ^{
        runner->handle("stop");
      });
    }
  });
}

RCT_EXPORT_METHOD(terminate) {
  dispatch_async(_engineQueue, ^{
    [self tearDownAllWorkersLocked];
    self->_runner.reset();
  });
}

@end
