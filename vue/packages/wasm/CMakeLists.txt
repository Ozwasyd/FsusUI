cmake_minimum_required(VERSION 3.27)
project(ep_wasm LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Emscripten 工具链标志（必须通过 emcmake cmake 调用）
if(NOT EMSCRIPTEN)
  message(STATUS "未检测到 Emscripten 工具链，跳过 ep_wasm 配置；如需构建请使用: emcmake cmake .")
  return()
endif()

add_executable(ep_wasm src/ep_wasm.cpp)

# ── Emscripten 链接选项（纯 C ABI，零 embind/RTTI/文件系统开销）────────
target_link_options(ep_wasm PRIVATE
  "--no-entry"

  # 输出为 ES Module（.mjs）
  "-sENVIRONMENT=web,worker"
  "-sEXPORT_ES6=1"
  "-sMODULARIZE=1"
  "-sEXPORT_NAME=createEpWasm"
  "-sFILESYSTEM=0"
  "-sEXIT_RUNTIME=0"
  "-sMALLOC=emmalloc"
  "-sEXPORTED_FUNCTIONS=['_malloc','_free','_ep_wasm_version_ptr','_ep_wasm_version_len','_sort_numbers_buffer','_sort_number_indices_buffer','_sort_ascii_indices_buffer','_estimate_row_heights_buffer','_filter_ascii_indices_buffer','_filter_ascii_indices_monotonic_buffer','_filter_ascii_candidate_indices_buffer','_search_raw_ascii_buffer']"
  "-sEXPORTED_RUNTIME_METHODS=['HEAPU8','HEAP32','HEAPU32','HEAPF64']"

  # 内存配置：初始 1 MB（按需增长至 256 MB），栈 64 KB
  "-sINITIAL_MEMORY=1MB"
  "-sMAXIMUM_MEMORY=256MB"
  "-sALLOW_MEMORY_GROWTH=1"
  "-sSTACK_SIZE=65536"

  # 优化：O3 + LTO + SIMD128（ES2022 目标浏览器均支持）
  "-O3"
  "-flto"
  "-msimd128"

  # 禁用 Emscripten 异常捕获跳板以消除热路径 FFI/栈开销
  "-sDISABLE_EXCEPTION_CATCHING=1"
)

target_compile_options(ep_wasm PRIVATE
  "-O3"
  "-flto"
  "-msimd128"
  "-fno-exceptions"
  "-fno-rtti"
  "-fvisibility=hidden"

  # 严格模式编译
  "-Wall"
  "-Wextra"
)

# 设置输出到 dist/ 目录
set_target_properties(ep_wasm PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_SOURCE_DIR}/dist"
  SUFFIX ".mjs"
)

add_subdirectory(markdown)
