#include "markdown_contract.hpp"

#include <charconv>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <emscripten/emscripten.h>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

namespace {

enum class ErrorCode : std::uint8_t {
  None = 0,
  InvalidInput = 1,
  InvalidArgumentCount = 2
};

enum class PayloadMode : std::uint8_t {
  Full = 0,
  Summary = 1,
  HtmlOnly = 2,
  Chunks = 3
};

// Matches JS chunk kind order for compact binary decoding
enum class ChunkKindCode : std::uint32_t {
  Heading = 0,
  Code = 1,
  Paragraph = 2,
  List = 3,
  Table = 4,
  Blockquote = 5,
  Footnotes = 6,
  Rule = 7,
  Mermaid = 8,
  Latex = 9,
  Generated = 10
};

thread_local std::string g_last_html;
thread_local std::string g_last_error;
thread_local ErrorCode g_last_error_code = ErrorCode::None;
thread_local std::string g_last_metadata_payload;
thread_local std::string g_last_features_payload;
thread_local std::string g_last_placeholders_payload;
thread_local std::string g_last_chunks_payload;
thread_local std::string g_last_renderer_version;

// Compact binary side-channel buffers (zero JSON round-trip in markdown-wasm-engine.ts)
thread_local std::uint32_t g_last_features_mask = 0;
thread_local std::uint32_t g_last_source_hash = 0;
// [mode, allow_latex, allow_mermaid, source_length, source_line_count, normalized_source_length, feature_count, placeholder_count]
thread_local std::uint32_t g_last_meta_ints[8] = {};
// Flat quads: [kindCode, estimatedSize, htmlStartOffset, htmlEndOffset] per chunk
thread_local std::vector<std::uint32_t> g_last_chunks_meta;
// Flat pairs: [utf16StartOffset, utf16EndOffset] per chunk (eliminates 2nd UTF-8 decode on Unicode docs)
thread_local std::vector<std::uint32_t> g_last_chunks_utf16;
// Flat 9-tuples per placeholder: [kind, line, col, endLine, endCol, startOff, endOff, srcByteStart, srcByteLen]
thread_local std::vector<std::uint32_t> g_last_placeholders_meta;
thread_local std::vector<fsusblog::wasm::markdown::placeholder> g_last_placeholders;
thread_local bool g_chunks_json_built = false;
thread_local bool g_metadata_json_built = true;
thread_local bool g_features_json_built = true;
thread_local bool g_placeholders_json_built = true;

const char* to_error_string(ErrorCode code) noexcept {
  switch (code) {
    case ErrorCode::None:
      return "";
    case ErrorCode::InvalidInput:
      return "source_invalid";
    case ErrorCode::InvalidArgumentCount:
      return "argument_count_invalid";
    default:
      return "markdown_render_failed";
  }
}

[[gnu::always_inline]] inline void append_uint(std::string& out, std::size_t value) {
  char buf[24];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
  }
}

void append_payload_string(std::string& out, std::string_view value) {
  static constexpr char kHex[] = "0123456789abcdef";
  out.push_back('"');
  const char* data = value.data();
  const std::size_t len = value.size();
  std::size_t cursor = 0;
  std::size_t chunk_start = 0;

  auto flush_clean = [&](std::size_t end) {
    if (end > chunk_start) {
      out.append(data + chunk_start, end - chunk_start);
    }
  };

#ifdef __wasm_simd128__
  const v128_t v_quote = wasm_i8x16_splat('"');
  const v128_t v_backslash = wasm_i8x16_splat('\\');
  const v128_t v_ctrl_bound = wasm_i8x16_splat(0x20);
  while (cursor + 16 <= len) {
    const v128_t v = wasm_v128_load(data + cursor);
    const v128_t special = wasm_v128_or(
      wasm_v128_or(wasm_i8x16_eq(v, v_quote), wasm_i8x16_eq(v, v_backslash)),
      wasm_u8x16_lt(v, v_ctrl_bound)
    );
    const int mask = wasm_i8x16_bitmask(special);
    if (mask == 0) {
      cursor += 16;
      continue;
    }
    const std::size_t hit = cursor + static_cast<std::size_t>(__builtin_ctz(static_cast<unsigned>(mask)));
    flush_clean(hit);
    const unsigned char ch = static_cast<unsigned char>(data[hit]);
    switch (ch) {
      case '\\': out.append("\\\\"); break;
      case '"': out.append("\\\""); break;
      case '\n': out.append("\\n"); break;
      case '\r': out.append("\\r"); break;
      case '\t': out.append("\\t"); break;
      default: {
        char esc[6] = { '\\', 'u', '0', '0', kHex[ch >> 4], kHex[ch & 0x0fu] };
        out.append(esc, 6);
        break;
      }
    }
    cursor = hit + 1;
    chunk_start = cursor;
  }
#endif

  while (cursor < len) {
    const unsigned char ch = static_cast<unsigned char>(data[cursor]);
    if (ch == '\\' || ch == '"' || ch < 0x20u) {
      flush_clean(cursor);
      switch (ch) {
        case '\\': out.append("\\\\"); break;
        case '"': out.append("\\\""); break;
        case '\n': out.append("\\n"); break;
        case '\r': out.append("\\r"); break;
        case '\t': out.append("\\t"); break;
        default: {
          char esc[6] = { '\\', 'u', '0', '0', kHex[ch >> 4], kHex[ch & 0x0fu] };
          out.append(esc, 6);
          break;
        }
      }
      chunk_start = cursor + 1;
    }
    ++cursor;
  }
  flush_clean(len);
  out.push_back('"');
}

