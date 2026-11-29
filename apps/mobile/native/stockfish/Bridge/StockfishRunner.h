#pragma once

#include <functional>
#include <memory>
#include <string>

namespace Chessticize::StockfishBridge {

class StockfishRunner {
 public:
  StockfishRunner(
      std::function<void(std::string)> emitLine,
      std::string bigNetworkPath,
      std::string smallNetworkPath);
  ~StockfishRunner();

  StockfishRunner(const StockfishRunner&) = delete;
  StockfishRunner& operator=(const StockfishRunner&) = delete;

  void handle(const std::string& command);

  std::unique_ptr<StockfishRunner> spawnSharedWorker(
      std::function<void(std::string)> emitLine,
      unsigned int threads = 1,
      unsigned int hashMb = 16) const;

  static unsigned int recommendedBatchWorkers();

 private:
  class Impl;
  explicit StockfishRunner(std::unique_ptr<Impl> impl);
  std::unique_ptr<Impl> impl_;
};

}  // namespace Chessticize::StockfishBridge
