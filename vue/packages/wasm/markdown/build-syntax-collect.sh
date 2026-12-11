#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -n "${EMSDK:-}" && -f "${EMSDK}/emsdk_env.sh" ]]; then
  export EMSDK_QUIET="${EMSDK_QUIET:-1}"
  # shellcheck source=/dev/null
  source "${EMSDK}/emsdk_env.sh"
elif [[ -f "${HOME}/.cache/emsdk/emsdk_env.sh" ]]; then
  export EMSDK_QUIET="${EMSDK_QUIET:-1}"
  # shellcheck source=/dev/null
  source "${HOME}/.cache/emsdk/emsdk_env.sh"
fi
em++ -std=c++23 -O3 -flto -msimd128 -DNDEBUG \
  -I "${SCRIPT_DIR}/include" \
  "${SCRIPT_DIR}/src/markdown_contract.cpp" \
  "${SCRIPT_DIR}/src/markdown_syntax_export.cpp" \
  -fno-exceptions -fno-rtti -fvisibility=hidden \
  -sSTANDALONE_WASM=1 \
  -sINITIAL_MEMORY=1048576 \
  -sSTACK_SIZE=131072 \
  -sMALLOC=emmalloc \
  -sEXPORTED_FUNCTIONS=_markdown_syntax_alloc,_markdown_syntax_free,_markdown_syntax_collect,_markdown_syntax_json_ptr,_markdown_syntax_json_len,_markdown_syntax_kinds_json_ptr,_markdown_syntax_kinds_json_len,_markdown_syntax_tape_ptr,_markdown_syntax_tape_len,_markdown_anchor_owners_collect,_markdown_anchor_owners_ptr,_markdown_anchor_owners_len \
  -sALLOW_MEMORY_GROWTH=1 \
  --no-entry \
  -o "${SCRIPT_DIR}/syntax-collect.wasm"
node "${SCRIPT_DIR}/generate-syntax-collect-module.mjs"