std::string_view feature_name(fsusblog::wasm::markdown::feature value) noexcept {
  using fsusblog::wasm::markdown::feature;
  switch (value) {
    case feature::code_block: return "code_block";
    case feature::latex: return "latex";
    case feature::mermaid: return "mermaid";
    case feature::table: return "table";
    case feature::image: return "image";
    case feature::heading: return "heading";
    case feature::link: return "link";
    case feature::emphasis: return "emphasis";
    case feature::footnote: return "footnote";
  }
  return "unknown";
}

std::string_view placeholder_kind_name(fsusblog::wasm::markdown::placeholder_kind value) noexcept {
  using fsusblog::wasm::markdown::placeholder_kind;
  switch (value) {
    case placeholder_kind::latex_inline: return "latex_inline";
    case placeholder_kind::latex_block: return "latex_block";
    case placeholder_kind::mermaid_block: return "mermaid_block";
  }
  return "unknown";
}

std::string_view render_mode_name(fsusblog::wasm::markdown::render_mode value) noexcept {
  using fsusblog::wasm::markdown::render_mode;
  switch (value) {
    case render_mode::article: return "article";
    case render_mode::about: return "about";
    case render_mode::preview: return "preview";
    case render_mode::editor: return "editor";
  }
  return "article";
}

std::string_view chunk_kind_name(ChunkKindCode code) noexcept {
  switch (code) {
    case ChunkKindCode::Heading: return "heading";
    case ChunkKindCode::Code: return "code";
    case ChunkKindCode::Paragraph: return "paragraph";
    case ChunkKindCode::List: return "list";
    case ChunkKindCode::Table: return "table";
    case ChunkKindCode::Blockquote: return "blockquote";
    case ChunkKindCode::Footnotes: return "footnotes";
    case ChunkKindCode::Rule: return "rule";
    case ChunkKindCode::Mermaid: return "mermaid";
    case ChunkKindCode::Latex: return "latex";
    case ChunkKindCode::Generated: return "generated";
  }
  return "generated";
}

void ensure_features_json_built() {
  if (g_features_json_built) {
    return;
  }
  g_features_json_built = true;
  g_last_features_payload.clear();
  g_last_features_payload.reserve(128);
  g_last_features_payload.push_back('[');
  bool first = true;
  for (std::uint32_t bit = 0; bit < 9; ++bit) {
    if ((g_last_features_mask & (1u << bit)) == 0u) {
      continue;
    }
    if (!first) {
      g_last_features_payload.push_back(',');
    }
    first = false;
    append_payload_string(
      g_last_features_payload,
      feature_name(static_cast<fsusblog::wasm::markdown::feature>(bit))
    );
  }
  g_last_features_payload.push_back(']');
}

void ensure_metadata_json_built() {
  if (g_metadata_json_built) {
    return;
  }
  g_metadata_json_built = true;
  g_last_metadata_payload.clear();
  g_last_metadata_payload.reserve(256);
  g_last_metadata_payload.push_back('{');
  g_last_metadata_payload.append("\"mode\":");
  append_payload_string(
    g_last_metadata_payload,
    render_mode_name(static_cast<fsusblog::wasm::markdown::render_mode>(g_last_meta_ints[0]))
  );
  g_last_metadata_payload.append(",\"baseUrl\":\"\"");
  g_last_metadata_payload.append(",\"allowLatex\":");
  g_last_metadata_payload.append(g_last_meta_ints[1] != 0u ? "true" : "false");
  g_last_metadata_payload.append(",\"allowMermaid\":");
  g_last_metadata_payload.append(g_last_meta_ints[2] != 0u ? "true" : "false");
  g_last_metadata_payload.append(",\"sourceLength\":");
  append_uint(g_last_metadata_payload, g_last_meta_ints[3]);
  g_last_metadata_payload.append(",\"sourceLineCount\":");
  append_uint(g_last_metadata_payload, g_last_meta_ints[4]);
  g_last_metadata_payload.append(",\"normalizedSourceLength\":");
  append_uint(g_last_metadata_payload, g_last_meta_ints[5]);
  g_last_metadata_payload.append(",\"featureCount\":");
  append_uint(g_last_metadata_payload, g_last_meta_ints[6]);
  g_last_metadata_payload.append(",\"placeholderCount\":");
  append_uint(g_last_metadata_payload, g_last_meta_ints[7]);
  g_last_metadata_payload.append(",\"rendererVersion\":");
  append_payload_string(g_last_metadata_payload, g_last_renderer_version);
  g_last_metadata_payload.push_back('}');
}

