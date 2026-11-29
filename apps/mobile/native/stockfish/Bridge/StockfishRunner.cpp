#include "StockfishRunner.h"

#include <algorithm>
#include <cctype>
#include <map>
#include <mutex>
#include <sstream>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include "../Stockfish/src/bitboard.h"
#include "../Stockfish/src/engine.h"
#include "../Stockfish/src/position.h"
#include "../Stockfish/src/search.h"
#include "../Stockfish/src/tune.h"
#include "../Stockfish/src/uci.h"
#include "../Stockfish/src/ucioption.h"

using namespace Stockfish;

namespace {

constexpr auto StartFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

std::once_flag stockfishInitFlag;

void initStockfishStatics() {
  std::call_once(stockfishInitFlag, [] {
    Bitboards::init();
    Position::init();
  });
}

std::vector<std::string> splitMoves(const std::string& movesText) {
  std::vector<std::string> moves;
  std::istringstream input(movesText);
  std::string move;
  while (input >> move) {
    moves.push_back(move);
  }
  return moves;
}

std::string toLowerCopy(std::string_view input) {
  std::string out(input);
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char ch) {
    return static_cast<char>(std::tolower(ch));
  });
  return out;
}

bool tryParseSilentInfoOption(const std::string& command, bool* enabledOut) {
  std::istringstream input(command);
  std::string token;
  if (!(input >> token) || token != "setoption") {
    return false;
  }
  if (!(input >> token) || toLowerCopy(token) != "name") {
    return false;
  }
  std::string name;
  while (input >> token) {
    if (toLowerCopy(token) == "value") {
      break;
    }
    if (!name.empty()) {
      name.push_back(' ');
    }
    name += token;
  }
  if (toLowerCopy(name) != "silentinfo") {
    return false;
  }
  std::string value;
  if (input >> value) {
    const std::string lower = toLowerCopy(value);
    if (enabledOut != nullptr) {
      *enabledOut = (lower == "true" || lower == "1" || lower == "yes" || lower == "on");
    }
  }
  return true;
}

}  // namespace

namespace Chessticize::StockfishBridge {

class StockfishRunner::Impl {
 public:
  Impl(
      std::function<void(std::string)> emitLine,
      const std::string& bigNetworkPath,
      const std::string& smallNetworkPath) :
      engine(std::nullopt),
      emit(std::move(emitLine)),
      bigPath(bigNetworkPath),
      smallPath(smallNetworkPath) {
    static std::once_flag tuneInitFlag;
    std::call_once(tuneInitFlag, [this] {
      Tune::init(engine.get_options());
    });
    configureCallbacks();
    setOption("EvalFile", bigNetworkPath);
    setOption("EvalFileSmall", smallNetworkPath);
    const unsigned int hwThreads = std::thread::hardware_concurrency();
    const unsigned int defaultThreads = hwThreads >= 2 ? 2 : 1;
    setOption("Threads", std::to_string(defaultThreads));
    setOption("Hash", "32");
  }

  Impl(
      std::function<void(std::string)> emitLine,
      std::shared_ptr<Engine::SharedNetworks> sharedNetworks,
      const std::string& bigNetworkPath,
      const std::string& smallNetworkPath,
      unsigned int threads,
      unsigned int hashMb) :
      engine(std::move(sharedNetworks), bigNetworkPath, smallNetworkPath),
      emit(std::move(emitLine)),
      bigPath(bigNetworkPath),
      smallPath(smallNetworkPath) {
    configureCallbacks();
    const unsigned int clampedThreads = std::max(1u, threads);
    const unsigned int clampedHash = std::max(1u, hashMb);
    if (clampedThreads != 1u) {
      setOption("Threads", std::to_string(clampedThreads));
    }
    if (clampedHash != 16u) {
      setOption("Hash", std::to_string(clampedHash));
    }
  }

  ~Impl() {
    engine.stop();
    engine.wait_for_search_finished();
  }

  std::unique_ptr<Impl> spawnSharedWorker(
      std::function<void(std::string)> emitLine,
      unsigned int threads,
      unsigned int hashMb) const {
    return std::make_unique<Impl>(
        std::move(emitLine),
        engine.get_shared_networks(),
        bigPath,
        smallPath,
        threads,
        hashMb);
  }

  void handle(const std::string& command) {
    std::istringstream input(command);
    std::string token;
    input >> token;

    if (token == "uci") {
      emit("id name Chessticize Stockfish 18");
      emit("option name SilentInfo type check default false");
      emit("uciok");
      return;
    }
    if (token == "isready") {
      emit("readyok");
      return;
    }
    if (token == "setoption") {
      engine.wait_for_search_finished();
      bool nextSilent = false;
      if (tryParseSilentInfoOption(command, &nextSilent)) {
        std::lock_guard<std::mutex> lock(bufferMutex);
        silentInfo = nextSilent;
        bufferedInfoLines.clear();
        bufferedNoMovesLine.clear();
        return;
      }
      engine.get_options().setoption(input);
      return;
    }
    if (token == "ucinewgame") {
      engine.search_clear();
      return;
    }
    if (token == "position") {
      applyPosition(command);
      return;
    }
    if (token == "go") {
      {
        std::lock_guard<std::mutex> lock(bufferMutex);
        bufferedInfoLines.clear();
        bufferedNoMovesLine.clear();
      }
      Search::LimitsType limits = UCIEngine::parse_limits(input);
      engine.go(limits);
      return;
    }
    if (token == "stop" || token == "quit") {
      engine.stop();
    }
  }

