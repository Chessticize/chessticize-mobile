#import "NativeStockfishEngine.h"

#import <UIKit/UIKit.h>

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
};

@implementation NativeStockfishEngine {
  dispatch_queue_t _engineQueue;
  std::unique_ptr<StockfishRunner> _runner;
  std::unordered_map<int, WorkerSlot> _workers;
  id _memoryWarningObserver;
}

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (instancetype)init {
  if ((self = [super init])) {
    _engineQueue = dispatch_queue_create("app.chessticize.stockfish", DISPATCH_QUEUE_SERIAL);
    __weak NativeStockfishEngine* weakSelf = self;
    _memoryWarningObserver = [[NSNotificationCenter defaultCenter]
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
  }
  return self;
}

- (void)dealloc {
  if (_memoryWarningObserver != nil) {
    [[NSNotificationCenter defaultCenter] removeObserver:_memoryWarningObserver];
    _memoryWarningObserver = nil;
  }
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
  self->_runner = std::make_unique<StockfishRunner>(
      [weakSelf](std::string line) {
        NativeStockfishEngine* strongSelf = weakSelf;
        if (strongSelf == nil) {
          return;
        }
        NSString* nativeLine = toNSString(line);
        dispatch_async(dispatch_get_main_queue(), ^{
          [strongSelf sendEventWithName:StockfishLineEvent body:@{ @"line": nativeLine }];
        });
      },
      networkPaths[0],
      networkPaths[1]);
  return YES;
}

- (NSArray<NSString*>*)supportedEvents {
  return @[ StockfishLineEvent, StockfishWorkerLineEvent ];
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
  resolve(@(StockfishRunner::recommendedBatchWorkers()));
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
      __weak NativeStockfishEngine* weakSelf = self;
      auto worker = self->_runner->spawnSharedWorker(
          [weakSelf, workerId](std::string line) {
            NativeStockfishEngine* strongSelf = weakSelf;
            if (strongSelf == nil) {
              return;
            }
            NSString* nativeLine = toNSString(line);
            dispatch_async(dispatch_get_main_queue(), ^{
              [strongSelf sendEventWithName:StockfishWorkerLineEvent
                                       body:@{ @"workerId": @(workerId), @"line": nativeLine }];
            });
          },
          threads,
          hashMb);
      std::shared_ptr<StockfishRunner> sharedWorker(worker.release());
      self->_workers.emplace(workerId, WorkerSlot{ workerQueue, std::move(sharedWorker) });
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