[[gnu::always_inline]] inline std::size_t count_utf16_units(const char* data, std::size_t len) noexcept {
  std::size_t units = 0;
  std::size_t i = 0;
#ifdef __wasm_simd128__
  const v128_t v_cont_thresh = wasm_i8x16_splat(static_cast<std::int8_t>(-65));
  const v128_t v_mask_f8 = wasm_i8x16_splat(static_cast<std::int8_t>(0xF8));
  const v128_t v_val_f0 = wasm_i8x16_splat(static_cast<std::int8_t>(0xF0));
  while (i + 16 <= len) {
    const v128_t v = wasm_v128_load(data + i);
    if (wasm_i8x16_bitmask(v) == 0) {
      units += 16;
      i += 16;
      continue;
    }
    const v128_t non_cont = wasm_i8x16_gt(v, v_cont_thresh);
    units += static_cast<std::size_t>(__builtin_popcount(static_cast<unsigned>(wasm_i8x16_bitmask(non_cont))));
    const int lead4_mask = wasm_i8x16_bitmask(wasm_i8x16_eq(wasm_v128_and(v, v_mask_f8), v_val_f0));
    if (lead4_mask != 0) {
      units += static_cast<std::size_t>(__builtin_popcount(static_cast<unsigned>(lead4_mask)));
    }
    i += 16;
  }
#endif
  for (; i < len; ++i) {
    const unsigned char b = static_cast<unsigned char>(data[i]);
    if ((b & 0xC0u) != 0x80u) {
      ++units;
      if ((b & 0xF8u) == 0xF0u) {
        ++units;
      }
    }
  }
  return units;
}

void build_placeholders_payload_into(
  std::string& payload,
  const fsusblog::wasm::markdown::render_result& result
) {
  payload.clear();
  payload.reserve(result.placeholders.size() * 192 + 4);
  payload.push_back('[');
  bool first = true;
  for (const auto& placeholder : result.placeholders) {
    if (!first) {
      payload.push_back(',');
    }
    first = false;
    payload.append("{\"kind\":");
    append_payload_string(payload, placeholder_kind_name(placeholder.kind));
    payload.append(",\"token\":");
    append_payload_string(payload, placeholder.token);
    payload.append(",\"label\":");
    append_payload_string(payload, placeholder.label);
    payload.append(",\"source\":");
    append_payload_string(payload, placeholder.source);
    payload.append(",\"line\":");
    append_uint(payload, placeholder.line);
    payload.append(",\"column\":");
    append_uint(payload, placeholder.column);
    payload.append(",\"endLine\":");
    append_uint(payload, placeholder.end_line);
    payload.append(",\"endColumn\":");
    append_uint(payload, placeholder.end_column);
    payload.append(",\"startOffset\":");
    append_uint(payload, placeholder.start_offset);
    payload.append(",\"endOffset\":");
    append_uint(payload, placeholder.end_offset);
    payload.push_back('}');
  }
  payload.push_back(']');
}

[[gnu::always_inline]] inline bool is_name_char(char ch) noexcept {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-';
}

std::size_t find_tag_end(std::string_view html, std::size_t tag_start) noexcept {
  char quote = '\0';
  const char* data = html.data();
  const std::size_t len = html.size();
  for (std::size_t index = tag_start + 1; index < len; ++index) {
    const char ch = data[index];
    if (quote != '\0') {
      if (ch == quote) {
        quote = '\0';
      }
      continue;
    }
    if (ch == '"' || ch == '\'') {
      quote = ch;
      continue;
    }
    if (ch == '>') {
      return index;
    }
  }
  return len == 0 ? 0 : len - 1;
}

std::string_view read_tag_name(std::string_view html, std::size_t tag_start, bool closing) noexcept {
  std::size_t index = tag_start + (closing ? 2 : 1);
  while (index < html.size() && html[index] == ' ') {
    ++index;
  }
  const std::size_t start = index;
  while (index < html.size() && is_name_char(html[index])) {
    ++index;
  }
  return html.substr(start, index - start);
}

[[gnu::always_inline]] inline bool is_void_tag(std::string_view tag) noexcept {
  if (tag.size() == 2) {
    return tag == "br" || tag == "hr";
  }
  if (tag.size() == 3) {
    return tag == "img";
  }
  if (tag.size() == 4) {
    return tag == "meta" || tag == "link";
  }
  if (tag.size() == 5) {
    return tag == "input";
  }
  return false;
}

bool is_self_closing_tag(std::string_view html, std::size_t tag_start, std::size_t tag_end, std::string_view tag) noexcept {
  if (is_void_tag(tag)) {
    return true;
  }
  if (tag_end == 0 || tag_end <= tag_start) {
    return false;
  }
  std::size_t index = tag_end;
  while (index > tag_start && html[index - 1] == ' ') {
    --index;
  }
  return index > tag_start && html[index - 1] == '/';
}

std::size_t find_chunk_end(std::string_view html, std::size_t start) noexcept {
  const std::size_t len = html.size();
  if (start >= len) {
    return len;
  }

  if (html[start] != '<') {
    const std::size_t next = html.find('<', start + 1);
    return next == std::string_view::npos ? len : next;
  }

  std::size_t depth = 0;
  std::size_t cursor = start;
  while (cursor < len) {
    const std::size_t tag_start = html.find('<', cursor);
    if (tag_start == std::string_view::npos) {
      return len;
    }

    if (tag_start + 4 <= len && html.substr(tag_start, 4) == "<!--") {
      const std::size_t comment_end = html.find("-->", tag_start + 4);
      cursor = comment_end == std::string_view::npos ? len : comment_end + 3;
      continue;
    }

    if (tag_start + 1 >= len) {
      return len;
    }

    const char marker = html[tag_start + 1];
    const bool closing = marker == '/';
    if (marker == '!' || marker == '?') {
      cursor = find_tag_end(html, tag_start) + 1;
      continue;
    }

    const std::size_t tag_end = find_tag_end(html, tag_start);
    const std::string_view tag = read_tag_name(html, tag_start, closing);

    if (tag.empty()) {
      cursor = tag_end + 1;
      continue;
    }

    if (closing) {
      if (depth > 0) {
        --depth;
      }
      if (depth == 0) {
        return tag_end + 1;
      }
    } else if (!is_self_closing_tag(html, tag_start, tag_end, tag)) {
      ++depth;
    } else if (tag_start == start && depth == 0) {
      return tag_end + 1;
    }

    cursor = tag_end + 1;
  }

  return len;
}

