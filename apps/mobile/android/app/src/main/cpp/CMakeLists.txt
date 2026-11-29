cmake_minimum_required(VERSION 3.22.1)
project(appmodules LANGUAGES CXX)

# Retain React Native's New Architecture application target and module
# registration before composing the independent Stockfish JNI libraries.
include(${REACT_ANDROID_DIR}/cmake-utils/ReactNative-application.cmake)

set(STOCKFISH_SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native/stockfish/Stockfish/src")
set(STOCKFISH_BRIDGE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native/stockfish/Bridge")

file(GLOB STOCKFISH_SOURCES CONFIGURE_DEPENDS
  "${STOCKFISH_SOURCE_DIR}/*.cpp"
  "${STOCKFISH_SOURCE_DIR}/nnue/*.cpp"
  "${STOCKFISH_SOURCE_DIR}/nnue/features/*.cpp"
  "${STOCKFISH_SOURCE_DIR}/syzygy/*.cpp"
)

find_library(android-log-lib log)

# Lightweight runtime CPU capability probe (getauxval AT_HWCAP) so arm64-v8a
# devices can select libstockfish_dotprod.so when ARMv8.2 ASIMDDP is present
# while remaining 100% compatible with older ARMv8.0 devices.
add_library(stockfish_caps SHARED
  stockfish/StockfishCpuCaps.cpp
)
target_compile_features(stockfish_caps PRIVATE cxx_std_20)
target_compile_options(stockfish_caps PRIVATE -O3 -fno-exceptions -fno-rtti)
target_link_options(stockfish_caps PRIVATE
  "-Wl,-z,max-page-size=16384"
  "-Wl,-z,common-page-size=16384"
)

function(configure_stockfish_target TARGET_NAME)
  add_library(${TARGET_NAME} SHARED
    stockfish/NativeStockfishEngine.cpp
    "${STOCKFISH_BRIDGE_DIR}/StockfishRunner.cpp"
    ${STOCKFISH_SOURCES}
  )
  set_property(TARGET ${TARGET_NAME} PROPERTY INTERPROCEDURAL_OPTIMIZATION FALSE)

  target_include_directories(${TARGET_NAME} PRIVATE
    "${STOCKFISH_BRIDGE_DIR}"
    "${STOCKFISH_SOURCE_DIR}"
  )
  target_compile_features(${TARGET_NAME} PRIVATE cxx_std_20)
  target_compile_definitions(${TARGET_NAME} PRIVATE IS_64BIT USE_PTHREADS NDEBUG NNUE_EMBEDDING_OFF)
  target_compile_options(${TARGET_NAME} PRIVATE
    -O3
    -fno-exceptions
    -fno-rtti
    -funroll-loops
    $<$<OR:$<CONFIG:Release>,$<CONFIG:RelWithDebInfo>>:-flto=thin>
  )
  target_link_options(${TARGET_NAME} PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,-z,common-page-size=16384"
    $<$<OR:$<CONFIG:Release>,$<CONFIG:RelWithDebInfo>>:-flto=thin>
  )
  target_link_libraries(${TARGET_NAME} PRIVATE ${android-log-lib})
endfunction()

configure_stockfish_target(stockfish)

if(ANDROID_ABI STREQUAL "arm64-v8a")
  target_compile_definitions(stockfish PRIVATE USE_POPCNT USE_NEON=8)

  configure_stockfish_target(stockfish_dotprod)
  target_compile_definitions(stockfish_dotprod PRIVATE USE_POPCNT USE_NEON=8 USE_NEON_DOTPROD)
  target_compile_options(stockfish_dotprod PRIVATE -march=armv8.2-a+dotprod)
elseif(ANDROID_ABI STREQUAL "x86_64")
  target_compile_definitions(stockfish PRIVATE USE_SSE2)
  target_compile_options(stockfish PRIVATE -msse2)
else()
  message(FATAL_ERROR "Unsupported Stockfish Android ABI: ${ANDROID_ABI}")
endif()