 private:
  Engine engine;
  std::function<void(std::string)> emit;
  std::string bigPath;
  std::string smallPath;
  std::mutex bufferMutex;
  bool silentInfo = false;
  std::map<int, std::string> bufferedInfoLines;
  std::string bufferedNoMovesLine;

  void configureCallbacks() {
    engine.set_on_iter([this](const Engine::InfoIter& info) {
      {
        std::lock_guard<std::mutex> lock(bufferMutex);
        if (silentInfo) {
          return;
        }
      }
      std::stringstream output;
      output << "info"
             << " depth " << info.depth
             << " currmove " << info.currmove
             << " currmovenumber " << info.currmovenumber;
      emit(output.str());
    });

    engine.set_on_update_no_moves([this](const Engine::InfoShort& info) {
      std::stringstream output;
      output << "info depth " << info.depth << " score " << UCIEngine::format_score(info.score);
      std::string line = output.str();
      {
        std::lock_guard<std::mutex> lock(bufferMutex);
        if (silentInfo) {
          bufferedNoMovesLine = std::move(line);
          return;
        }
      }
      emit(std::move(line));
    });

    engine.set_on_update_full([this](const Engine::InfoFull& info) {
      std::stringstream output;
      output << "info"
             << " depth " << info.depth
             << " seldepth " << info.selDepth
             << " multipv " << info.multiPV
             << " score " << UCIEngine::format_score(info.score);
      if (!info.bound.empty()) {
        output << " " << info.bound;
      }
      output << " nodes " << info.nodes
             << " nps " << info.nps
             << " hashfull " << info.hashfull
             << " tbhits " << info.tbHits
             << " time " << info.timeMs
             << " pv " << info.pv;
      std::string line = output.str();
      {
        std::lock_guard<std::mutex> lock(bufferMutex);
        if (silentInfo) {
          bufferedInfoLines[static_cast<int>(info.multiPV)] = std::move(line);
          return;
        }
      }
      emit(std::move(line));
    });

    engine.set_on_bestmove([this](std::string_view bestmove, std::string_view ponder) {
      std::vector<std::string> flushed;
      {
        std::lock_guard<std::mutex> lock(bufferMutex);
        if (silentInfo) {
          if (!bufferedInfoLines.empty()) {
            flushed.reserve(bufferedInfoLines.size());
            for (auto& entry : bufferedInfoLines) {
              flushed.push_back(std::move(entry.second));
            }
            bufferedInfoLines.clear();
            bufferedNoMovesLine.clear();
          } else if (!bufferedNoMovesLine.empty()) {
            flushed.push_back(std::move(bufferedNoMovesLine));
            bufferedNoMovesLine.clear();
          }
        }
      }
      for (auto& line : flushed) {
        emit(std::move(line));
      }
      std::string line = "bestmove " + std::string(bestmove);
      if (!ponder.empty()) {
        line += " ponder " + std::string(ponder);
      }
      emit(std::move(line));
    });

    engine.set_on_verify_networks([this](std::string_view message) {
      {
        std::lock_guard<std::mutex> lock(bufferMutex);
        if (silentInfo) {
          return;
        }
      }
      std::istringstream lines{std::string(message)};
      std::string line;
      while (std::getline(lines, line)) {
        if (!line.empty()) {
          emit("info string " + line);
        }
      }
    });
  }

  void setOption(const std::string& name, const std::string& value) {
    std::istringstream option("name " + name + " value " + value);
    engine.get_options().setoption(option);
  }

  void applyPosition(const std::string& command) {
    engine.wait_for_search_finished();
    const std::string fenPrefix = "position fen ";
    const std::string startposPrefix = "position startpos";
    const std::string movesMarker = " moves ";

    if (command.rfind(fenPrefix, 0) == 0) {
      std::string fenAndMoves = command.substr(fenPrefix.size());
      std::vector<std::string> moves;
      const size_t movesIndex = fenAndMoves.find(movesMarker);
      if (movesIndex != std::string::npos) {
        moves = splitMoves(fenAndMoves.substr(movesIndex + movesMarker.size()));
        fenAndMoves = fenAndMoves.substr(0, movesIndex);
      }
      engine.set_position(fenAndMoves, moves);
      return;
    }

    if (command.rfind(startposPrefix, 0) == 0) {
      std::vector<std::string> moves;
      const size_t movesIndex = command.find(movesMarker);
      if (movesIndex != std::string::npos) {
        moves = splitMoves(command.substr(movesIndex + movesMarker.size()));
      }
      engine.set_position(StartFEN, moves);
    }
  }
};

StockfishRunner::StockfishRunner(
    std::function<void(std::string)> emitLine,
    std::string bigNetworkPath,
    std::string smallNetworkPath) {
  initStockfishStatics();
  impl_ = std::make_unique<Impl>(
      std::move(emitLine),
      bigNetworkPath,
      smallNetworkPath);
}

StockfishRunner::StockfishRunner(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

StockfishRunner::~StockfishRunner() = default;

void StockfishRunner::handle(const std::string& command) {
  impl_->handle(command);
}

std::unique_ptr<StockfishRunner> StockfishRunner::spawnSharedWorker(
    std::function<void(std::string)> emitLine,
    unsigned int threads,
    unsigned int hashMb) const {
  return std::unique_ptr<StockfishRunner>(
      new StockfishRunner(impl_->spawnSharedWorker(std::move(emitLine), threads, hashMb)));
}

unsigned int StockfishRunner::recommendedBatchWorkers() {
  const unsigned int hw = std::thread::hardware_concurrency();
  if (hw >= 6) {
    return 3;
  }
  if (hw >= 4) {
    return 2;
  }
  return 1;
}

}  // namespace Chessticize::StockfishBridge