ChunkKindCode classify_chunk_kind(std::string_view chunk) noexcept {
  if (chunk.size() >= 3 && chunk[0] == '<') {
    const char c1 = chunk[1];
    const char c2 = chunk[2];
    if (c1 == 'p' && (c2 == '>' || c2 == ' ' || c2 == '/')) {
      return ChunkKindCode::Paragraph;
    }
    if (c1 == 'h' && c2 >= '1' && c2 <= '6' && chunk.size() >= 4) {
      const char c3 = chunk[3];
      if (c3 == '>' || c3 == ' ' || c3 == '/') return ChunkKindCode::Heading;
    }
    if (c1 == 'h' && c2 == 'r' && chunk.size() >= 4) {
      const char c3 = chunk[3];
      if (c3 == '>' || c3 == ' ' || c3 == '/') return ChunkKindCode::Rule;
    }
    if ((c1 == 'u' || c1 == 'o') && c2 == 'l' && chunk.size() >= 4) {
      const char c3 = chunk[3];
      if (c3 == '>' || c3 == ' ' || c3 == '/') return ChunkKindCode::List;
    }
    if (c1 == 'p' && chunk.size() >= 5 && chunk.substr(1, 3) == "pre") {
      const char c4 = chunk[4];
      if (c4 == '>' || c4 == ' ' || c4 == '/') return ChunkKindCode::Code;
    }
    if (c1 == 't' && chunk.size() >= 7 && chunk.substr(1, 5) == "table") {
      const char c6 = chunk[6];
      if (c6 == '>' || c6 == ' ' || c6 == '/') return ChunkKindCode::Table;
    }
    if (c1 == 'b' && chunk.size() >= 12 && chunk.substr(1, 10) == "blockquote") {
      const char c11 = chunk[11];
      if (c11 == '>' || c11 == ' ' || c11 == '/') return ChunkKindCode::Blockquote;
    }
    if (c1 == 's' && chunk.size() >= 9 && chunk.substr(1, 7) == "section") {
      const char c8 = chunk[8];
      if (c8 == '>' || c8 == ' ' || c8 == '/') {
        const std::size_t gt = chunk.find('>');
        const std::string_view open_tag = gt == std::string_view::npos ? chunk : chunk.substr(0, gt + 1);
        if (open_tag.find("class=\"footnotes\"") != std::string_view::npos) {
          return ChunkKindCode::Footnotes;
        }
      }
    }
    const std::size_t gt = chunk.find('>');
    const std::string_view open_tag = gt == std::string_view::npos ? chunk : chunk.substr(0, gt + 1);
    if (open_tag.find("markdown-renderer__mermaid") != std::string_view::npos) return ChunkKindCode::Mermaid;
    if (open_tag.find("markdown-renderer__latex") != std::string_view::npos) return ChunkKindCode::Latex;
  }
  if (chunk.find("markdown-renderer__mermaid") != std::string_view::npos) return ChunkKindCode::Mermaid;
  if (chunk.find("markdown-renderer__latex") != std::string_view::npos) return ChunkKindCode::Latex;
  return ChunkKindCode::Generated;
}

std::size_t read_dimension_attr(std::string_view chunk, std::string_view attr) noexcept {
  const std::size_t gt = chunk.find('>');
  const std::string_view open_tag = gt == std::string_view::npos ? chunk : chunk.substr(0, gt + 1);
  std::size_t attr_pos = open_tag.find(attr);
  if (attr_pos == std::string_view::npos) {
    attr_pos = chunk.find(attr);
    if (attr_pos == std::string_view::npos) {
      return 0;
    }
  }

  std::size_t cursor = attr_pos + attr.size();
  if (cursor >= chunk.size() || chunk[cursor] != '"') {
    return 0;
  }
  ++cursor;

  std::size_t value = 0;
  const std::size_t start = cursor;
  while (cursor < chunk.size() && chunk[cursor] >= '0' && chunk[cursor] <= '9') {
    value = value * 10u + static_cast<std::size_t>(chunk[cursor] - '0');
    ++cursor;
  }
  return cursor == start ? 0 : value;
}

std::size_t estimate_chunk_size(std::string_view chunk, ChunkKindCode kind) noexcept {
  switch (kind) {
    case ChunkKindCode::Heading: return 52;
    case ChunkKindCode::Rule: return 24;
    case ChunkKindCode::Table: return 160;
    case ChunkKindCode::Code: return 180;
    case ChunkKindCode::Blockquote: return 96;
    case ChunkKindCode::Mermaid: {
      const std::size_t height = read_dimension_attr(chunk, "data-mermaid-height=");
      return height > 0 ? height + 24 : 180;
    }
    case ChunkKindCode::Latex: {
      const std::size_t height = read_dimension_attr(chunk, "data-latex-height=");
      return height > 0 ? height + 16 : 72;
    }
    case ChunkKindCode::List:
      return 48 + (chunk.size() / 120) * 22;
    case ChunkKindCode::Paragraph:
      return 38 + (chunk.size() / 110) * 22;
    default:
      return 48 + (chunk.size() / 140) * 20;
  }
}

void build_chunks_meta(std::string_view html) {
  g_last_chunks_meta.clear();
  g_last_chunks_utf16.clear();
  g_chunks_json_built = false;
  g_last_chunks_payload.clear();

  std::size_t index = 0;
  std::size_t utf16_pos = 0;
  const std::size_t len = html.size();
  const char* data = html.data();
  while (index < len) {
    const std::size_t ws_start = index;
    while (index < len && (data[index] == '\n' || data[index] == '\r' || data[index] == '\t' || data[index] == ' ')) {
      ++index;
    }
    utf16_pos += (index - ws_start);
    if (index >= len) {
      break;
    }

    const std::size_t end = find_chunk_end(html, index);
    if (end <= index) {
      break;
    }

    const std::string_view chunk = html.substr(index, end - index);
    const ChunkKindCode kind = classify_chunk_kind(chunk);
    const std::size_t est = estimate_chunk_size(chunk, kind);
    const std::size_t chunk_utf16_start = utf16_pos;
    utf16_pos += count_utf16_units(data + index, end - index);
    const std::size_t chunk_utf16_end = utf16_pos;

    g_last_chunks_meta.push_back(static_cast<std::uint32_t>(kind));
    g_last_chunks_meta.push_back(static_cast<std::uint32_t>(est));
    g_last_chunks_meta.push_back(static_cast<std::uint32_t>(index));
    g_last_chunks_meta.push_back(static_cast<std::uint32_t>(end));
    g_last_chunks_utf16.push_back(static_cast<std::uint32_t>(chunk_utf16_start));
    g_last_chunks_utf16.push_back(static_cast<std::uint32_t>(chunk_utf16_end));

    index = end;
  }
}

void ensure_chunks_json_built() {
  if (g_chunks_json_built) {
    return;
  }
  g_chunks_json_built = true;
  g_last_chunks_payload.clear();
  if (g_last_chunks_meta.empty()) {
    g_last_chunks_payload.assign("[]");
    return;
  }
  const std::string_view html(g_last_html);
  const std::size_t chunk_count = g_last_chunks_meta.size() / 4;
  g_last_chunks_payload.reserve(html.size() + (html.size() >> 2) + chunk_count * 128);
  g_last_chunks_payload.push_back('[');

  for (std::size_t i = 0; i < chunk_count; ++i) {
    if (i > 0) {
      g_last_chunks_payload.push_back(',');
    }
    const auto kind = static_cast<ChunkKindCode>(g_last_chunks_meta[i * 4 + 0]);
    const std::size_t est = g_last_chunks_meta[i * 4 + 1];
    const std::size_t start = g_last_chunks_meta[i * 4 + 2];
    const std::size_t end = g_last_chunks_meta[i * 4 + 3];

    g_last_chunks_payload.append("{\"key\":\"md-");
    append_uint(g_last_chunks_payload, i);
    g_last_chunks_payload.push_back('-');
    append_uint(g_last_chunks_payload, start);
    g_last_chunks_payload.append("\",\"kind\":");
    append_payload_string(g_last_chunks_payload, chunk_kind_name(kind));
    g_last_chunks_payload.append(",\"html\":");
    append_payload_string(g_last_chunks_payload, html.substr(start, end - start));
    g_last_chunks_payload.append(",\"estimatedSize\":");
    append_uint(g_last_chunks_payload, est);
    g_last_chunks_payload.append(",\"htmlStartOffset\":");
    append_uint(g_last_chunks_payload, start);
    g_last_chunks_payload.append(",\"htmlEndOffset\":");
    append_uint(g_last_chunks_payload, end);
    g_last_chunks_payload.push_back('}');
  }
  g_last_chunks_payload.push_back(']');
}

[[gnu::always_inline]] inline bool is_pure_ascii_bytes(const char* data, std::size_t len) noexcept {
  std::size_t i = 0;
#ifdef __wasm_simd128__
  while (i + 64 <= len) {
    const v128_t v0 = wasm_v128_load(data + i);
    const v128_t v1 = wasm_v128_load(data + i + 16);
    const v128_t v2 = wasm_v128_load(data + i + 32);
    const v128_t v3 = wasm_v128_load(data + i + 48);
    const v128_t ored = wasm_v128_or(wasm_v128_or(v0, v1), wasm_v128_or(v2, v3));
    if (wasm_i8x16_bitmask(ored) != 0) {
      return false;
    }
    i += 64;
  }
  while (i + 16 <= len) {
    if (wasm_i8x16_bitmask(wasm_v128_load(data + i)) != 0) {
      return false;
    }
    i += 16;
  }
#endif
  for (; i < len; ++i) {
    if ((static_cast<unsigned char>(data[i]) & 0x80u) != 0u) {
      return false;
    }
  }
  return true;
}

void build_chunks_meta_from_spans(
  std::string_view html,
  const std::vector<fsusblog::wasm::markdown::rendered_chunk_span>& spans
) {
  g_last_chunks_meta.clear();
  g_last_chunks_utf16.clear();
  g_chunks_json_built = false;
  g_last_chunks_payload.clear();

  const std::size_t n = spans.size();
  if (n == 0) {
    return;
  }

  g_last_chunks_meta.reserve(n * 4);
  const bool pure_ascii = is_pure_ascii_bytes(html.data(), html.size());
  if (!pure_ascii) {
    g_last_chunks_utf16.reserve(n * 2);
  }

  std::size_t prev_end = 0;
  std::size_t utf16_pos = 0;
  const char* data = html.data();

  for (std::size_t i = 0; i < n; ++i) {
    const auto& s = spans[i];
    const std::size_t start = s.start;
    const std::size_t end = s.end;
    if (end <= start || end > html.size()) {
      continue;
    }
    const ChunkKindCode kind = static_cast<ChunkKindCode>(s.kind);
    const std::string_view chunk = html.substr(start, end - start);
    const std::size_t est = estimate_chunk_size(chunk, kind);

    g_last_chunks_meta.push_back(s.kind);
    g_last_chunks_meta.push_back(static_cast<std::uint32_t>(est));
    g_last_chunks_meta.push_back(s.start);
    g_last_chunks_meta.push_back(s.end);

    if (!pure_ascii) {
      if (start > prev_end) {
        utf16_pos += count_utf16_units(data + prev_end, start - prev_end);
      }
      const std::size_t chunk_utf16_start = utf16_pos;
      utf16_pos += count_utf16_units(data + start, end - start);
      const std::size_t chunk_utf16_end = utf16_pos;
      g_last_chunks_utf16.push_back(static_cast<std::uint32_t>(chunk_utf16_start));
      g_last_chunks_utf16.push_back(static_cast<std::uint32_t>(chunk_utf16_end));
      prev_end = end;
    }
  }
}

void ensure_placeholders_json_built() {
  if (g_placeholders_json_built) {
    return;
  }
  g_placeholders_json_built = true;
  g_last_placeholders_payload.clear();
  g_last_placeholders_payload.reserve(g_last_placeholders.size() * 192 + 4);
  g_last_placeholders_payload.push_back('[');
  bool first = true;
  for (const auto& placeholder : g_last_placeholders) {
    if (!first) {
      g_last_placeholders_payload.push_back(',');
    }
    first = false;
    g_last_placeholders_payload.append("{\"kind\":");
    append_payload_string(g_last_placeholders_payload, placeholder_kind_name(placeholder.kind));
    g_last_placeholders_payload.append(",\"token\":");
    append_payload_string(g_last_placeholders_payload, placeholder.token);
    g_last_placeholders_payload.append(",\"label\":");
    append_payload_string(g_last_placeholders_payload, placeholder.label);
    g_last_placeholders_payload.append(",\"source\":");
    append_payload_string(g_last_placeholders_payload, placeholder.source);
    g_last_placeholders_payload.append(",\"line\":");
    append_uint(g_last_placeholders_payload, placeholder.line);
    g_last_placeholders_payload.append(",\"column\":");
    append_uint(g_last_placeholders_payload, placeholder.column);
    g_last_placeholders_payload.append(",\"endLine\":");
    append_uint(g_last_placeholders_payload, placeholder.end_line);
    g_last_placeholders_payload.append(",\"endColumn\":");
    append_uint(g_last_placeholders_payload, placeholder.end_column);
    g_last_placeholders_payload.append(",\"startOffset\":");
    append_uint(g_last_placeholders_payload, placeholder.start_offset);
    g_last_placeholders_payload.append(",\"endOffset\":");
    append_uint(g_last_placeholders_payload, placeholder.end_offset);
    g_last_placeholders_payload.push_back('}');
  }
  g_last_placeholders_payload.push_back(']');
}

void set_success(fsusblog::wasm::markdown::render_result&& result, PayloadMode mode) {
  g_last_html = std::move(result.html);
  g_last_source_hash = result.source_fnv1a_hash;

  std::uint32_t fmask = 0;
  for (const auto feat : result.features) {
    fmask |= (1u << static_cast<std::uint32_t>(feat));
  }
  g_last_features_mask = fmask;
  g_last_meta_ints[0] = static_cast<std::uint32_t>(result.metadata.mode);
  g_last_meta_ints[1] = result.metadata.allow_latex ? 1u : 0u;
  g_last_meta_ints[2] = result.metadata.allow_mermaid ? 1u : 0u;
  g_last_meta_ints[3] = static_cast<std::uint32_t>(result.metadata.source_length);
  g_last_meta_ints[4] = static_cast<std::uint32_t>(result.metadata.source_line_count);
  g_last_meta_ints[5] = static_cast<std::uint32_t>(result.metadata.normalized_source_length);
  g_last_meta_ints[6] = static_cast<std::uint32_t>(result.metadata.feature_count);
  g_last_meta_ints[7] = static_cast<std::uint32_t>(result.metadata.placeholder_count);

  if (g_last_renderer_version.empty()) {
    g_last_renderer_version.assign(
      fsusblog::wasm::markdown::renderer_version.data(),
      fsusblog::wasm::markdown::renderer_version.size()
    );
  }

  if (mode == PayloadMode::HtmlOnly) {
    g_last_metadata_payload.clear();
    g_last_features_payload.clear();
    g_metadata_json_built = true;
    g_features_json_built = true;
    g_last_placeholders.clear();
    g_last_placeholders_meta.clear();
    g_last_placeholders_payload.clear();
    g_placeholders_json_built = true;
    g_last_chunks_meta.clear();
    g_last_chunks_utf16.clear();
    g_last_chunks_payload.clear();
    g_chunks_json_built = true;
  } else {
    g_last_metadata_payload.clear();
    g_last_features_payload.clear();
    g_metadata_json_built = false;
    g_features_json_built = false;
    if (mode == PayloadMode::Full) {
      g_last_placeholders = std::move(result.placeholders);
      g_last_placeholders_meta.clear();
      g_last_placeholders_meta.reserve(g_last_placeholders.size() * 9);
      for (const auto& ph : g_last_placeholders) {
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.kind));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.line));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.column));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.end_line));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.end_column));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.start_offset));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.end_offset));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(reinterpret_cast<std::uintptr_t>(ph.source.data())));
        g_last_placeholders_meta.push_back(static_cast<std::uint32_t>(ph.source.size()));
      }
      g_last_placeholders_payload.clear();
      g_placeholders_json_built = false;
    } else {
      g_last_placeholders.clear();
      g_last_placeholders_meta.clear();
      g_last_placeholders_payload.clear();
      g_placeholders_json_built = true;
    }
    if (mode == PayloadMode::Chunks) {
      if (!result.chunk_spans.empty() || g_last_html.empty()) {
        build_chunks_meta_from_spans(g_last_html, result.chunk_spans);
      } else {
        build_chunks_meta(g_last_html);
      }
    } else {
      g_last_chunks_meta.clear();
      g_last_chunks_utf16.clear();
      g_last_chunks_payload.clear();
      g_chunks_json_built = true;
    }
  }

  g_last_error.clear();
  g_last_error_code = ErrorCode::None;
}

void set_success_html(std::string&& html, std::uint32_t source_hash) {
  g_last_html = std::move(html);
  g_last_source_hash = source_hash;
  g_last_features_mask = 0;
  g_last_metadata_payload.clear();
  g_last_features_payload.clear();
  g_metadata_json_built = true;
  g_features_json_built = true;
  g_last_placeholders.clear();
  g_last_placeholders_meta.clear();
  g_last_placeholders_payload.clear();
  g_placeholders_json_built = true;
  g_last_chunks_meta.clear();
  g_last_chunks_utf16.clear();
  g_last_chunks_payload.clear();
  g_chunks_json_built = true;
  if (g_last_renderer_version.empty()) {
    g_last_renderer_version.assign(
      fsusblog::wasm::markdown::renderer_version.data(),
      fsusblog::wasm::markdown::renderer_version.size()
    );
  }
  g_last_error.clear();
  g_last_error_code = ErrorCode::None;
}

void set_error(ErrorCode code, std::string_view error) {
  g_last_html.clear();
  g_last_source_hash = 0;
  g_last_features_mask = 0;
  g_last_metadata_payload.clear();
  g_last_features_payload.clear();
  g_metadata_json_built = true;
  g_features_json_built = true;
  g_last_placeholders.clear();
  g_last_placeholders_meta.clear();
  g_last_placeholders_payload.clear();
  g_placeholders_json_built = true;
  g_last_chunks_meta.clear();
  g_last_chunks_utf16.clear();
  g_last_chunks_payload.clear();
  g_chunks_json_built = true;
  g_last_renderer_version.clear();
  g_last_error_code = code;
  g_last_error.assign(error.data(), error.size());
}

template <typename T>
const char* ptr_or_empty(const T& value) noexcept {
  return value.empty() ? "" : value.c_str();
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE
void* markdown_alloc_buffer(std::size_t size) {
  return std::malloc(size);
}

EMSCRIPTEN_KEEPALIVE
void* alloc_buffer(std::size_t size) {
  return markdown_alloc_buffer(size);
}

EMSCRIPTEN_KEEPALIVE
void markdown_free_buffer(void* ptr) {
  std::free(ptr);
}

EMSCRIPTEN_KEEPALIVE
void free_buffer(void* ptr) {
  markdown_free_buffer(ptr);
}

int render_with_payload_mode(
  const char* source_ptr,
  int source_len,
  int allow_latex,
  int allow_mermaid,
  PayloadMode mode,
  bool already_normalized = false
) {
  if (source_ptr == nullptr || source_len < 0) {
    set_error(ErrorCode::InvalidInput, to_error_string(ErrorCode::InvalidInput));
    return 0;
  }

  const std::string_view source(source_ptr, static_cast<std::size_t>(source_len));
  const bool latex = allow_latex != 0;
  const bool mermaid = allow_mermaid != 0;

  if (mode == PayloadMode::HtmlOnly) {
    const std::uint32_t src_hash = already_normalized
      ? fsusblog::wasm::markdown::compute_source_fnv1a_utf16(source)
      : 0u;
    set_success_html(
      fsusblog::wasm::markdown::render_html_view(source, latex, mermaid, already_normalized),
      src_hash
    );
    return 1;
  }

  auto result = fsusblog::wasm::markdown::build_export_result(
    source,
    latex,
    mermaid,
    mode == PayloadMode::Full,
    mode == PayloadMode::Chunks,
    already_normalized
  );
  set_success(std::move(result), mode);
  return 1;
}

EMSCRIPTEN_KEEPALIVE
int markdown_render(const char* source_ptr, int source_len, int allow_latex, int allow_mermaid, int argument_count) {
  if (argument_count != 4) {
    set_error(ErrorCode::InvalidArgumentCount, to_error_string(ErrorCode::InvalidArgumentCount));
    return 0;
  }
  return render_with_payload_mode(source_ptr, source_len, allow_latex, allow_mermaid, PayloadMode::Full, false);
}

EMSCRIPTEN_KEEPALIVE
int markdown_render_profile(const char* source_ptr, int source_len, int allow_latex, int allow_mermaid, int payload_mode, int argument_count) {
  if (argument_count != 5) {
    set_error(ErrorCode::InvalidArgumentCount, to_error_string(ErrorCode::InvalidArgumentCount));
    return 0;
  }
  const bool already_normalized = (payload_mode & 0x100) != 0;
  const int base_mode = payload_mode & 0xFF;
  const auto mode = base_mode == 3
    ? PayloadMode::Chunks
    : base_mode == 2
    ? PayloadMode::HtmlOnly
    : base_mode == 1
      ? PayloadMode::Summary
      : PayloadMode::Full;
  return render_with_payload_mode(source_ptr, source_len, allow_latex, allow_mermaid, mode, already_normalized);
}

EMSCRIPTEN_KEEPALIVE
int render_markdown(const char* source_ptr, int source_len, int allow_latex, int allow_mermaid, int argument_count) {
  return markdown_render(source_ptr, source_len, allow_latex, allow_mermaid, argument_count);
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_html_ptr() {
  return ptr_or_empty(g_last_html);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_html_ptr() {
  return markdown_get_last_html_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_html_len() {
  return static_cast<int>(g_last_html.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_html_len() {
  return markdown_get_last_html_len();
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_metadata_ptr() {
  ensure_metadata_json_built();
  return ptr_or_empty(g_last_metadata_payload);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_metadata_ptr() {
  return markdown_get_last_metadata_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_metadata_len() {
  ensure_metadata_json_built();
  return static_cast<int>(g_last_metadata_payload.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_metadata_len() {
  return markdown_get_last_metadata_len();
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_error_ptr() {
  return ptr_or_empty(g_last_error);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_error_ptr() {
  return markdown_get_last_error_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_error_len() {
  return static_cast<int>(g_last_error.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_error_len() {
  return markdown_get_last_error_len();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_error_code() {
  return static_cast<int>(g_last_error_code);
}

EMSCRIPTEN_KEEPALIVE
int get_last_error_code() {
  return markdown_get_last_error_code();
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_features_ptr() {
  ensure_features_json_built();
  return ptr_or_empty(g_last_features_payload);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_features_ptr() {
  return markdown_get_last_features_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_features_len() {
  ensure_features_json_built();
  return static_cast<int>(g_last_features_payload.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_features_len() {
  return markdown_get_last_features_len();
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_placeholders_ptr() {
  ensure_placeholders_json_built();
  return ptr_or_empty(g_last_placeholders_payload);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_placeholders_ptr() {
  return markdown_get_last_placeholders_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_placeholders_len() {
  ensure_placeholders_json_built();
  return static_cast<int>(g_last_placeholders_payload.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_placeholders_len() {
  return markdown_get_last_placeholders_len();
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_chunks_ptr() {
  ensure_chunks_json_built();
  return ptr_or_empty(g_last_chunks_payload);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_chunks_ptr() {
  return markdown_get_last_chunks_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_chunks_len() {
  ensure_chunks_json_built();
  return static_cast<int>(g_last_chunks_payload.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_chunks_len() {
  return markdown_get_last_chunks_len();
}

EMSCRIPTEN_KEEPALIVE
const char* markdown_get_last_renderer_version_ptr() {
  return ptr_or_empty(g_last_renderer_version);
}

EMSCRIPTEN_KEEPALIVE
const char* get_last_renderer_version_ptr() {
  return markdown_get_last_renderer_version_ptr();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_renderer_version_len() {
  return static_cast<int>(g_last_renderer_version.size());
}

EMSCRIPTEN_KEEPALIVE
int get_last_renderer_version_len() {
  return markdown_get_last_renderer_version_len();
}

// ── Compact binary side-channel getters (zero JSON serialization/parsing) ──

EMSCRIPTEN_KEEPALIVE
std::uint32_t markdown_get_last_features_mask() {
  return g_last_features_mask;
}

EMSCRIPTEN_KEEPALIVE
const std::uint32_t* markdown_get_last_meta_ints_ptr() {
  return g_last_meta_ints;
}

EMSCRIPTEN_KEEPALIVE
const std::uint32_t* markdown_get_last_chunks_meta_ptr() {
  return g_last_chunks_meta.empty() ? nullptr : g_last_chunks_meta.data();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_chunks_meta_len() {
  return static_cast<int>(g_last_chunks_meta.size());
}

EMSCRIPTEN_KEEPALIVE
const std::uint32_t* markdown_get_last_chunks_utf16_ptr() {
  return g_last_chunks_utf16.empty() ? nullptr : g_last_chunks_utf16.data();
}

EMSCRIPTEN_KEEPALIVE
std::uint32_t markdown_get_last_source_hash() {
  return g_last_source_hash;
}

EMSCRIPTEN_KEEPALIVE
const std::uint32_t* markdown_get_last_placeholders_meta_ptr() {
  return g_last_placeholders_meta.empty() ? nullptr : g_last_placeholders_meta.data();
}

EMSCRIPTEN_KEEPALIVE
int markdown_get_last_placeholders_meta_len() {
  return static_cast<int>(g_last_placeholders_meta.size());
}

} // extern "C"
