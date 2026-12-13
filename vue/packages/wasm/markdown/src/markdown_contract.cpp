#include "markdown_contract.hpp"
#include "markdown_latex.hpp"
#include "markdown_mermaid.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cstring>
#include <deque>
#include <iterator>
#include <memory>
#include <unordered_map>
#include <unordered_set>
#include <cctype>
#include <string>
#include <string_view>
#include <vector>

#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

// Strip musl vfprintf/WASI stdio pulled in by libc++'s default -fno-exceptions abort handler.
#ifdef __EMSCRIPTEN__
_LIBCPP_BEGIN_NAMESPACE_STD
[[noreturn]] _LIBCPP_OVERRIDABLE_FUNC_VIS void __libcpp_verbose_abort(char const*, ...) noexcept {
  __builtin_trap();
}
_LIBCPP_END_NAMESPACE_STD
#endif

namespace fsusblog::wasm::markdown {
namespace {

constexpr std::string_view kCodeClass = "shiki";

using table_alignment = syntax_table_alignment;

struct arena_slice {
  std::uint32_t offset{0};
  std::uint32_t length{0};
};

struct footnote_def {
  arena_slice label;
  arena_slice content;
};

struct reference_def {
  arena_slice label;
  arena_slice url;
};

[[gnu::always_inline]] inline std::uint32_t hash_sv_fnv1a(std::string_view sv) noexcept {
  std::uint32_t h = 2166136261u;
  const unsigned char* p = reinterpret_cast<const unsigned char*>(sv.data());
  const std::size_t n = sv.size();
  for (std::size_t i = 0; i < n; ++i) {
    h ^= p[i];
    h *= 16777619u;
  }
  return h;
}

struct flat_sv_index {
  std::vector<std::uint32_t> slots; // 0 = empty, otherwise 1-based entry index
  std::size_t count{0};

  template <typename KeyFn>
  void rehash(std::size_t new_cap, KeyFn&& key_at) {
    slots.assign(new_cap, 0u);
    const std::size_t mask = new_cap - 1;
    for (std::size_t i = 0; i < count; ++i) {
      std::size_t pos = hash_sv_fnv1a(key_at(i)) & mask;
      while (slots[pos] != 0u) {
        pos = (pos + 1) & mask;
      }
      slots[pos] = static_cast<std::uint32_t>(i + 1);
    }
  }

  template <typename KeyFn>
  std::size_t find(std::string_view key, KeyFn&& key_at) const noexcept {
    const std::size_t cap = slots.size();
    if (cap == 0) return std::string_view::npos;
    const std::size_t mask = cap - 1;
    std::size_t pos = hash_sv_fnv1a(key) & mask;
    while (true) {
      const std::uint32_t entry = slots[pos];
      if (entry == 0u) return std::string_view::npos;
      if (key_at(entry - 1) == key) return entry - 1;
      pos = (pos + 1) & mask;
    }
  }

  template <typename KeyFn>
  void insert_new(std::size_t entry_index, std::string_view key, KeyFn&& key_at) {
    const std::size_t cap = slots.size();
    if (cap == 0 || (count + 1) * 10 >= cap * 6) {
      const std::size_t next_cap = cap == 0 ? 16 : cap * 2;
      count = entry_index;
      rehash(next_cap, key_at);
    }
    const std::size_t mask = slots.size() - 1;
    std::size_t pos = hash_sv_fnv1a(key) & mask;
    while (slots[pos] != 0u) {
      pos = (pos + 1) & mask;
    }
    slots[pos] = static_cast<std::uint32_t>(entry_index + 1);
    count = entry_index + 1;
  }
};

struct document_tables {
  std::string arena;
  std::vector<arena_slice> footnote_refs;
  flat_sv_index footnote_ref_index;
  std::vector<footnote_def> footnote_defs;
  flat_sv_index footnote_def_index;
  std::vector<reference_def> reference_defs;
  flat_sv_index reference_def_index;
  std::size_t max_reference_label_length = 0;
  std::size_t counted_reference_defs = 0;
  std::size_t max_reference_label_openers = 0;
  std::size_t block_depth = 0;
  std::size_t inline_depth = 0;
  bool in_link = false;

  [[gnu::always_inline]] std::string_view view(arena_slice s) const noexcept {
    return std::string_view(arena.data() + s.offset, s.length);
  }

  arena_slice intern(std::string_view sv) {
    const std::uint32_t off = static_cast<std::uint32_t>(arena.size());
    arena.append(sv.data(), sv.size());
    return {off, static_cast<std::uint32_t>(sv.size())};
  }

  std::size_t register_footnote_ref(std::string_view label) {
    auto key_at = [&](std::size_t i) noexcept { return view(footnote_refs[i]); };
    const std::size_t found = footnote_ref_index.find(label, key_at);
    if (found != std::string_view::npos) {
      return found + 1;
    }
    const std::size_t idx = footnote_refs.size();
    const arena_slice slice = intern(label);
    footnote_refs.push_back(slice);
    footnote_ref_index.insert_new(idx, view(slice), key_at);
    return idx + 1;
  }

  void set_footnote_def(std::string_view label, std::string_view content) {
    auto key_at = [&](std::size_t i) noexcept { return view(footnote_defs[i].label); };
    const std::size_t found = footnote_def_index.find(label, key_at);
    if (found != std::string_view::npos) {
      footnote_defs[found].content = intern(content);
      return;
    }
    const std::size_t idx = footnote_defs.size();
    const arena_slice lbl = intern(label);
    const arena_slice cnt = intern(content);
    footnote_defs.push_back({lbl, cnt});
    footnote_def_index.insert_new(idx, view(lbl), key_at);
  }

  bool find_footnote_content(std::string_view label, std::string_view& out_content) const noexcept {
    auto key_at = [&](std::size_t i) noexcept { return view(footnote_defs[i].label); };
    const std::size_t found = footnote_def_index.find(label, key_at);
    if (found != std::string_view::npos) {
      out_content = view(footnote_defs[found].content);
      return true;
    }
    return false;
  }

  void set_reference_def(std::string_view normalized_label, std::string_view url) {
    auto key_at = [&](std::size_t i) noexcept { return view(reference_defs[i].label); };
    const std::size_t found = reference_def_index.find(normalized_label, key_at);
    if (found != std::string_view::npos) {
      reference_defs[found].url = intern(url);
      return;
    }
    const std::size_t idx = reference_defs.size();
    const arena_slice lbl = intern(normalized_label);
    const arena_slice u = intern(url);
    reference_defs.push_back({lbl, u});
    reference_def_index.insert_new(idx, view(lbl), key_at);
    max_reference_label_length = std::max(max_reference_label_length, normalized_label.size());
  }

  std::size_t reference_label_opener_limit() {
    // New definitions append to this list. A duplicate only changes the URL.
    while (counted_reference_defs < reference_defs.size()) {
      const auto label = view(reference_defs[counted_reference_defs++].label);
      const auto openers = static_cast<std::size_t>(std::count(label.begin(), label.end(), '['));
      max_reference_label_openers = std::max(max_reference_label_openers, openers);
    }
    return max_reference_label_openers;
  }

  bool find_reference_url(std::string_view normalized_label, std::string_view& out_url) const noexcept {
    auto key_at = [&](std::size_t i) noexcept { return view(reference_defs[i].label); };
    const std::size_t found = reference_def_index.find(normalized_label, key_at);
    if (found != std::string_view::npos) {
      out_url = view(reference_defs[found].url);
      return true;
    }
    return false;
  }
};

std::string render_inline(
  std::string_view text,
  const render_request& request,
  document_tables& tables
);
void render_inline_into(
  std::string_view text,
  const render_request& request,
  document_tables& tables,
  std::string& out
);
std::string render_blockquote(
  const std::vector<std::string_view>& lines,
  std::size_t& index,
  const render_request& request,
  document_tables& tables,
  const std::vector<std::size_t>& line_columns
);
std::string render_document_v2(
  std::string_view source,
  const render_request& request,
  document_tables& tables,
  bool is_top_level,
  const std::vector<std::size_t>* column_origins = nullptr,
  const std::vector<std::string_view>* inherited_line_anchors = nullptr,
  std::vector<rendered_chunk_span>* out_chunks = nullptr
);

std::size_t count_lines(std::string_view text) {
  if (text.empty()) {
    return 0;
  }

  std::size_t lines = 1;
  const char* data = text.data();
  const std::size_t len = text.size();
  std::size_t i = 0;
#ifdef __wasm_simd128__
  const v128_t v_nl = wasm_i8x16_splat('\n');
  for (; i + 16 <= len; i += 16) {
    const int mask = wasm_i8x16_bitmask(wasm_i8x16_eq(wasm_v128_load(data + i), v_nl));
    if (mask != 0) {
      lines += static_cast<std::size_t>(__builtin_popcount(static_cast<unsigned>(mask)));
    }
  }
#endif
  for (; i < len; ++i) {
    if (data[i] == '\n') {
      ++lines;
    }
  }

  return lines;
}

std::size_t find_token_column(std::string_view line, std::string_view token) {
  const std::size_t index = line.find(token);
  return index == std::string_view::npos ? 0 : index + 1;
}

placeholder make_placeholder(
  placeholder_kind kind,
  std::string token,
  std::string label,
  std::string source,
  std::size_t line,
  std::size_t column,
  std::size_t end_line,
  std::size_t end_column,
  std::size_t start_offset,
  std::size_t end_offset
) {
  placeholder result;
  result.kind = kind;
  result.token = std::move(token);
  result.label = std::move(label);
  result.source = std::move(source);
  result.line = line;
  result.column = column;
  result.end_line = end_line;
  result.end_column = end_column;
  result.start_offset = start_offset;
  result.end_offset = end_offset;
  return result;
}

bool is_space(char ch) {
  return ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\f' || ch == '\v';
}

bool is_digit(char ch) {
  return ch >= '0' && ch <= '9';
}

std::string_view trim_left(std::string_view input) {
  std::size_t index = 0;
  while (index < input.size() && is_space(input[index])) {
    ++index;
  }
  return input.substr(index);
}

std::string_view trim_right(std::string_view input) {
  std::size_t index = input.size();
  while (index > 0 && is_space(input[index - 1])) {
    --index;
  }
  return input.substr(0, index);
}

std::string_view trim(std::string_view input) {
  return trim_right(trim_left(input));
}

[[gnu::always_inline]] inline void append_literal(std::string& out, std::string_view value) {
  out.append(value.data(), value.size());
}

[[gnu::always_inline]] inline void append_escaped(std::string& out, std::string_view value) {
  append_escaped_html(out, value);
}

[[gnu::always_inline]] inline void append_uint_dec(std::string& out, std::size_t value) {
  char buf[24];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
  }
}

[[gnu::always_inline]] inline unsigned char fast_ascii_lower(char ch) noexcept {
  const unsigned char u = static_cast<unsigned char>(ch);
  return (u >= 'A' && u <= 'Z') ? static_cast<unsigned char>(u + 32u) : u;
}

[[gnu::always_inline]] inline bool equals_ascii_ci(std::string_view value, std::string_view lower_literal) noexcept {
  if (value.size() != lower_literal.size()) return false;
  for (std::size_t i = 0; i < value.size(); ++i) {
    if (fast_ascii_lower(value[i]) != static_cast<unsigned char>(lower_literal[i])) return false;
  }
  return true;
}

[[gnu::always_inline]] inline bool starts_with_ascii_ci(std::string_view value, std::string_view lower_prefix) noexcept {
  if (value.size() < lower_prefix.size()) return false;
  for (std::size_t i = 0; i < lower_prefix.size(); ++i) {
    if (fast_ascii_lower(value[i]) != static_cast<unsigned char>(lower_prefix[i])) return false;
  }
  return true;
}

std::string to_lower_ascii(std::string_view input) {
  std::string output;
  output.reserve(input.size());
  for (char ch : input) {
    output.push_back(static_cast<char>(fast_ascii_lower(ch)));
  }
  return output;
}

std::string normalize_reference_label(std::string_view input) {
  std::string label;
  label.reserve(input.size());
  bool previous_space = false;
  for (char ch : trim(input)) {
    if (is_space(ch)) {
      if (!previous_space && !label.empty()) {
        label.push_back(' ');
      }
      previous_space = true;
      continue;
    }
    label.push_back(static_cast<char>(fast_ascii_lower(ch)));
    previous_space = false;
  }
  return label;
}

bool is_safe_url(std::string_view input) {
  const std::string_view url = trim(input);
  if (url.empty()) {
    return false;
  }

  for (const unsigned char ch : url) {
    if (ch <= 0x20 || ch == 0x7f || ch == '\\') {
      return false;
    }
  }

  if (url.starts_with("//")) {
    return false;
  }

  if (url.front() == '/' || url.front() == '#' || url.starts_with("./") || url.starts_with("../")) {
    return true;
  }

  const auto colon = url.find(':');
  if (colon == std::string_view::npos) {
    return true;
  }

  const std::string_view scheme = url.substr(0, colon);
  return equals_ascii_ci(scheme, "http") ||
    equals_ascii_ci(scheme, "https") ||
    equals_ascii_ci(scheme, "mailto") ||
    equals_ascii_ci(scheme, "tel");
}

void append_resolved_url(std::string& out, std::string_view base_url, std::string_view input) {
  const std::string_view url = trim(input);
  if (!is_safe_url(url)) {
    out.push_back('#');
    return;
  }

  const auto colon = url.find(':');
  if (url.front() == '/' || url.front() == '#' || url.starts_with("./") || url.starts_with("../") || colon != std::string_view::npos) {
    append_escaped_html(out, url);
    return;
  }

  const std::string_view base = trim(base_url);
  if (base.empty() || !is_safe_url(base)) {
    append_escaped_html(out, url);
    return;
  }

  append_escaped_html(out, base);
  if (base.back() != '/') {
    out.push_back('/');
  }
  append_escaped_html(out, url);
}

std::string resolve_url(std::string_view base_url, std::string_view input) {
  std::string out;
  out.reserve(input.size() + 16);
  append_resolved_url(out, base_url, input);
  return out;
}

std::size_t normalize_reference_label_into(std::string_view input, char* dest) noexcept {
  const std::string_view trimmed = trim(input);
  std::size_t out_len = 0;
  bool previous_space = false;
  for (char ch : trimmed) {
    if (is_space(ch)) {
      if (!previous_space) {
        dest[out_len++] = ' ';
        previous_space = true;
      }
    } else {
      dest[out_len++] = static_cast<char>(fast_ascii_lower(ch));
      previous_space = false;
    }
  }
  return out_len;
}

std::size_t earliest_reference_label_suffix(std::string_view label, std::size_t max_length) {
  if (label.size() <= max_length) {
    return 0;
  }
  std::size_t offset = trim_right(label).size();
  std::size_t length = 0;
  while (offset > 0) {
    if (is_space(label[offset - 1])) {
      do {
        --offset;
      } while (offset > 0 && is_space(label[offset - 1]));
      if (offset == 0) {
        break;
      }
      ++length;
    }
    if (++length > max_length) {
      return offset;
    }
    --offset;
  }
  return 0;
}

[[gnu::cold, gnu::noinline]]
std::size_t earliest_reference_opener_suffix(std::string_view label, document_tables& tables) {
  const std::size_t limit = tables.reference_label_opener_limit();
  std::size_t openers = 0;
  // Label normalization never removes a literal opening bracket.
  for (std::size_t offset = label.size(); offset > 0; --offset) {
    if (label[offset - 1] == '[' && ++openers > limit) {
      return offset;
    }
  }
  return 0;
}

bool find_reference_url(
  const document_tables& tables,
  std::string_view label,
  std::string_view& url_out
) {
  if (label.size() <= 128) {
    char stack_buf[128];
    const std::size_t n = normalize_reference_label_into(label, stack_buf);
    if (n == 0) {
      return false;
    }
    return tables.find_reference_url(std::string_view(stack_buf, n), url_out);
  }
  const std::string normalized = normalize_reference_label(label);
  if (normalized.empty()) {
    return false;
  }
  return tables.find_reference_url(normalized, url_out);
}

bool is_word_char(char ch) {
  return std::isalnum(static_cast<unsigned char>(ch)) != 0;
}

std::size_t count_repeated(std::string_view text, std::size_t index, char delimiter) {
  std::size_t count = 0;
  while (index + count < text.size() && text[index + count] == delimiter) {
    ++count;
  }
  return count;
}

bool can_open_emphasis(std::string_view text, std::size_t index, char delimiter, std::size_t run_length) {
  if (index + run_length >= text.size()) {
    return false;
  }

  const char next = text[index + run_length];
  if (is_space(next)) {
    return false;
  }

  if (delimiter == '_' && index > 0 && is_word_char(text[index - 1]) && is_word_char(next)) {
    return false;
  }

  return true;
}

bool can_close_emphasis(std::string_view text, std::size_t index, char delimiter, std::size_t run_length) {
  if (index == 0) {
    return false;
  }

  const char previous = text[index - 1];
  if (is_space(previous)) {
    return false;
  }

  if (delimiter == '_'
    && index + run_length < text.size()
    && is_word_char(previous)
    && is_word_char(text[index + run_length])) {
    return false;
  }

  return true;
}

std::size_t choose_emphasis_length(std::size_t run_length) {
  return std::min<std::size_t>(run_length, 3);
}

bool is_unescaped_at(std::string_view text, std::size_t pos) noexcept {
  std::size_t backslashes = 0;
  while (pos > backslashes && text[pos - 1 - backslashes] == '\\') {
    ++backslashes;
  }
  return (backslashes & 1u) == 0u;
}

bool contains_matched_backtick_span(std::string_view text, std::size_t start, std::size_t end) noexcept {
  std::size_t pos = text.find('`', start);
  while (pos != std::string_view::npos && pos < end) {
    const std::size_t run = count_repeated(text, pos, '`');
    if (is_unescaped_at(text, pos)) {
      std::size_t scan = pos + run;
      while (scan < text.size()) {
        const std::size_t close = text.find('`', scan);
        if (close == std::string_view::npos) {
          break;
        }
        const std::size_t close_run = count_repeated(text, close, '`');
        if (close_run == run) {
          return true;
        }
        scan = close + close_run;
      }
    }
    pos = text.find('`', pos + run);
  }
  return false;
}

bool find_inline_dollar_math_close(
  std::string_view text,
  std::size_t index,
  std::size_t& delim_len_out,
  std::size_t& close_out,
  std::size_t& dollar1_fail_until,
  std::size_t& dollar2_fail_until
) noexcept {
  const std::size_t len = text.size();
  if (index >= len || text[index] != '$' || !is_unescaped_at(text, index)) {
    return false;
  }

  // Inline $$...$$ span (e.g. inside paragraphs, emphasis, links, or tables).
  if (index + 1 < len && text[index + 1] == '$') {
    if (index + 2 >= len || index + 2 < dollar2_fail_until) {
      return false;
    }
    std::size_t cursor = index + 2;
    while (cursor < len) {
      const std::size_t close = text.find("$$", cursor);
      if (close == std::string_view::npos) {
        dollar2_fail_until = len;
        return false;
      }
      if (!is_unescaped_at(text, close)) {
        cursor = close + 1;
        continue;
      }
      const std::string_view body = trim(text.substr(index + 2, close - (index + 2)));
      if (body.empty()) {
        return false;
      }
      delim_len_out = 2;
      close_out = close;
      return true;
    }
    dollar2_fail_until = len;
    return false;
  }

  // Inline $...$ span following Pandoc/GitHub/KaTeX delimiter rules:
  // opening '$' cannot be followed by whitespace; closing '$' must be unescaped,
  // not preceded by whitespace, not followed by an ASCII digit, and cannot cross
  // raw line breaks or bare unescaped '$' characters.
  if (index + 1 >= len || index + 1 < dollar1_fail_until) {
    return false;
  }
  const char next_ch = text[index + 1];
  if (is_space(next_ch) || next_ch == '\n' || next_ch == '\r') {
    return false;
  }

  std::size_t cursor = index + 1;
  while (cursor < len) {
    const std::size_t close = text.find('$', cursor);
    if (close == std::string_view::npos) {
      dollar1_fail_until = len;
      return false;
    }
    const std::string_view span = text.substr(cursor, close - cursor);
    if (span.find('\n') != std::string_view::npos || span.find('\r') != std::string_view::npos) {
      return false;
    }
    if (span.find('`') != std::string_view::npos && contains_matched_backtick_span(text, cursor, close)) {
      return false;
    }
    if (!is_unescaped_at(text, close)) {
      cursor = close + 1;
      continue;
    }
    const char prev_ch = text[close - 1];
    const bool valid_close =
      close > index + 1 &&
      !is_space(prev_ch) &&
      prev_ch != '\n' &&
      prev_ch != '\r' &&
      !(close + 1 < len && is_digit(text[close + 1]));
    if (!valid_close) {
      // Valid LaTeX cannot contain a bare unescaped '$'; stopping here avoids
      // swallowing currency like "$5, where $x$" and preserves O(N) scanning.
      return false;
    }
    delim_len_out = 1;
    close_out = close;
    return true;
  }
  return false;
}

bool has_inline_dollar_math(std::string_view source) noexcept {
  std::size_t dollar1_fail_until = 0;
  std::size_t dollar2_fail_until = 0;
  std::size_t pos = 0;
  while (pos < source.size()) {
    const std::size_t hit = source.find('$', pos);
    if (hit == std::string_view::npos) {
      return false;
    }
    std::size_t dlen = 0;
    std::size_t close = 0;
    if (find_inline_dollar_math_close(source, hit, dlen, close, dollar1_fail_until, dollar2_fail_until)) {
      return true;
    }
    pos = (hit + 1 < source.size() && source[hit + 1] == '$') ? (hit + 2) : (hit + 1);
  }
  return false;
}

std::size_t scan_emphasis_close_tracked(
  std::string_view text,
  std::size_t start_index,
  char delimiter,
  std::size_t delimiter_length,
  std::size_t& fail_until_out,
  bool allow_latex = true
) noexcept {
  std::size_t first_backtick = text.size();
  std::size_t index = start_index;
  std::size_t dollar1_fail_until = 0;
  std::size_t dollar2_fail_until = 0;
  while (index < text.size()) {
    if (text[index] == '\\' && index + 1 < text.size()) {
      if (allow_latex && (text[index + 1] == '(' || text[index + 1] == '[')) {
        const std::string_view needle = text[index + 1] == '(' ? std::string_view{"\\)"} : std::string_view{"\\]"};
        const std::size_t close = text.find(needle, index + 2);
        if (close != std::string_view::npos) {
          index = close + 2;
          continue;
        }
      }
      index += 2;
      continue;
    }

    if (allow_latex && text[index] == '$') {
      std::size_t dlen = 0;
      std::size_t close = 0;
      if (find_inline_dollar_math_close(text, index, dlen, close, dollar1_fail_until, dollar2_fail_until)) {
        index = close + dlen;
        continue;
      }
      if (index + 1 < text.size() && text[index + 1] == '$') {
        index += 2;
        continue;
      }
      ++index;
      continue;
    }

    if (text[index] == '`') {
      const std::size_t tick_run = count_repeated(text, index, '`');
      if (tick_run == 1) {
        const std::size_t close = text.find('`', index + 1);
        if (close == std::string_view::npos) {
          if (first_backtick == text.size()) {
            first_backtick = index;
          }
          break;
        }
        if (count_repeated(text, close, '`') == 1) {
          index = close + 1;
          continue;
        }
        if (first_backtick == text.size()) {
          first_backtick = index;
        }
        index = close + 1;
        continue;
      }
      if (first_backtick == text.size()) {
        first_backtick = index;
      }
      const std::size_t close = text.find('`', index + 1);
      if (close == std::string_view::npos) {
        break;
      }

      index = close + 1;
      continue;
    }

    if (text[index] == delimiter) {
      const std::size_t close_run = count_repeated(text, index, delimiter);
      if (close_run >= delimiter_length && can_close_emphasis(text, index, delimiter, delimiter_length)) {
        return index;
      }

      index += close_run;
      continue;
    }

    ++index;
  }

  if (first_backtick > fail_until_out) {
    fail_until_out = first_backtick;
  }
  return std::string_view::npos;
}

bool find_emphasis_match(
  std::string_view text,
  std::size_t index,
  std::size_t (&star_fail_until)[4],
  std::size_t (&under_fail_until)[4],
  std::size_t& delimiter_length_out,
  std::size_t& close_index_out,
  bool allow_latex = true
) noexcept {
  const char delimiter = text[index];
  if (delimiter != '*' && delimiter != '_') {
    return false;
  }

  const std::size_t open_run = count_repeated(text, index, delimiter);
  if (open_run == 0) {
    return false;
  }

  auto& fail_until = (delimiter == '*') ? star_fail_until : under_fail_until;

  for (std::size_t delimiter_length = choose_emphasis_length(open_run); delimiter_length > 0; --delimiter_length) {
    if (open_run < delimiter_length || !can_open_emphasis(text, index, delimiter, delimiter_length)) {
      if (delimiter_length == 1) {
        break;
      }
      continue;
    }

    const std::size_t search_start = index + delimiter_length;
    if (search_start < fail_until[delimiter_length]) {
      if (delimiter_length == 1) {
        break;
      }
      continue;
    }

    const std::size_t close_index = scan_emphasis_close_tracked(
      text,
      search_start,
      delimiter,
      delimiter_length,
      fail_until[delimiter_length],
      allow_latex
    );
    if (close_index == std::string_view::npos || close_index <= search_start) {
      if (delimiter_length == 1) {
        break;
      }
      continue;
    }

    delimiter_length_out = delimiter_length;
    close_index_out = close_index;
    return true;
  }

  return false;
}

void escape_and_wrap_code_into(std::string& out, std::string_view code, std::string_view language = {}) {
  out.append("<pre class=\"");
  out.append(kCodeClass);
  out.append("\"><code");
  if (!language.empty()) {
    out.append(" class=\"language-");
    append_escaped_html(out, language);
    out.push_back('"');
  }
  out.push_back('>');
  append_escaped_html(out, code);
  out.append("</code></pre>");
}

std::string escape_and_wrap_code(std::string_view code, std::string_view language = {}) {
  std::string out;
  out.reserve(code.size() + 64);
  escape_and_wrap_code_into(out, code, language);
  return out;
}

void append_image(std::string& out, std::string_view alt, std::string_view url, std::string_view base_url) {
  out.append("<img loading=\"lazy\" decoding=\"async\" referrerpolicy=\"no-referrer\" src=\"");
  append_resolved_url(out, base_url, url);
  out.append("\" alt=\"");
  append_escaped_html(out, alt);
  out.append("\" />");
}

void append_link(std::string& out, std::string_view label, std::string_view url, std::string_view base_url) {
  out.append("<a href=\"");
  append_resolved_url(out, base_url, url);
  out.append("\" rel=\"noopener noreferrer\" target=\"_blank\">");
  append_escaped_html(out, label);
  out.append("</a>");
}

struct backtick_scan_state {
  bool no_more_backtick{false};
  std::uint64_t dead_mask{0};
  std::uint32_t fail_count{0};
  bool indexed{false};
  std::size_t last_pos_small[16]{};
  std::unique_ptr<std::unordered_map<std::size_t, std::size_t>> last_pos_overflow;

  void build_index(std::string_view text, std::size_t start) {
    indexed = true;
    std::size_t cursor = start;
    while (cursor < text.size()) {
      const std::size_t pos = text.find('`', cursor);
      if (pos == std::string_view::npos) {
        break;
      }
      const std::size_t run = count_repeated(text, pos, '`');
      if (run < 16) {
        last_pos_small[run] = pos + 1; // 1-based so 0 means absent
      } else {
        if (!last_pos_overflow) {
          last_pos_overflow = std::make_unique<std::unordered_map<std::size_t, std::size_t>>();
        }
        (*last_pos_overflow)[run] = pos;
      }
      cursor = pos + run;
    }
  }

  bool find_end(
    std::string_view text,
    std::size_t index,
    std::size_t& close_out,
    std::size_t& run_length_out
  ) {
    if (text[index] != '`') {
      return false;
    }
    const std::size_t run_length = count_repeated(text, index, '`');
    run_length_out = run_length;
    if (run_length == 0 || no_more_backtick) {
      return false;
    }
    if (run_length <= 64 && ((dead_mask >> (run_length - 1)) & 1ULL) != 0ULL) {
      return false;
    }
    if (indexed) {
      if (run_length < 16) {
        const std::size_t last1 = last_pos_small[run_length];
        if (last1 == 0 || (last1 - 1) <= index) {
          return false;
        }
      } else if (!last_pos_overflow) {
        return false;
      } else {
        const auto it = last_pos_overflow->find(run_length);
        if (it == last_pos_overflow->end() || it->second <= index) {
          return false;
        }
      }
    }

    std::size_t cursor = index + run_length;
    const std::size_t first_close = text.find('`', cursor);
    if (first_close == std::string_view::npos) {
      no_more_backtick = true;
      return false;
    }
    cursor = first_close;
    while (cursor < text.size()) {
      const std::size_t close = (cursor == first_close) ? first_close : text.find('`', cursor);
      if (close == std::string_view::npos) {
        break;
      }
      const std::size_t close_run = count_repeated(text, close, '`');
      if (close_run == run_length) {
        close_out = close;
        return true;
      }
      cursor = close + close_run;
    }

    if (run_length <= 64) {
      dead_mask |= (1ULL << (run_length - 1));
    }
    if (++fail_count == 4 && !indexed) {
      build_index(text, index + run_length);
    }
    return false;
  }
};

void append_code_span_known(
  std::string_view text,
  std::size_t index,
  std::size_t close,
  std::size_t run_length,
  std::string& out
) {
  std::string_view raw = text.substr(index + run_length, close - index - run_length);
  const bool has_nl = raw.find('\n') != std::string_view::npos;
  if (!has_nl) {
    if (raw.size() >= 2 && raw.front() == ' ' && raw.back() == ' ') {
      bool has_non_space = false;
      for (char c : raw) {
        if (c != ' ') { has_non_space = true; break; }
      }
      if (has_non_space) {
        raw = raw.substr(1, raw.size() - 2);
      }
    }
    out.append("<code>");
    append_escaped_html(out, raw);
    out.append("</code>");
  } else {
    std::string code(raw);
    std::replace(code.begin(), code.end(), '\n', ' ');
    if (code.size() >= 2 && code.front() == ' ' && code.back() == ' ') {
      const bool has_non_space = std::any_of(code.begin(), code.end(), [](char ch) { return ch != ' '; });
      if (has_non_space) {
        code.erase(code.begin());
        code.pop_back();
      }
    }
    out.append("<code>");
    append_escaped_html(out, code);
    out.append("</code>");
  }
}

bool contains_code_span(std::string_view text) {
  const std::size_t first = text.find('`');
  if (first == std::string_view::npos) {
    return false;
  }
  std::size_t index = first;
  backtick_scan_state bt;
  while (index < text.size() && !bt.no_more_backtick) {
    const std::size_t code_index = index == first ? first : text.find('`', index);
    if (code_index == std::string_view::npos) {
      return false;
    }
    std::size_t close = 0;
    std::size_t run_length = 0;
    if (bt.find_end(text, code_index, close, run_length)) {
      return true;
    }
    index = code_index + run_length;
  }
  return false;
}

void append_inline_flow_class_attr(
  std::string& out,
  std::string_view text,
  std::string_view base_class,
  std::string_view code_class
) {
  out.append(" class=\"");
  out.append(base_class.data(), base_class.size());
  if (contains_code_span(text)) {
    out.push_back(' ');
    out.append(code_class.data(), code_class.size());
  }
  out.push_back('"');
}

constexpr std::array<std::uint8_t, 256> kInlineSpecialLut = []() {
  std::array<std::uint8_t, 256> lut{};
  lut[static_cast<unsigned char>('\\')] = 1;
  lut[static_cast<unsigned char>('$')] = 1;
  lut[static_cast<unsigned char>('`')] = 1;
  lut[static_cast<unsigned char>('~')] = 1;
  lut[static_cast<unsigned char>('<')] = 1;
  lut[static_cast<unsigned char>('[')] = 1;
  lut[static_cast<unsigned char>('!')] = 1;
  lut[static_cast<unsigned char>('*')] = 1;
  lut[static_cast<unsigned char>('_')] = 1;
  lut[static_cast<unsigned char>('&')] = 2;
  lut[static_cast<unsigned char>('>')] = 2;
  lut[static_cast<unsigned char>('"')] = 2;
  lut[static_cast<unsigned char>('\'')] = 2;
  return lut;
}();

std::size_t find_inline_link_label_end(
  std::string_view text,
  std::size_t open_bracket,
  bool allow_latex,
  std::size_t& next_rbracket,
  backtick_scan_state& backtick_state
) noexcept {
  const std::size_t len = text.size();
  if (next_rbracket < open_bracket + 1) {
    next_rbracket = text.find(']', open_bracket + 1);
  }
  if (next_rbracket == std::string_view::npos) {
    return std::string_view::npos;
  }
  // Fast path: labels without escapes, code spans, or dollar math spans.
  const std::string_view quick = text.substr(open_bracket + 1, next_rbracket - (open_bracket + 1));
  if (quick.find_first_of("\\`$") == std::string_view::npos) {
    return next_rbracket;
  }

  std::size_t dollar1_fail_until = 0;
  std::size_t dollar2_fail_until = 0;
  std::size_t pos = open_bracket + 1;
  while (pos < len) {
    const char ch = text[pos];
    if (ch == '\\' && pos + 1 < len) {
      if (allow_latex && (text[pos + 1] == '(' || text[pos + 1] == '[')) {
        const std::string_view needle = text[pos + 1] == '(' ? std::string_view{"\\)"} : std::string_view{"\\]"};
        const std::size_t close = text.find(needle, pos + 2);
        if (close != std::string_view::npos) {
          pos = close + 2;
          continue;
        }
      }
      pos += 2;
      continue;
    }
    if (ch == '`') {
      std::size_t close = 0;
      std::size_t run_length = 0;
      if (backtick_state.find_end(text, pos, close, run_length)) {
        pos = close + run_length;
        continue;
      }
      pos += run_length;
      continue;
    }
    if (allow_latex && ch == '$') {
      std::size_t dlen = 0;
      std::size_t close = 0;
      if (find_inline_dollar_math_close(text, pos, dlen, close, dollar1_fail_until, dollar2_fail_until)) {
        pos = close + dlen;
        continue;
      }
      pos += (pos + 1 < len && text[pos + 1] == '$') ? 2 : 1;
      continue;
    }
    if (ch == ']') {
      return pos;
    }
    ++pos;
  }
  return std::string_view::npos;
}

constexpr std::size_t kMaxMarkdownBlockDepth = 64;
constexpr std::size_t kMaxMarkdownInlineDepth = 64;

struct recursion_depth_guard {
  std::size_t& depth;
  explicit recursion_depth_guard(std::size_t& value) noexcept : depth(value) { ++depth; }
  ~recursion_depth_guard() noexcept { --depth; }
};

void render_inline_into(
  std::string_view text,
  const render_request& request,
  document_tables& tables,
  std::string& out
) {
  if (text.empty()) return;
  // Small unformatted spans are common in link labels and emphasis bodies.
  if (text.size() <= 24) {
    std::size_t plain = 0;
    while (plain < text.size() && !kInlineSpecialLut[static_cast<unsigned char>(text[plain])]) {
      ++plain;
    }
    if (plain == text.size()) {
      out.append(text);
      return;
    }
  }
  if (tables.inline_depth >= kMaxMarkdownInlineDepth) {
    append_escaped_html(out, text);
    return;
  }
  const recursion_depth_guard inline_guard(tables.inline_depth);
  const char* data = text.data();
  const std::size_t len = text.size();
  std::size_t index = 0;
  std::size_t segment_start = 0;

  // Monotone forward cursors and watermarks avoid rescanning distant delimiters.
  std::size_t next_latex_paren = 0;
  std::size_t next_latex_bracket = 0;
  std::size_t dollar1_fail_until = 0;
  std::size_t dollar2_fail_until = 0;
  std::size_t next_double_tilde = 0;
  std::size_t next_gt = 0;
  std::size_t next_at = 0;
  std::size_t next_space = 0;
  std::size_t next_colon = 0;
  std::size_t next_rbracket = 0;
  std::size_t next_rparen = 0;
  std::size_t cached_ref_label_end = std::string_view::npos;
  std::size_t cached_ref_end = std::string_view::npos;
  std::size_t cached_collapsed_label_start = 0;
  bool cached_collapsed_opener_bound = false;
  std::size_t star_fail_until[4] = {0, 0, 0, 0};
  std::size_t under_fail_until[4] = {0, 0, 0, 0};
  backtick_scan_state backtick_state;

  auto flush_segment = [&](std::size_t end) {
    if (end > segment_start) {
      out.append(data + segment_start, end - segment_start);
    }
  };

  auto find_next_char = [&](std::size_t& cursor, char target, std::size_t from) noexcept -> std::size_t {
    if (cursor < from) {
      cursor = text.find(target, from);
    }
    return cursor;
  };

  auto find_inline_reference = [&](std::size_t label_end, std::string_view label, std::string_view& ref_url) {
    const bool reused_closer = cached_ref_label_end == label_end;
    if (!reused_closer) {
      cached_ref_label_end = label_end;
      const std::size_t ref_start = label_end + 2;
      cached_ref_end = text.find(']', ref_start);
      if (cached_ref_end == std::string_view::npos) {
        return false;
      }
      if (cached_ref_end != ref_start) {
        if (find_reference_url(tables, text.substr(ref_start, cached_ref_end - ref_start), ref_url)) {
          // The caller consumes the closer on a hit.
          return true;
        }
        // Other openings with this closer use the same explicit reference label.
        cached_ref_end = std::string_view::npos;
        return false;
      }
      // Subsequent openings only shorten this collapsed reference's normalized suffix.
      cached_collapsed_label_start = static_cast<std::size_t>(label.data() - data) +
        earliest_reference_label_suffix(label, tables.max_reference_label_length);
      cached_collapsed_opener_bound = false;
    } else if (cached_ref_end == std::string_view::npos) {
      return false;
    }
    const auto label_start = static_cast<std::size_t>(label.data() - data);
    if (label_start < cached_collapsed_label_start) {
      return false;
    }
    if (reused_closer && !cached_collapsed_opener_bound && label.size() > 128) {
      cached_collapsed_opener_bound = true;
      const std::size_t skip = earliest_reference_opener_suffix(label, tables);
      if (skip != 0) {
        cached_collapsed_label_start = label_start + skip;
        return false;
      }
    }
    return find_reference_url(tables, label, ref_url);
  };

#ifdef __wasm_simd128__
  // Zero-false-positive nibble classifier for kInlineSpecialLut (13 bytes across 5 high nibbles).
  // hi: 2->0x01, 3->0x02, 5->0x04, 6->0x08, 7->0x10; 8..15->0 (skips all UTF-8 >= 0x80 automatically)
  const v128_t kInlineMask0F = wasm_i8x16_const_splat(0x0F);
  const v128_t kInlineZero = wasm_i8x16_const_splat(0);
  const v128_t kInlineHiLut = wasm_i8x16_const(
    0x00, 0x00, 0x01, 0x02, 0x00, 0x04, 0x08, 0x10,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
  const v128_t kInlineLoLut = wasm_i8x16_const(
    0x08, 0x01, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01,
    0x00, 0x00, 0x01, 0x04, 0x06, 0x00, 0x12, 0x04);
#endif

  while (index < len) {
    // Fast-skip non-special ASCII + UTF-8 bytes in 16-byte SIMD128 chunks (zero false positives)
#ifdef __wasm_simd128__
    while (index + 16 <= len) {
      const v128_t v = wasm_v128_load(data + index);
      const v128_t hit = wasm_v128_and(
        wasm_i8x16_swizzle(kInlineLoLut, wasm_v128_and(v, kInlineMask0F)),
        wasm_i8x16_swizzle(kInlineHiLut, wasm_u8x16_shr(v, 4)));
      if (wasm_v128_any_true(hit)) {
        const std::uint32_t m =
          static_cast<std::uint32_t>(~wasm_i8x16_bitmask(wasm_i8x16_eq(hit, kInlineZero))) & 0xFFFFu;
        index += static_cast<std::size_t>(__builtin_ctz(m));
        break;
      }
      index += 16;
    }
    if (index < len && !kInlineSpecialLut[static_cast<unsigned char>(data[index])]) {
      while (index < len && !kInlineSpecialLut[static_cast<unsigned char>(data[index])]) {
        ++index;
      }
    }
#else
    while (index < len && !kInlineSpecialLut[static_cast<unsigned char>(data[index])]) {
      ++index;
    }
#endif
    if (index >= len) {
      break;
    }

    const char ch = data[index];
    if (kInlineSpecialLut[static_cast<unsigned char>(ch)] == 2) {
      flush_segment(index);
      switch (ch) {
        case '&': out.append("&amp;"); break;
        case '>': out.append("&gt;"); break;
        case '"': out.append("&quot;"); break;
        case '\'': out.append("&#39;"); break;
        default: out.push_back(ch); break;
      }
      ++index;
      segment_start = index;
      continue;
    }

    if (ch == '\\' && index + 1 < len) {
      const char next_ch = data[index + 1];
      if (request.allow_latex && (next_ch == '(' || next_ch == '[')) {
        std::size_t& latex_cursor = (next_ch == '(') ? next_latex_paren : next_latex_bracket;
        if (latex_cursor < index + 2) {
          const std::string_view needle = next_ch == '(' ? std::string_view{"\\)"} : std::string_view{"\\]"};
          latex_cursor = text.find(needle, index + 2);
        }
        if (latex_cursor != std::string_view::npos) {
          const std::size_t close = latex_cursor;
          flush_segment(index);
          const std::string_view math = text.substr(index + 2, close - index - 2);
          out.append(latex::render_fragment({
            math,
            latex::fragment_kind::inline_math
          }));
          index = close + 2;
          segment_start = index;
          continue;
        }
      }
      if (!request.allow_latex && (next_ch == '(' || next_ch == ')' || next_ch == '[' || next_ch == ']')) {
        ++index;
        continue;
      }
      flush_segment(index);
      append_escaped_html(out, text.substr(index + 1, 1));
      index += 2;
      segment_start = index;
      continue;
    }

    if (ch == '$') {
      if (request.allow_latex) {
        std::size_t dlen = 0;
        std::size_t close = 0;
        if (find_inline_dollar_math_close(text, index, dlen, close, dollar1_fail_until, dollar2_fail_until)) {
          flush_segment(index);
          const std::string_view math = text.substr(index + dlen, close - index - dlen);
          out.append(latex::render_fragment({
            math,
            latex::fragment_kind::inline_math
          }));
          index = close + dlen;
          segment_start = index;
          continue;
        }
        if (index + 1 < len && data[index + 1] == '$') {
          index += 2;
          continue;
        }
      }
      ++index;
      continue;
    }

    if (ch == '`') {
      std::size_t close = 0;
      std::size_t run_length = 0;
      if (backtick_state.find_end(text, index, close, run_length)) {
        flush_segment(index);
        append_code_span_known(text, index, close, run_length, out);
        index = close + run_length;
        segment_start = index;
        continue;
      }
      index += run_length;
      continue;
    }

    if (ch == '~' && next_double_tilde != std::string_view::npos && index + 1 < len && data[index + 1] == '~') {
      if (next_double_tilde < index + 2) {
        next_double_tilde = text.find("~~", index + 2);
      }
      if (next_double_tilde != std::string_view::npos && next_double_tilde > index + 2) {
        const std::size_t close = next_double_tilde;
        flush_segment(index);
        out.append("<del>");
        render_inline_into(text.substr(index + 2, close - index - 2), request, tables, out);
        out.append("</del>");
        index = close + 2;
        segment_start = index;
        continue;
      }
    }

    if (ch == '<') {
      if (next_gt != std::string_view::npos) {
        const std::size_t close = find_next_char(next_gt, '>', index + 1);
        if (close != std::string_view::npos) {
          const std::string_view target = text.substr(index + 1, close - index - 1);
          const bool is_autolink = starts_with_ascii_ci(target, "http://")
            || starts_with_ascii_ci(target, "https://")
            || starts_with_ascii_ci(target, "mailto:");
          bool is_email = false;
          if (!is_autolink) {
            const std::size_t at_pos = find_next_char(next_at, '@', index + 1);
            if (at_pos < close) {
              const std::size_t sp_pos = find_next_char(next_space, ' ', index + 1);
              if (sp_pos >= close) {
                const std::size_t col_pos = find_next_char(next_colon, ':', index + 1);
                is_email = col_pos >= close;
              }
            }
          }
          if (!tables.in_link && (is_autolink || is_email)) {
            flush_segment(index);
            if (is_email) {
              std::string href;
              href.reserve(7 + target.size());
              href.append("mailto:");
              href.append(target.data(), target.size());
              append_link(out, target, href, request.base_url);
            } else {
              append_link(out, target, target, request.base_url);
            }
            index = close + 1;
            segment_start = index;
            continue;
          }
        }
      }
      flush_segment(index);
      out.append("&lt;");
      ++index;
      segment_start = index;
      continue;
    }

    // Footnote reference [^label]
    if (ch == '[' && next_rbracket != std::string_view::npos && index + 1 < len && data[index + 1] == '^') {
      const std::size_t label_end = find_next_char(next_rbracket, ']', index + 2);
      if (label_end != std::string_view::npos) {
        const std::string_view label = text.substr(index + 2, label_end - index - 2);
        if (!label.empty()) {
          flush_segment(index);
          const std::size_t fn_index = tables.register_footnote_ref(label);

          out.append("<sup><a href=\"#fn-");
          append_escaped_html(out, label);
          out.append("\" id=\"fnref-");
          append_escaped_html(out, label);
          out.append("\" class=\"footnote-ref\">");
          append_uint_dec(out, fn_index);
          out.append("</a></sup>");

          index = label_end + 1;
          segment_start = index;
          continue;
        }
      }
    }

    if (ch == '!' && next_rbracket != std::string_view::npos && index + 1 < len && data[index + 1] == '[') {
      const std::size_t label_end = find_next_char(next_rbracket, ']', index + 2);
      if (label_end != std::string_view::npos) {
        if (label_end + 1 < len && data[label_end + 1] == '(') {
          const std::size_t url_end = find_next_char(next_rparen, ')', label_end + 2);
          if (url_end != std::string_view::npos) {
            flush_segment(index);
            append_image(out, text.substr(index + 2, label_end - index - 2), text.substr(label_end + 2, url_end - label_end - 2), request.base_url);
            index = url_end + 1;
            segment_start = index;
            continue;
          }
        } else if (label_end + 1 < len && data[label_end + 1] == '[' && !tables.reference_defs.empty()) {
          const std::string_view alt = text.substr(index + 2, label_end - index - 2);
          std::string_view ref_url;
          if (find_inline_reference(label_end, alt, ref_url)) {
            flush_segment(index);
            append_image(out, alt, ref_url, request.base_url);
            index = cached_ref_end + 1;
            segment_start = index;
            continue;
          }
        }
      }
    }

    if (!tables.in_link && ch == '[' && next_rbracket != std::string_view::npos) {
      const std::size_t label_end = find_inline_link_label_end(
        text,
        index,
        request.allow_latex,
        next_rbracket,
        backtick_state
      );
      if (label_end != std::string_view::npos) {
        if (label_end + 1 < len && data[label_end + 1] == '(') {
          const std::size_t url_end = find_next_char(next_rparen, ')', label_end + 2);
          if (url_end != std::string_view::npos) {
            const std::string_view label = text.substr(index + 1, label_end - index - 1);
            const std::string_view url = text.substr(label_end + 2, url_end - label_end - 2);
            flush_segment(index);
            out.append("<a href=\"");
            append_resolved_url(out, request.base_url, url);
            out.append("\" rel=\"noopener noreferrer\" target=\"_blank\">");
            struct in_link_guard {
              bool& flag;
              bool previous;
              explicit in_link_guard(bool& target) noexcept : flag(target), previous(target) { flag = true; }
              ~in_link_guard() noexcept { flag = previous; }
            } link_guard(tables.in_link);
            render_inline_into(label, request, tables, out);
            out.append("</a>");
            index = url_end + 1;
            segment_start = index;
            continue;
          }
        } else if (label_end + 1 < len && data[label_end + 1] == '[' && !tables.reference_defs.empty()) {
          const std::string_view label = text.substr(index + 1, label_end - index - 1);
          std::string_view ref_url;
          if (find_inline_reference(label_end, label, ref_url)) {
            flush_segment(index);
            out.append("<a href=\"");
            append_resolved_url(out, request.base_url, ref_url);
            out.append("\" rel=\"noopener noreferrer\" target=\"_blank\">");
            struct in_link_guard {
              bool& flag;
              bool previous;
              explicit in_link_guard(bool& target) noexcept : flag(target), previous(target) { flag = true; }
              ~in_link_guard() noexcept { flag = previous; }
            } link_guard(tables.in_link);
            render_inline_into(label, request, tables, out);
            out.append("</a>");
            index = cached_ref_end + 1;
            segment_start = index;
            continue;
          }
        }
      }
    }

    if (ch == '*' || ch == '_') {
      std::size_t delimiter_length = 0;
      std::size_t close_index = 0;
      if (find_emphasis_match(text, index, star_fail_until, under_fail_until, delimiter_length, close_index, request.allow_latex)) {
        flush_segment(index);
        const std::string_view inner = text.substr(index + delimiter_length, close_index - index - delimiter_length);
        switch (delimiter_length) {
          case 3:
            out.append("<strong><em>");
            render_inline_into(inner, request, tables, out);
            out.append("</em></strong>");
            break;
          case 2:
            out.append("<strong>");
            render_inline_into(inner, request, tables, out);
            out.append("</strong>");
            break;
          case 1:
            out.append("<em>");
            render_inline_into(inner, request, tables, out);
            out.append("</em>");
            break;
          default:
            break;
        }
        index = close_index + delimiter_length;
        segment_start = index;
        continue;
      }
    }

    ++index;
  }

  flush_segment(len);
}

std::string render_inline(
  std::string_view text,
  const render_request& request,
  document_tables& tables
) {
  std::string out;
  out.reserve(text.size() + 64);
  render_inline_into(text, request, tables, out);
  return out;
}

bool render_heading_into(
  std::string& out,
  std::string_view line,
  const render_request& request,
  document_tables& tables,
  std::string_view anchor_id = {}
) {
  const std::string_view trimmed = trim_left(line);
  std::size_t level = 0;
  while (level < trimmed.size() && trimmed[level] == '#') {
    ++level;
  }
  if (level == 0 || level > 6 || (level < trimmed.size() && trimmed[level] != ' ')) {
    return false;
  }

  std::string_view content = trim(trimmed.substr(std::min(level + 1, trimmed.size())));
  while (content.size() > 1 && content.back() == '#') {
    content = trim_right(content.substr(0, content.size() - 1));
  }
  out.append("<h");
  out.push_back(static_cast<char>('0' + level));
  if (!anchor_id.empty()) {
    out.append(" id=\"");
    out.append(anchor_id);
    out.push_back('"');
  }
  out.push_back('>');
  render_inline_into(content, request, tables, out);
  out.append("</h");
  out.push_back(static_cast<char>('0' + level));
  out.push_back('>');
  return true;
}

std::string render_heading(
  std::string_view line,
  const render_request& request,
  document_tables& tables,
  std::string_view anchor_id = {}
) {
  std::string out;
  out.reserve(line.size() + anchor_id.size() + 40);
  if (!render_heading_into(out, line, request, tables, anchor_id)) {
    return {};
  }
  return out;
}

bool parse_unordered_list_item(std::string_view line, std::string_view& content) {
  const std::string_view trimmed = trim_left(line);
  if (trimmed.size() < 2) {
    return false;
  }

  const char marker = trimmed[0];
  if ((marker != '-' && marker != '*' && marker != '+') || trimmed[1] != ' ') {
    return false;
  }

  content = trim_left(trimmed.substr(2));
  return true;
}

bool parse_ordered_list_item(std::string_view line, std::string_view& content) {
  const std::string_view trimmed = trim_left(line);
  if (trimmed.empty()) {
    return false;
  }

  std::size_t index = 0;
  while (index < trimmed.size() && is_digit(trimmed[index])) {
    ++index;
  }

  if (index == 0 || index + 1 >= trimmed.size()) {
    return false;
  }

  if ((trimmed[index] != '.' && trimmed[index] != ')') || trimmed[index + 1] != ' ') {
    return false;
  }

  content = trim_left(trimmed.substr(index + 2));
  return true;
}

bool is_horizontal_rule(std::string_view line) {
  const std::string_view trimmed = trim(line);
  if (trimmed.size() < 3) {
    return false;
  }

  const char marker = trimmed.front();
  if (marker != '-' && marker != '*' && marker != '_') {
    return false;
  }

  for (char ch : trimmed) {
    if (ch != marker) {
      return false;
    }
  }

  return true;
}

int parse_setext_heading_level(std::string_view line) {
  const std::string_view trimmed = trim(line);
  if (trimmed.empty()) {
    return 0;
  }

  const char marker = trimmed.front();
  if (marker != '=' && marker != '-') {
    return 0;
  }

  for (char ch : trimmed) {
    if (ch != marker) {
      return 0;
    }
  }

  return marker == '=' ? 1 : 2;
}

bool is_indented_code_line(std::string_view line, std::size_t column = 0) {
  const std::size_t start_column = column;
  for (char ch : line) {
    if (ch == ' ') {
      ++column;
    } else if (ch == '\t') {
      column += 4 - column % 4;
    } else {
      break;
    }
    if (column - start_column >= 4) {
      return true;
    }
  }
  return false;
}

std::string strip_code_indent(std::string_view line, std::size_t column = 0) {
  std::size_t index = 0;
  const std::size_t target_column = column + 4;
  while (index < line.size() && column < target_column) {
    if (line[index] == ' ') {
      ++column;
      ++index;
    } else if (line[index] == '\t') {
      column += 4 - column % 4;
      ++index;
    } else {
      break;
    }
  }
  return std::string(column > target_column ? column - target_column : 0, ' ') +
    std::string(line.substr(index));
}

bool parse_fence_start(std::string_view line, char& fence_char, std::string_view& language) {
  const std::string_view trimmed = trim_left(line);
  if (trimmed.size() < 3) {
    return false;
  }

  const char marker = trimmed.front();
  if (marker != '`' && marker != '~') {
    return false;
  }

  std::size_t count = 0;
  while (count < trimmed.size() && trimmed[count] == marker) {
    ++count;
  }

  if (count < 3) {
    return false;
  }

  fence_char = marker;
  language = trim_left(trimmed.substr(count));
  return true;
}

bool parse_fence_end(std::string_view line, char fence_char) {
  const std::string_view trimmed = trim_left(line);
  if (trimmed.size() < 3 || trimmed.front() != fence_char) {
    return false;
  }

  std::size_t count = 0;
  while (count < trimmed.size() && trimmed[count] == fence_char) {
    ++count;
  }

  return count >= 3;
}

bool is_paragraph_group_start(std::string_view line) {
  return trim(line) == "::p";
}

bool is_paragraph_group_end(std::string_view line) {
  return trim(line) == "::";
}

bool continues_nested_list(std::string_view line) {
  const auto indentation = line.size() - trim_left(line).size();
  std::string_view content;
  return indentation >= 2 &&
    (parse_unordered_list_item(line, content) || parse_ordered_list_item(line, content));
}

bool parse_task_list_marker(std::string_view item, bool& checked, std::string_view& content) {
  const std::string_view trimmed = trim_left(item);
  if (trimmed.size() < 4 || trimmed.front() != '[' || trimmed[2] != ']' || trimmed[3] != ' ') {
    return false;
  }

  const char marker = static_cast<char>(std::tolower(static_cast<unsigned char>(trimmed[1])));
  if (marker != 'x' && marker != ' ') {
    return false;
  }

  checked = marker == 'x';
  content = trim_left(trimmed.substr(4));
  return true;
}

void render_list_into(
  std::string& out,
  const std::vector<std::string>& items,
  bool ordered,
  const render_request& request,
  document_tables& tables,
  const std::vector<std::string_view>* item_anchors = nullptr,
  const std::vector<std::vector<std::string_view>>* child_line_anchors = nullptr
) {
  if (items.empty()) {
    return;
  }

  out.append(ordered ? "<ol>" : "<ul>");
  for (std::size_t item_index = 0; item_index < items.size(); ++item_index) {
    const auto& item = items[item_index];
    bool checked = false;
    std::string_view task_content;
    const bool is_task = !ordered && parse_task_list_marker(item, checked, task_content);
    const std::string_view item_content = is_task ? task_content : std::string_view(item);
    out.append("<li");
    if (item_anchors && item_index < item_anchors->size() && !(*item_anchors)[item_index].empty()) {
      out.append(" id=\"");
      out.append((*item_anchors)[item_index]);
      out.push_back('"');
    }
    append_inline_flow_class_attr(
      out,
      item_content,
      "markdown-renderer__list-item",
      "markdown-renderer__list-item--inline-code"
    );
    out.push_back('>');
    if (is_task) {
      out.append("<input type=\"checkbox\" disabled");
      if (checked) {
        out.append(" checked");
      }
      out.append(" /> ");
    }

    if (item_content.find('\n') != std::string_view::npos) {
      const auto* child_anchors =
        child_line_anchors && item_index < child_line_anchors->size()
          ? &(*child_line_anchors)[item_index] : nullptr;
      out.append(render_document_v2(
        item_content, request, tables,
        false, nullptr, child_anchors
      ));
    } else {
      render_inline_into(item_content, request, tables, out);
    }
    out.append("</li>");
  }
  out.append(ordered ? "</ol>" : "</ul>");
}

std::vector<std::string_view> split_lines(std::string_view source) {
  std::vector<std::string_view> lines;
  lines.reserve(source.size() / 40 + 32);

  std::size_t line_start = 0;
  while (line_start <= source.size()) {
    const std::size_t line_end = source.find('\n', line_start);
    const std::string_view line = line_end == std::string_view::npos
      ? source.substr(line_start)
      : source.substr(line_start, line_end - line_start);
    lines.push_back(line);

    if (line_end == std::string_view::npos) {
      break;
    }

    line_start = line_end + 1;
  }

  return lines;
}

struct blockquote_line final {
  std::string source;
  std::size_t column{0};
};

blockquote_line strip_blockquote_prefix(std::string_view line, std::size_t column) {
  const std::string_view trimmed = trim_left(line);
  if (trimmed.empty() || trimmed.front() != '>') {
    return {};
  }

  const std::size_t marker = line.size() - trimmed.size();
  for (std::size_t cursor = 0; cursor <= marker; ++cursor) {
    column += line[cursor] == '\t' ? 4 - column % 4 : 1;
  }
  std::size_t index = marker + 1;
  if (index < line.size() && line[index] == '\t') {
    const std::size_t remainder = 4 - column % 4 - 1;
    return {std::string(remainder, ' ') + std::string(line.substr(index + 1)), column + 1};
  }
  if (index < line.size() && line[index] == ' ') {
    ++index;
    ++column;
  }

  return {std::string(line.substr(index)), column};
}

struct table_cell_source_range final {
  std::size_t start{0};
  std::size_t end{0};
};

void fill_table_cell_source_ranges(
  std::string_view row,
  std::vector<table_cell_source_range>& ranges,
  std::vector<std::size_t>* delimiters = nullptr
) {
  ranges.clear();
  const std::size_t begin = row.starts_with('|') ? 1 : 0;
  std::size_t cell_start = begin;
  bool escaped = false;
  std::size_t backtick_run = 0;
  bool trailing_delimiter = false;

  const auto append_range = [&](std::size_t start, std::size_t end) {
    while (start < end && is_space(row[start])) {
      ++start;
    }
    while (end > start && is_space(row[end - 1])) {
      --end;
    }
    ranges.push_back({start, end});
  };

  // Fast path: rows without backslash, backtick, or dollar can jump directly via memchr('|').
  if (
    row.find('\\') == std::string_view::npos &&
    row.find('`') == std::string_view::npos &&
    row.find('$') == std::string_view::npos
  ) {
    const std::size_t len = row.size();
    std::size_t pos = begin;
    while (pos < len) {
      const std::size_t pipe = row.find('|', pos);
      if (pipe == std::string_view::npos) {
        append_range(cell_start, len);
        return;
      }
      if (delimiters != nullptr) {
        delimiters->push_back(pipe);
      }
      append_range(cell_start, pipe);
      cell_start = pipe + 1;
      pos = cell_start;
      trailing_delimiter = cell_start == len;
    }
    if (!trailing_delimiter) {
      append_range(cell_start, len);
    }
    return;
  }

  backtick_scan_state bt_state;
  std::size_t dollar1_fail_until = 0;
  std::size_t dollar2_fail_until = 0;

  for (std::size_t index = begin; index < row.size(); ++index) {
    const char ch = row[index];
    if (escaped) {
      escaped = false;
      trailing_delimiter = false;
      continue;
    }
    if (ch == '\\') {
      if (backtick_run == 0 && index + 1 < row.size() && (row[index + 1] == '(' || row[index + 1] == '[')) {
        const std::string_view needle = row[index + 1] == '(' ? std::string_view{"\\)"} : std::string_view{"\\]"};
        const std::size_t close = row.find(needle, index + 2);
        if (close != std::string_view::npos) {
          index = close + 1;
          trailing_delimiter = false;
          continue;
        }
      }
      escaped = true;
      trailing_delimiter = false;
      continue;
    }
    if (ch == '$' && backtick_run == 0) {
      std::size_t dlen = 0;
      std::size_t close = 0;
      if (find_inline_dollar_math_close(row, index, dlen, close, dollar1_fail_until, dollar2_fail_until)) {
        index = close + dlen - 1;
        trailing_delimiter = false;
        continue;
      }
      if (index + 1 < row.size() && row[index + 1] == '$') {
        ++index;
      }
      trailing_delimiter = false;
      continue;
    }
    if (ch == '`') {
      std::size_t run = 1;
      while (index + run < row.size() && row[index + run] == '`') {
        ++run;
      }
      if (backtick_run == 0) {
        std::size_t close_pos = 0;
        std::size_t found_run = 0;
        if (bt_state.find_end(row, index, close_pos, found_run)) {
          backtick_run = run;
        }
      } else if (backtick_run == run) {
        backtick_run = 0;
      }
      index += run - 1;
      trailing_delimiter = false;
      continue;
    }
    if (ch == '|' && backtick_run == 0) {
      if (delimiters != nullptr) {
        delimiters->push_back(index);
      }
      append_range(cell_start, index);
      cell_start = index + 1;
      trailing_delimiter = cell_start == row.size();
      continue;
    }
    trailing_delimiter = false;
  }

  if (!trailing_delimiter) {
    append_range(cell_start, row.size());
  }
}

std::vector<table_cell_source_range> table_cell_source_ranges(
  std::string_view row,
  std::vector<std::size_t>* delimiters = nullptr
) {
  std::vector<table_cell_source_range> ranges;
  fill_table_cell_source_ranges(row, ranges, delimiters);
  return ranges;
}

std::vector<std::string> split_table_cells(std::string_view row) {
  std::vector<std::string> cells;
  for (const auto& range : table_cell_source_ranges(row)) {
    std::string cell;
    const std::string_view source = row.substr(
      range.start,
      range.end - range.start
    );
    for (std::size_t i = 0; i < source.size(); ++i) {
      if (source[i] == '\\' && i + 1 < source.size() && source[i + 1] == '|') {
        cell.push_back('|');
        ++i;
      } else {
        cell.push_back(source[i]);
      }
    }
    cells.emplace_back(std::move(cell));
  }
  return cells;
}

bool parse_table_separator_cell(std::string_view cell, table_alignment& alignment) {
  const std::string_view trimmed = trim(cell);
  if (trimmed.empty()) {
    return false;
  }

  std::size_t index = 0;
  const bool left = trimmed.starts_with(':');
  const bool right = trimmed.ends_with(':');

  if (left) {
    ++index;
  }

  std::size_t hyphen_count = 0;
  while (index < trimmed.size() && trimmed[index] == '-') {
    ++index;
    ++hyphen_count;
  }

  if (hyphen_count < 1) {
    return false;
  }

  if (right) {
    if (index != trimmed.size() - 1) {
      return false;
    }
  } else if (index != trimmed.size()) {
    return false;
  }

  if (left && right) {
    alignment = table_alignment::center;
  } else if (left) {
    alignment = table_alignment::left;
  } else if (right) {
    alignment = table_alignment::right;
  } else {
    alignment = table_alignment::none;
  }

  return true;
}

bool parse_table_separator_row_from_ranges(
  std::string_view row,
  const std::vector<table_cell_source_range>& ranges,
  std::vector<table_alignment>& alignments
) {
  if (ranges.empty()) {
    return false;
  }

  alignments.clear();
  alignments.reserve(ranges.size());
  for (const auto& range : ranges) {
    const std::string_view raw_cell = row.substr(range.start, range.end - range.start);
    table_alignment alignment = table_alignment::none;
    if (raw_cell.find('\\') == std::string_view::npos) {
      if (!parse_table_separator_cell(raw_cell, alignment)) {
        return false;
      }
    } else {
      std::string unescaped;
      unescaped.reserve(raw_cell.size());
      bool esc = false;
      for (const char ch : raw_cell) {
        if (esc) {
          unescaped.push_back(ch);
          esc = false;
        } else if (ch == '\\') {
          esc = true;
        } else {
          unescaped.push_back(ch);
        }
      }
      if (esc) unescaped.push_back('\\');
      if (!parse_table_separator_cell(unescaped, alignment)) {
        return false;
      }
    }
    alignments.push_back(alignment);
  }

  return true;
}

bool parse_table_separator_row(std::string_view row, std::vector<table_alignment>& alignments) {
  if (row.empty()) {
    return false;
  }
  for (const char ch : row) {
    if (ch != '|' && ch != ':' && ch != '-' && ch != ' ' && ch != '\t' && ch != '\\') {
      return false;
    }
  }
  const auto ranges = table_cell_source_ranges(row);
  return parse_table_separator_row_from_ranges(row, ranges, alignments);
}

std::size_t find_next_non_empty_line(const std::vector<std::string_view>& lines, std::size_t start) {
  std::size_t cursor = start;
  while (cursor < lines.size()) {
    if (!trim(lines[cursor]).empty()) {
      return cursor;
    }
    ++cursor;
  }

  return std::string_view::npos;
}

std::string_view table_alignment_attribute(table_alignment alignment) noexcept {
  switch (alignment) {
    case table_alignment::left:
      return " style=\"text-align:left\"";
    case table_alignment::center:
      return " style=\"text-align:center\"";
    case table_alignment::right:
      return " style=\"text-align:right\"";
    case table_alignment::none:
      return {};
  }

  return {};
}

void append_table_row(
  std::string& out,
  const std::vector<std::string>& cells,
  bool header,
  const std::vector<table_alignment>& alignments,
  const render_request& request,
  document_tables& tables,
  std::string_view anchor_id = {}
) {
  if (anchor_id.empty()) {
    out.append("<tr>");
  } else {
    out.append("<tr id=\"");
    out.append(anchor_id);
    out.append("\">");
  }

  const std::size_t column_count = std::max(cells.size(), alignments.size());
  for (std::size_t index = 0; index < column_count; ++index) {
    const bool has_cell = index < cells.size();
    const std::string_view cell = has_cell ? cells[index] : std::string_view{};
    const table_alignment alignment = index < alignments.size() ? alignments[index] : table_alignment::none;
    out.append(header ? "<th" : "<td");
    out.append(table_alignment_attribute(alignment));
    out.push_back('>');
    if (has_cell) {
      render_inline_into(cell, request, tables, out);
    }
    out.append(header ? "</th>" : "</td>");
  }

  out.append("</tr>");
}

void append_table_row_views(
  std::string& out,
  std::string_view row,
  bool header,
  const std::vector<table_alignment>& alignments,
  const render_request& request,
  document_tables& tables,
  std::vector<table_cell_source_range>& scratch_ranges,
  std::string_view anchor_id = {}
) {
  if (row.find("\\|") != std::string_view::npos) {
    append_table_row(out, split_table_cells(row), header, alignments, request, tables, anchor_id);
    return;
  }

  fill_table_cell_source_ranges(row, scratch_ranges);
  if (anchor_id.empty()) {
    out.append("<tr>");
  } else {
    out.append("<tr id=\"");
    out.append(anchor_id);
    out.append("\">");
  }

  const std::size_t column_count = std::max(scratch_ranges.size(), alignments.size());
  for (std::size_t index = 0; index < column_count; ++index) {
    const bool has_cell = index < scratch_ranges.size();
    const std::string_view cell = has_cell
      ? trim(row.substr(scratch_ranges[index].start, scratch_ranges[index].end - scratch_ranges[index].start))
      : std::string_view{};
    const table_alignment alignment = index < alignments.size() ? alignments[index] : table_alignment::none;
    out.append(header ? "<th" : "<td");
    out.append(table_alignment_attribute(alignment));
    out.push_back('>');
    if (has_cell) {
      render_inline_into(cell, request, tables, out);
    }
    out.append(header ? "</th>" : "</td>");
  }

  out.append("</tr>");
}

std::size_t find_next_table_body_row(
  const std::vector<std::string_view>& lines,
  std::size_t cursor,
  std::vector<table_alignment>& scratch_align
) {
  if (cursor >= lines.size()) {
    return std::string_view::npos;
  }
  if (trim(lines[cursor]).empty()) {
    cursor = find_next_non_empty_line(lines, cursor + 1);
    if (cursor == std::string_view::npos) {
      return cursor;
    }
  }
  const auto row = trim(lines[cursor]);
  if (row.find('|') == std::string_view::npos) {
    return std::string_view::npos;
  }
  return parse_table_separator_row(row, scratch_align) ? std::string_view::npos : cursor;
}

[[gnu::noinline]] bool render_table_block_into(
  std::string& html,
  const std::vector<std::string_view>& lines,
  std::size_t& index,
  const render_request& request,
  document_tables& tables,
  const std::vector<std::string_view>* line_end_anchors = nullptr,
  std::string_view following_anchor = {}
) {
  if (index + 1 >= lines.size()) {
    return false;
  }

  const std::size_t separator_index = find_next_non_empty_line(lines, index + 1);
  if (separator_index == std::string_view::npos) {
    return false;
  }

  const std::string_view header_row = trim(lines[index]);
  const std::string_view separator_row = trim(lines[separator_index]);
  static thread_local std::vector<table_alignment> alignments;
  static thread_local std::vector<table_alignment> scratch_align;
  static thread_local std::vector<table_cell_source_range> scratch_ranges;
  if (!parse_table_separator_row(separator_row, alignments)) {
    return false;
  }

  fill_table_cell_source_ranges(header_row, scratch_ranges);
  if (scratch_ranges.empty()) {
    return false;
  }

  const std::size_t table_open_pos = html.size();
  const std::string_view header_anchor =
    line_end_anchors && index < line_end_anchors->size() ? (*line_end_anchors)[index] : std::string_view{};
  html.append("<table><thead>");
  append_table_row_views(html, header_row, true, alignments, request, tables, scratch_ranges, header_anchor);
  html.append("</thead><tbody>");

  std::size_t cursor = separator_index + 1;
  while (cursor < lines.size()) {
    const auto row_index = find_next_table_body_row(lines, cursor, scratch_align);
    if (row_index == std::string_view::npos) {
      break;
    }
    cursor = row_index;
    const std::string_view row = trim(lines[cursor]);

    const std::string_view row_anchor =
      line_end_anchors && cursor < line_end_anchors->size() ? (*line_end_anchors)[cursor] : std::string_view{};
    append_table_row_views(html, row, false, alignments, request, tables, scratch_ranges, row_anchor);
    ++cursor;
  }

  html.append("</tbody></table>");
  index = cursor > 0 ? cursor - 1 : index;
  if (!following_anchor.empty()) {
    // Inject id onto the opening <table> tag at table_open_pos
    html.insert(table_open_pos + 6, " id=\"" + std::string(following_anchor) + "\"");
  }
  return true;
}

std::pair<std::string_view, std::size_t> strip_blockquote_prefix_view(
  std::string_view line,
  std::size_t column,
  std::deque<std::string>& tab_arena
) {
  const std::string_view trimmed = trim_left(line);
  if (trimmed.empty() || trimmed.front() != '>') {
    return {{}, 0};
  }

  const std::size_t marker = line.size() - trimmed.size();
  for (std::size_t cursor = 0; cursor <= marker; ++cursor) {
    column += line[cursor] == '\t' ? 4 - column % 4 : 1;
  }
  std::size_t index = marker + 1;
  if (index < line.size() && line[index] == '\t') {
    const std::size_t remainder = 4 - column % 4 - 1;
    std::string& expanded = tab_arena.emplace_back();
    expanded.reserve(remainder + (line.size() - (index + 1)));
    expanded.append(remainder, ' ');
    expanded.append(line.data() + index + 1, line.size() - (index + 1));
    return {std::string_view(expanded), column + 1};
  }
  if (index < line.size() && line[index] == ' ') {
    ++index;
    ++column;
  }
  return {line.substr(index), column};
}

std::string render_blockquote(
  const std::vector<std::string_view>& lines,
  std::size_t& index,
  const render_request& request,
  document_tables& tables,
  const std::vector<std::size_t>& line_columns
) {
  std::vector<std::string_view> cur_lines;
  std::vector<std::size_t> cur_columns;
  std::deque<std::string> tab_arena;

  while (index < lines.size()) {
    const std::string_view raw_line = lines[index];
    const std::string_view trimmed = trim_left(raw_line);
    if (trimmed.empty() || trimmed.front() != '>') {
      break;
    }
    const auto [stripped, col] = strip_blockquote_prefix_view(raw_line, line_columns[index], tab_arena);
    cur_lines.push_back(stripped);
    cur_columns.push_back(col);
    ++index;
  }

  if (cur_lines.empty() || (cur_lines.size() == 1 && cur_lines[0].empty())) {
    return {};
  }

  // Iteratively peel uniform nested '>' layers in O(N) time and O(1) WASM stack.
  std::size_t depth = 1;
  while (true) {
    bool all_quoted = true;
    for (std::size_t k = 0; k < cur_lines.size(); ++k) {
      const std::string_view trimmed = trim_left(cur_lines[k]);
      if (trimmed.empty() || trimmed.front() != '>') {
        all_quoted = false;
        break;
      }
    }
    if (!all_quoted) {
      break;
    }
    for (std::size_t k = 0; k < cur_lines.size(); ++k) {
      const auto [stripped, col] = strip_blockquote_prefix_view(cur_lines[k], cur_columns[k], tab_arena);
      cur_lines[k] = stripped;
      cur_columns[k] = col;
    }
    if (cur_lines.size() == 1 && cur_lines[0].empty()) {
      // Mirrors recursive behavior where the innermost empty '>' returns {}
      // while the `depth` outer blockquotes still emit empty <blockquote></blockquote>.
      std::string out;
      out.reserve(depth * 25);
      for (std::size_t d = 0; d < depth; ++d) out.append("<blockquote>");
      for (std::size_t d = 0; d < depth; ++d) out.append("</blockquote>");
      return out;
    }
    ++depth;
  }

  std::size_t inner_size = cur_lines.size() > 1 ? cur_lines.size() - 1 : 0;
  for (std::size_t k = 0; k < cur_lines.size(); ++k) {
    inner_size += cur_lines[k].size();
  }
  std::string inner;
  inner.reserve(inner_size);
  for (std::size_t k = 0; k < cur_lines.size(); ++k) {
    if (k > 0) inner.push_back('\n');
    inner.append(cur_lines[k].data(), cur_lines[k].size());
  }

  const std::string body = render_document_v2(inner, request, tables, false, &cur_columns);
  std::string out;
  out.reserve(depth * 25 + body.size());
  for (std::size_t d = 0; d < depth; ++d) out.append("<blockquote>");
  out.append(body);
  for (std::size_t d = 0; d < depth; ++d) out.append("</blockquote>");
  return out;
}

std::string render_paragraph_group_known(
  const std::vector<std::string_view>& lines,
  std::size_t open_index,
  std::size_t close_index,
  const render_request& request,
  document_tables& tables,
  const std::unordered_map<std::size_t, std::size_t>& pg_match
) {
  std::size_t depth = 1;
  while (open_index + 1 < close_index) {
    const auto it = pg_match.find(open_index + 1);
    if (it != pg_match.end() && it->second == close_index - 1) {
      ++open_index;
      --close_index;
      ++depth;
    } else {
      break;
    }
  }

  std::size_t inner_size = 0;
  for (std::size_t k = open_index + 1; k < close_index; ++k) {
    inner_size += lines[k].size() + 1;
  }
  std::string inner;
  inner.reserve(inner_size);
  for (std::size_t k = open_index + 1; k < close_index; ++k) {
    if (k > open_index + 1) {
      inner.push_back('\n');
    }
    inner.append(lines[k].data(), lines[k].size());
  }

  const std::string body = render_document_v2(inner, request, tables, false);
  constexpr std::string_view kOpen = "<section class=\"markdown-renderer__paragraph\" data-fsus-paragraph>";
  constexpr std::string_view kClose = "</section>";
  std::string out;
  out.reserve(depth * (kOpen.size() + kClose.size()) + body.size());
  for (std::size_t d = 0; d < depth; ++d) out.append(kOpen);
  out.append(body);
  for (std::size_t d = 0; d < depth; ++d) out.append(kClose);
  return out;
}

bool is_valid_block_anchor_id(std::string_view id) {
  if (id.empty() || id.size() > 64) {
    return false;
  }
  if (id[0] < 'a' || id[0] > 'z') {
    return false;
  }
  for (std::size_t index = 1; index < id.size(); ++index) {
    const char ch = id[index];
    const bool valid =
      (ch >= 'a' && ch <= 'z') ||
      (ch >= '0' && ch <= '9') ||
      ch == '-';
    if (!valid) {
      return false;
    }
  }
  return true;
}

bool match_fence_open_prefix(std::string_view line, char& delimiter_out, std::size_t& count_out) {
  std::size_t indent = 0;
  while (indent < line.size() && indent < 3 && (line[indent] == ' ' || line[indent] == '\t')) {
    ++indent;
  }
  if (indent < line.size() && (line[indent] == ' ' || line[indent] == '\t')) {
    return false;
  }
  if (indent >= line.size() || (line[indent] != '`' && line[indent] != '~')) {
    return false;
  }
  const char marker = line[indent];
  std::size_t run = 0;
  while (indent + run < line.size() && line[indent + run] == marker) {
    ++run;
  }
  if (run < 3) {
    return false;
  }
  delimiter_out = marker;
  count_out = run;
  return true;
}

bool match_fence_close_line(std::string_view line, char delimiter, std::size_t min_count) {
  char found_delimiter = '\0';
  std::size_t count = 0;
  if (!match_fence_open_prefix(line, found_delimiter, count) || found_delimiter != delimiter || count < min_count) {
    return false;
  }
  std::size_t cursor = 0;
  while (cursor < line.size() && (line[cursor] == ' ' || line[cursor] == '\t')) {
    ++cursor;
  }
  cursor += count;
  while (cursor < line.size() && (line[cursor] == ' ' || line[cursor] == '\t' || line[cursor] == '\r')) {
    ++cursor;
  }
  return cursor == line.size();
}

bool is_atomic_anchor_owner_line(std::string_view line) {
  std::size_t indent = 0;
  while (indent < line.size() && indent < 3 && (line[indent] == ' ' || line[indent] == '\t')) {
    ++indent;
  }
  if (indent < line.size() && (line[indent] == ' ' || line[indent] == '\t')) {
    return false;
  }
  const std::string_view after_indent = line.substr(indent);
  char fence_delim = '\0';
  std::size_t fence_count = 0;
  if (match_fence_open_prefix(line, fence_delim, fence_count)) {
    return true;
  }
  if (after_indent.starts_with("$$") || after_indent.starts_with(":::")) {
    return true;
  }
  if (after_indent.starts_with("::") && after_indent.size() > 3 && after_indent[2] >= 'a' && after_indent[2] <= 'z') {
    std::size_t cursor = 2;
    while (cursor < after_indent.size() && ((after_indent[cursor] >= 'a' && after_indent[cursor] <= 'z') || (after_indent[cursor] >= '0' && after_indent[cursor] <= '9') || after_indent[cursor] == '-')) {
      ++cursor;
    }
    if (cursor < after_indent.size() && after_indent[cursor] == '[') {
      return true;
    }
  }
  return false;
}

std::vector<std::uint8_t> mark_atomic_anchor_regions(const std::vector<std::string_view>& lines) {
  std::vector<std::uint8_t> inside(lines.size(), 0);
  char fence_delim = '\0';
  std::size_t fence_len = 0;
  bool in_latex = false;
  bool in_container = false;

  for (std::size_t index = 0; index < lines.size(); ++index) {
    const std::string_view line = lines[index];
    const std::string_view trimmed = trim(line);

    if (fence_len > 0) {
      inside[index] = 1;
      if (match_fence_close_line(line, fence_delim, fence_len)) {
        fence_delim = '\0';
        fence_len = 0;
      }
      continue;
    }

    if (in_latex) {
      inside[index] = 1;
      std::size_t indent = 0;
      while (indent < line.size() && indent < 3 && (line[indent] == ' ' || line[indent] == '\t')) {
        ++indent;
      }
      if (trim(line.substr(indent)) == "$$") {
        in_latex = false;
      }
      continue;
    }

    if (in_container) {
      inside[index] = 1;
      std::size_t indent = 0;
      while (indent < line.size() && indent < 3 && (line[indent] == ' ' || line[indent] == '\t')) {
        ++indent;
      }
      if (trim(line.substr(indent)) == ":::") {
        in_container = false;
      }
      continue;
    }

    if (match_fence_open_prefix(line, fence_delim, fence_len)) {
      inside[index] = 1;
      continue;
    }

    std::size_t indent = 0;
    while (indent < line.size() && indent < 3 && (line[indent] == ' ' || line[indent] == '\t')) {
      ++indent;
    }
    const std::string_view after_indent = line.substr(indent);
    if (after_indent.starts_with("$$") && indent == line.size() - after_indent.size()) {
      inside[index] = 1;
      const std::string_view rest = trim_right(after_indent.substr(2));
      if (!rest.ends_with("$$")) {
        in_latex = true;
      }
      continue;
    }
    if (after_indent.size() > 3 && after_indent.starts_with(":::") && after_indent[3] != ' ' && after_indent[3] != '\t' && after_indent[3] != '\r') {
      inside[index] = 1;
      in_container = true;
      continue;
    }
    (void)trimmed;
  }
  return inside;
}

bool parse_block_anchor_candidate(
  std::string_view line,
  std::string_view& id_out,
  std::size_t& strip_len_out,
  bool& exclusive_out
) {
  const std::size_t end = line.size();
  std::size_t token_start = end;
  while (token_start > 0) {
    const char ch = line[token_start - 1];
    const bool is_token =
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= '0' && ch <= '9') ||
      ch == '-' ||
      ch == '_';
    if (!is_token) {
      break;
    }
    --token_start;
  }
  if (token_start == 0 || token_start == end || line[token_start - 1] != '^') {
    return false;
  }
  const std::size_t caret = token_start - 1;
  const std::string_view id_candidate = line.substr(token_start, end - token_start);
  if (caret == 0) {
    if (!is_valid_block_anchor_id(id_candidate)) {
      return false;
    }
    id_out = id_candidate;
    strip_len_out = 0;
    exclusive_out = true;
    return true;
  }
  if (line[caret - 1] != ' ' ||
      (caret >= 2 && (line[caret - 2] == ' ' || line[caret - 2] == '\t'))) {
    return false;
  }
  const std::size_t strip_len = caret - 1;
  if (trim(line.substr(0, strip_len)).empty()) {
    return false;
  }
  if (!is_valid_block_anchor_id(id_candidate)) {
    return false;
  }
  id_out = id_candidate;
  strip_len_out = strip_len;
  exclusive_out = false;
  return true;
}

bool inject_block_anchor_id(std::string& block_html, std::string_view anchor_id) {
  if (anchor_id.empty() || block_html.empty() || block_html[0] != '<') {
    return false;
  }
  const std::size_t gt = block_html.find('>');
  if (gt == std::string::npos) {
    return false;
  }
  const std::string_view opening = std::string_view(block_html).substr(0, gt);
  if (opening.find(" id=\"") != std::string_view::npos) {
    return false;
  }
  const std::size_t pos = block_html.find_first_of(" >/", 1);
  if (pos == std::string::npos || pos > gt) {
    return false;
  }
  block_html.insert(pos, " id=\"" + std::string(anchor_id) + "\"");
  return true;
}

std::string render_document_v2(
  std::string_view source,
  const render_request& request,
  document_tables& tables,
  bool is_top_level,
  const std::vector<std::size_t>* column_origins,
  const std::vector<std::string_view>* inherited_line_anchors,
  std::vector<rendered_chunk_span>* out_chunks
) {
  if (source.empty()) {
    return {};
  }
  if (tables.block_depth >= kMaxMarkdownBlockDepth) {
    std::string fallback;
    fallback.reserve(source.size() + 16);
    fallback.append("<p>");
    append_escaped_html(fallback, source);
    fallback.append("</p>");
    return fallback;
  }
  const recursion_depth_guard block_guard(tables.block_depth);

  std::vector<std::string_view> raw_lines = split_lines(source);
  std::vector<std::string_view> lines;
  std::vector<std::size_t> line_columns;
  std::vector<std::string_view> line_end_anchors;
  lines.reserve(raw_lines.size());
  line_columns.reserve(raw_lines.size());

  // First pass: collect footnote/reference definitions and filter them out.
  for (std::size_t raw_index = 0; raw_index < raw_lines.size(); ++raw_index) {
    const auto& line = raw_lines[raw_index];
    const std::string_view trimmed = trim_left(line);
    if (trimmed.starts_with("[^")) {
      const std::size_t label_end = trimmed.find("]:");
      if (label_end != std::string_view::npos) {
        tables.set_footnote_def(
          trimmed.substr(2, label_end - 2),
          trim_left(trimmed.substr(label_end + 2))
        );
        continue;
      }
    }

    if (trimmed.starts_with("[") && !trimmed.starts_with("[^")) {
      const std::size_t label_end = trimmed.find("]:");
      if (label_end != std::string_view::npos) {
        const std::string_view raw_lbl = trimmed.substr(1, label_end - 1);
        std::string_view destination = trim_left(trimmed.substr(label_end + 2));
        if (!raw_lbl.empty() && !destination.empty()) {
          const std::size_t title_quote = destination.find('"');
          if (title_quote != std::string_view::npos) {
            destination = trim_right(destination.substr(0, title_quote));
          }
          const std::size_t title_apostrophe = destination.find('\'');
          if (title_apostrophe != std::string_view::npos) {
            destination = trim_right(destination.substr(0, title_apostrophe));
          }
          if (!destination.empty()) {
            if (raw_lbl.size() <= 128) {
              char stack_buf[128];
              const std::size_t n = normalize_reference_label_into(raw_lbl, stack_buf);
              if (n > 0) {
                tables.set_reference_def(std::string_view(stack_buf, n), destination);
                continue;
              }
            } else {
              std::string label = normalize_reference_label(raw_lbl);
              if (!label.empty()) {
                tables.set_reference_def(label, destination);
                continue;
              }
            }
          }
        }
      }
    }
    lines.push_back(line);
    line_end_anchors.push_back(
      inherited_line_anchors && raw_index < inherited_line_anchors->size()
        ? (*inherited_line_anchors)[raw_index] : std::string_view{}
    );
    line_columns.push_back(column_origins ? (*column_origins)[raw_index] : 0);
  }

  std::vector<std::string_view> following_anchors;
  std::vector<std::uint8_t> consumed_anchor_lines;
  if (is_top_level && !lines.empty() && source.find('^') != std::string_view::npos) {
    // Fast pre-check: skip full second parse (collect_anchor_owner_blocks) unless at least one line
    // actually has a syntactically valid trailing/exclusive ^id block anchor candidate.
    // Skip [^ footnote carets cheaply before invoking parse_block_anchor_candidate.
    bool has_block_anchor_candidate = false;
    for (const std::string_view raw_line : lines) {
      if (raw_line.empty()) continue;
      const std::size_t last_caret = raw_line.rfind('^');
      if (last_caret == std::string_view::npos) continue;
      if (last_caret > 0 && raw_line[last_caret - 1] == '[') continue;
      std::string_view cand_id;
      std::size_t cand_strip = 0;
      bool cand_excl = false;
      if (parse_block_anchor_candidate(raw_line, cand_id, cand_strip, cand_excl)) {
        has_block_anchor_candidate = true;
        break;
      }
    }
    if (has_block_anchor_candidate) {
    following_anchors.resize(lines.size());
    consumed_anchor_lines.assign(lines.size(), 0);
    const std::vector<std::uint8_t> inside_atomic = mark_atomic_anchor_regions(lines);
    const auto syntax = collect_anchor_owner_blocks(source);
    std::vector<syntax_range> final_line_owners;
    std::unordered_set<std::size_t> nested_list_starts;
    std::vector<syntax_range> code_regions;
    std::unordered_set<std::size_t> table_end_offsets;
    for (const auto& node : syntax) {
      if (node.kind == syntax_kind::paragraph || node.kind == syntax_kind::quote) {
        final_line_owners.push_back(node.range);
      } else if (node.kind == syntax_kind::list) {
        nested_list_starts.insert(node.range.start_offset);
      } else if (node.kind == syntax_kind::code) {
        code_regions.push_back(node.range);
      } else if (node.kind == syntax_kind::table) {
        table_end_offsets.insert(node.range.end_offset);
      }
    }
    auto candidate_is_final_owner_line = [&](const std::string_view line) {
      const auto start = static_cast<std::size_t>(line.data() - source.data());
      if (nested_list_starts.contains(start)) {
        // This line is copied into a child renderer with no source owner binding.
        return false;
      }
      const auto owner = std::upper_bound(
        final_line_owners.begin(), final_line_owners.end(), start,
        [](std::size_t offset, const syntax_range& paragraph) {
          return offset < paragraph.start_offset;
        }
      );
      if (owner == final_line_owners.begin() || start >= (owner - 1)->end_offset) {
        return true;
      }
      const auto end = start + line.size();
      return end == (owner - 1)->end_offset ||
        (end + 1 == (owner - 1)->end_offset && source[end] == '\n');
    };
    auto candidate_is_inside_code = [&](const std::string_view line) {
      const auto start = static_cast<std::size_t>(line.data() - source.data());
      const auto owner = std::upper_bound(
        code_regions.begin(), code_regions.end(), start,
        [](std::size_t offset, const syntax_range& region) {
          return offset < region.start_offset;
        }
      );
      return owner != code_regions.begin() && start < (owner - 1)->end_offset;
    };
    std::unordered_map<std::string_view, std::size_t> counts;
    std::vector<std::size_t> strip_lengths(lines.size());
    for (std::size_t line_idx = 0; line_idx < lines.size(); ++line_idx) {
      if (inside_atomic[line_idx]) {
        continue;
      }
      const std::string_view raw_line = lines[line_idx];
      if (!raw_line.empty() && raw_line[0] == '^' && raw_line != "^") {
        std::string_view parsed_id;
        std::size_t strip_len = 0;
        bool is_exclusive = false;
        if (!parse_block_anchor_candidate(raw_line, parsed_id, strip_len, is_exclusive) || !is_exclusive) {
          continue;
        }
        if (line_idx == 0) {
          continue;
        }
        const std::string_view previous_line = lines[line_idx - 1];
        const auto marker_start = static_cast<std::size_t>(raw_line.data() - source.data());
        if (previous_line.data() + previous_line.size() + 1 != raw_line.data() ||
            trim(previous_line).empty() ||
            !(table_end_offsets.contains(marker_start) || is_atomic_anchor_owner_line(previous_line))) {
          continue;
        }
        ++counts[parsed_id];
        following_anchors[line_idx - 1] = parsed_id;
        continue;
      }
      std::string_view parsed_id;
      std::size_t strip_len = 0;
      bool is_exclusive = false;
      if (!parse_block_anchor_candidate(raw_line, parsed_id, strip_len, is_exclusive) ||
          is_exclusive || candidate_is_inside_code(raw_line) ||
          !candidate_is_final_owner_line(raw_line)) {
        continue;
      }
      ++counts[parsed_id];
      line_end_anchors[line_idx] = parsed_id;
      strip_lengths[line_idx] = strip_len;
    }
    // Keep rejected marker text in the original lines. Only unique eligible
    // owner claims may alter a line or emit an ID.
    for (std::size_t index = 0; index < lines.size(); ++index) {
      auto& inline_id = line_end_anchors[index];
      if (!inline_id.empty()) {
        if (counts.at(inline_id) == 1) {
          lines[index] = lines[index].substr(0, strip_lengths[index]);
        } else {
          inline_id = {};
        }
      }
      auto& following_id = following_anchors[index];
      if (!following_id.empty() && counts.at(following_id) > 1) {
        following_id = {};
      }
    }
    }
  }

  std::string html;
  html.reserve(source.size() + (source.size() >> 2) + 256);

  // Top-level chunk codes match markdown_exports.cpp ChunkKindCode enum exactly:
  // 0=Heading, 1=Code, 2=Paragraph, 3=List, 4=Table, 5=Blockquote, 6=Footnotes, 7=Rule, 8=Mermaid, 9=Latex, 10=Generated
  auto record_chunk = [&](std::uint32_t kind, std::size_t start_pos) {
    if (out_chunks != nullptr && html.size() > start_pos) {
      out_chunks->push_back({
        kind,
        static_cast<std::uint32_t>(start_pos),
        static_cast<std::uint32_t>(html.size())
      });
    }
  };

  std::string paragraph;
  std::string_view paragraph_anchor;
  std::vector<std::string> list_items;
  std::vector<std::string_view> list_item_anchors;
  std::vector<std::vector<std::string_view>> child_line_anchors;
  bool list_ordered = false;
  bool in_code_block = false;
  bool in_latex_block = false;
  char fence_char = '`';
  std::string_view fence_lang;
  std::string code_buffer;
  const char* code_slice_ptr = nullptr;
  std::size_t code_slice_len = 0;
  bool code_slice_contiguous = false;
  std::string latex_buffer;

  auto attach_following_anchor = [&](std::size_t owner_line, std::string& block_html) {
    if (owner_line >= following_anchors.size() || following_anchors[owner_line].empty()) {
      return;
    }
    if (inject_block_anchor_id(block_html, following_anchors[owner_line]) && owner_line + 1 < consumed_anchor_lines.size()) {
      consumed_anchor_lines[owner_line + 1] = 1;
    }
  };

  std::string_view single_para_line;

  auto flush_paragraph = [&]() {
    const std::string_view trimmed = paragraph.empty() ? single_para_line : trim(paragraph);
    if (!trimmed.empty()) {
      const std::size_t chunk_start = html.size();
      html.append("<p");
      if (!paragraph_anchor.empty()) {
        html.append(" id=\"");
        html.append(paragraph_anchor);
        html.push_back('"');
      }
      if (trimmed.find('`') != std::string_view::npos && contains_code_span(trimmed)) {
        html.append(" class=\"markdown-renderer__text markdown-renderer__text--inline-code\"");
      } else {
        html.append(" class=\"markdown-renderer__text\"");
      }
      html.push_back('>');
      render_inline_into(trimmed, request, tables, html);
      html.append("</p>");
      record_chunk(2u, chunk_start);
    }
    paragraph.clear();
    single_para_line = {};
    paragraph_anchor = {};
  };

  auto flush_list = [&]() {
    if (list_items.empty()) {
      return;
    }
    const std::size_t chunk_start = html.size();
    render_list_into(html, list_items, list_ordered, request, tables, &list_item_anchors, &child_line_anchors);
    record_chunk(3u, chunk_start);
    list_items.clear();
    list_item_anchors.clear();
    child_line_anchors.clear();
  };

  bool pg_match_indexed = false;
  std::unordered_map<std::size_t, std::size_t> pg_match;
  std::size_t cached_next_non_blank = 0;

  std::size_t mermaid_diagram_index = 0;

  auto flush_code = [&](std::size_t closing_line) {
    const std::string_view code_view = code_slice_contiguous
      ? std::string_view(code_slice_ptr, code_slice_len)
      : std::string_view(code_buffer);
    if (code_view.empty()) {
      code_slice_ptr = nullptr;
      code_slice_len = 0;
      code_slice_contiguous = false;
      code_buffer.clear();
      fence_lang = {};
      return;
    }

    const std::string_view language = trim(fence_lang);
    const bool is_mermaid = language == "mermaid";
    const bool has_follow =
      closing_line < following_anchors.size() && !following_anchors[closing_line].empty();
    const std::size_t chunk_start = html.size();
    if (!is_mermaid || !request.allow_mermaid) {
      if (!has_follow) {
        escape_and_wrap_code_into(html, code_view, language);
      } else {
        std::string block_html = escape_and_wrap_code(code_view, language);
        attach_following_anchor(closing_line, block_html);
        html.append(block_html);
      }
      record_chunk(1u, chunk_start);
    } else {
      std::string block_html = mermaid::render_block(code_view, mermaid_diagram_index++);
      attach_following_anchor(closing_line, block_html);
      const std::uint32_t kind =
        (block_html.size() >= 4 && block_html[0] == '<' && block_html[1] == 'p' && block_html[2] == 'r' && block_html[3] == 'e')
          ? 1u : 8u;
      html.append(block_html);
      record_chunk(kind, chunk_start);
    }
    code_slice_ptr = nullptr;
    code_slice_len = 0;
    code_slice_contiguous = false;
    code_buffer.clear();
    fence_lang = {};
  };

  auto flush_latex = [&](std::size_t closing_line) {
    if (latex_buffer.empty()) {
      return;
    }

    const std::size_t chunk_start = html.size();
    std::string block_html = request.allow_latex
      ? latex::render_fragment({
          latex_buffer,
          latex::fragment_kind::block_math
        })
      : escape_and_wrap_code(latex_buffer, "latex");
    attach_following_anchor(closing_line, block_html);
    const std::uint32_t kind =
      (block_html.size() >= 4 && block_html[0] == '<' && block_html[1] == 'p' && block_html[2] == 'r' && block_html[3] == 'e')
        ? 1u : 9u;
    html.append(block_html);
    record_chunk(kind, chunk_start);
    latex_buffer.clear();
  };

  const bool doc_has_pipe = source.find('|') != std::string_view::npos;

  for (std::size_t index = 0; index < lines.size(); ++index) {
    const std::string_view line = lines[index];
    const std::string_view trimmed = trim(line);

    if (in_code_block) {
      if (parse_fence_end(line, fence_char)) {
        in_code_block = false;
        flush_code(index);
      } else {
        const char* src_end = source.data() + source.size();
        const bool line_has_following_nl =
          line.data() >= source.data() &&
          line.data() + line.size() < src_end &&
          line.data()[line.size()] == '\n';
        if (code_slice_ptr == nullptr && code_buffer.empty() && line_has_following_nl) {
          code_slice_ptr = line.data();
          code_slice_len = line.size() + 1;
          code_slice_contiguous = true;
        } else if (code_slice_contiguous && line_has_following_nl && line.data() == code_slice_ptr + code_slice_len) {
          code_slice_len += line.size() + 1;
        } else {
          if (code_slice_contiguous) {
            code_buffer.assign(code_slice_ptr, code_slice_len);
            code_slice_contiguous = false;
          }
          code_buffer.append(line.data(), line.size());
          code_buffer.push_back('\n');
        }
      }
      continue;
    }

    if (in_latex_block) {
      if (trimmed == "$$") {
        in_latex_block = false;
        flush_latex(index);
      } else {
        latex_buffer.append(line.data(), line.size());
        latex_buffer.push_back('\n');
      }
      continue;
    }

    if (!consumed_anchor_lines.empty() && consumed_anchor_lines[index]) {
      continue;
    }

    if (trimmed.empty()) {
      flush_paragraph();
      // Loose-list handling: a blank line must not terminate the list if the
      // next non-blank line is an indented list continuation (≥2 spaces).
      if (!list_items.empty()) {
        if (cached_next_non_blank <= index) {
          std::size_t lookahead = index + 1;
          while (lookahead < lines.size() && trim(lines[lookahead]).empty()) {
            ++lookahead;
          }
          cached_next_non_blank = lookahead;
        }
        if (cached_next_non_blank < lines.size()) {
          if (continues_nested_list(lines[cached_next_non_blank])) {
            list_items.back().push_back('\n');
            child_line_anchors.back().emplace_back();
            continue;
          }
        }
      }
      flush_list();
      continue;
    }

    if (is_paragraph_group_start(line)) {
      flush_paragraph();
      flush_list();
      if (!pg_match_indexed) {
        pg_match_indexed = true;
        std::vector<std::size_t> pg_stack;
        for (std::size_t k = index; k < lines.size(); ++k) {
          if (is_paragraph_group_start(lines[k])) {
            pg_stack.push_back(k);
          } else if (is_paragraph_group_end(lines[k])) {
            if (!pg_stack.empty()) {
              pg_match.emplace(pg_stack.back(), k);
              pg_stack.pop_back();
            }
          }
        }
      }
      if (const auto it = pg_match.find(index); it != pg_match.end()) {
        const std::size_t chunk_start = html.size();
        const std::string pg_html = render_paragraph_group_known(lines, index, it->second, request, tables, pg_match);
        html.append(pg_html);
        if (out_chunks != nullptr && html.size() > chunk_start) {
          const std::string_view pg_view(html.data() + chunk_start, html.size() - chunk_start);
          const std::uint32_t kind =
            pg_view.find("markdown-renderer__mermaid") != std::string_view::npos ? 8u
            : pg_view.find("markdown-renderer__latex") != std::string_view::npos ? 9u
            : 10u;
          record_chunk(kind, chunk_start);
        }
        index = it->second;
        continue;
      }
    }

    if (trimmed.front() == '>') {
      flush_paragraph();
      flush_list();
      std::size_t quote_index = index;
      std::string quote_html = render_blockquote(lines, quote_index, request, tables, line_columns);
      if (!quote_html.empty()) {
        if (quote_index > index) {
          inject_block_anchor_id(quote_html, line_end_anchors[quote_index - 1]);
        }
        const std::size_t chunk_start = html.size();
        html.append(quote_html);
        record_chunk(5u, chunk_start);
        index = quote_index;
      }
      continue;
    }

    if (is_horizontal_rule(line)) {
      flush_paragraph();
      flush_list();
      const std::size_t chunk_start = html.size();
      html.append("<hr />");
      record_chunk(7u, chunk_start);
      continue;
    }

    if (index + 1 < lines.size()) {
      const int setext_level = parse_setext_heading_level(lines[index + 1]);
      char setext_fence_char = '\0';
      std::string_view setext_fence_lang;
      if (setext_level > 0 && !trimmed.empty() && trimmed.front() != '>' && !is_indented_code_line(line, line_columns[index]) && !parse_fence_start(line, setext_fence_char, setext_fence_lang)) {
        flush_paragraph();
        flush_list();
        const std::size_t chunk_start = html.size();
        html.append(setext_level == 1 ? "<h1" : "<h2");
        if (!line_end_anchors[index].empty()) {
          html.append(" id=\"");
          html.append(line_end_anchors[index]);
          html.push_back('"');
        }
        html.push_back('>');
        render_inline_into(trimmed, request, tables, html);
        html.append(setext_level == 1 ? "</h1>" : "</h2>");
        record_chunk(0u, chunk_start);
        ++index;
        continue;
      }
    }

    if (trimmed.front() == '#' && !is_indented_code_line(line, line_columns[index])) {
      std::size_t h_level = 0;
      while (h_level < trimmed.size() && trimmed[h_level] == '#') {
        ++h_level;
      }
      if (h_level > 0 && h_level <= 6 && (h_level == trimmed.size() || trimmed[h_level] == ' ')) {
        flush_paragraph();
        flush_list();
        const std::size_t chunk_start = html.size();
        render_heading_into(html, line, request, tables, line_end_anchors[index]);
        record_chunk(0u, chunk_start);
      } else {
        if (!paragraph.empty()) {
          paragraph.push_back(' ');
        }
        if (paragraph_anchor.empty() && !line_end_anchors[index].empty()) {
          paragraph_anchor = line_end_anchors[index];
        }
        paragraph.append(trimmed.data(), trimmed.size());
      }
      continue;
    }

    if (parse_fence_start(line, fence_char, fence_lang)) {
      flush_paragraph();
      flush_list();
      in_code_block = true;
      code_slice_ptr = nullptr;
      code_slice_len = 0;
      code_slice_contiguous = false;
      code_buffer.clear();
      continue;
    }

    // List continuation must be checked before indented-code detection to avoid
    // misidentifying deeply-indented (≥4 space) list items as code blocks.
    if (!list_items.empty() && continues_nested_list(line)) {
      list_items.back().push_back('\n');
      child_line_anchors.back().push_back(line_end_anchors[index]);
      // Strip exactly 2 chars to preserve relative indentation for multi-level nesting.
      list_items.back().append(line.data() + 2, line.size() - 2);
      continue;
    }

    if (is_indented_code_line(line, line_columns[index])) {
      flush_paragraph();
      flush_list();
      std::string indented_code;
      std::size_t code_index = index;
      while (code_index < lines.size()) {
        if (trim(lines[code_index]).empty()) {
          indented_code.push_back('\n');
          ++code_index;
          continue;
        }
        if (!is_indented_code_line(lines[code_index], line_columns[code_index])) {
          break;
        }
        const std::string code_line = strip_code_indent(lines[code_index], line_columns[code_index]);
        indented_code.append(code_line.data(), code_line.size());
        indented_code.push_back('\n');
        ++code_index;
      }
      const std::size_t chunk_start = html.size();
      escape_and_wrap_code_into(html, indented_code);
      record_chunk(1u, chunk_start);
      index = code_index > 0 ? code_index - 1 : index;
      continue;
    }

    if (trimmed.starts_with(":::mermaid")) {
      flush_paragraph();
      flush_list();
      std::string mermaid_buffer;
      std::size_t mermaid_index = index + 1;
      while (mermaid_index < lines.size()) {
        const std::string_view mermaid_line = trim(lines[mermaid_index]);
        if (mermaid_line == ":::" ) {
          break;
        }
        mermaid_buffer.append(lines[mermaid_index].data(), lines[mermaid_index].size());
        mermaid_buffer.push_back('\n');
        ++mermaid_index;
      }

      const std::size_t chunk_start = html.size();
      std::string mermaid_html = request.allow_mermaid
        ? mermaid::render_block(mermaid_buffer, mermaid_diagram_index++)
        : escape_and_wrap_code(mermaid_buffer, "mermaid");
      attach_following_anchor(mermaid_index, mermaid_html);
      const std::uint32_t kind =
        (mermaid_html.size() >= 4 && mermaid_html[0] == '<' && mermaid_html[1] == 'p' && mermaid_html[2] == 'r' && mermaid_html[3] == 'e')
          ? 1u : 8u;
      html.append(mermaid_html);
      record_chunk(kind, chunk_start);

      index = mermaid_index;
      continue;
    }

    if (trimmed.starts_with("$$")) {
      flush_paragraph();
      flush_list();
      if (trimmed.size() > 4 && trimmed.ends_with("$$")) {
        const std::size_t chunk_start = html.size();
        std::string latex_html = request.allow_latex
          ? latex::render_fragment({
              trimmed.substr(2, trimmed.size() - 4),
              latex::fragment_kind::block_math
            })
          : escape_and_wrap_code(trimmed.substr(2, trimmed.size() - 4), "latex");
        attach_following_anchor(index, latex_html);
        const std::uint32_t kind =
          (latex_html.size() >= 4 && latex_html[0] == '<' && latex_html[1] == 'p' && latex_html[2] == 'r' && latex_html[3] == 'e')
            ? 1u : 9u;
        html.append(latex_html);
        record_chunk(kind, chunk_start);
      } else {
        in_latex_block = true;
        latex_buffer.clear();
        if (trimmed.size() > 2) {
          latex_buffer.append(trimmed.substr(2));
          latex_buffer.push_back('\n');
        }
      }
      continue;
    }

    if (doc_has_pipe && index + 1 < lines.size() && trimmed.find('|') != std::string_view::npos) {
      flush_paragraph();
      flush_list();
      std::size_t table_index = index;
      const std::size_t chunk_start = html.size();
      if (render_table_block_into(html, lines, table_index, request, tables, &line_end_anchors)) {
        if (table_index < following_anchors.size() && !following_anchors[table_index].empty()) {
          // Inject anchor id on opening <table> tag
          const std::string_view fid = following_anchors[table_index];
          html.insert(chunk_start + 6, " id=\"" + std::string(fid) + "\"");
          if (table_index + 1 < consumed_anchor_lines.size()) {
            consumed_anchor_lines[table_index + 1] = 1;
          }
        }
        record_chunk(4u, chunk_start);
        index = table_index;
        continue;
      }
    }

    std::string_view list_item;

    if (parse_unordered_list_item(line, list_item)) {
      flush_paragraph();
      if (!list_items.empty() && list_ordered) {
        flush_list();
      }
      list_ordered = false;
      list_items.emplace_back(list_item);
      list_item_anchors.push_back(line_end_anchors[index]);
      child_line_anchors.push_back({{}});
      continue;
    }

    if (parse_ordered_list_item(line, list_item)) {
      flush_paragraph();
      if (!list_items.empty() && !list_ordered) {
        flush_list();
      }
      list_ordered = true;
      list_items.emplace_back(list_item);
      list_item_anchors.push_back(line_end_anchors[index]);
      child_line_anchors.push_back({{}});
      continue;
    }

    flush_list();
    if (paragraph_anchor.empty() && !line_end_anchors[index].empty()) {
      paragraph_anchor = line_end_anchors[index];
    }
    if (paragraph.empty() && single_para_line.empty()) {
      single_para_line = trimmed;
    } else if (paragraph.empty()) {
      paragraph.reserve(single_para_line.size() + 1 + trimmed.size());
      paragraph.append(single_para_line.data(), single_para_line.size());
      paragraph.push_back(' ');
      paragraph.append(trimmed.data(), trimmed.size());
      single_para_line = {};
    } else {
      paragraph.push_back(' ');
      paragraph.append(trimmed.data(), trimmed.size());
    }
  }

  if (in_code_block) {
    flush_code(lines.size());
  }
  if (in_latex_block) {
    flush_latex(lines.size());
  }
  flush_paragraph();
  flush_list();

  // Final section: render used footnotes
  if (is_top_level && !tables.footnote_refs.empty()) {
    const std::size_t chunk_start = html.size();
    html.append("<section class=\"footnotes\"><hr /><ol>");
    for (std::size_t i = 0; i < tables.footnote_refs.size(); ++i) {
      // arena_slice stays valid even if nested footnotes grow tables.arena
      const arena_slice label_slice = tables.footnote_refs[i];
      const std::string_view label_before = tables.view(label_slice);
      html.append("<li id=\"fn-");
      append_escaped_html(html, label_before);
      html.append("\">");

      std::string_view def_content;
      if (tables.find_footnote_content(label_before, def_content) && !def_content.empty()) {
        if (def_content.find("[^") != std::string_view::npos) {
          const std::string owned_def(def_content);
          render_inline_into(owned_def, request, tables, html);
        } else {
          render_inline_into(def_content, request, tables, html);
        }
      } else {
        render_inline_into("<em>[Footnote content missing]</em>", request, tables, html);
      }
      html.append(" <a href=\"#fnref-");
      append_escaped_html(html, tables.view(label_slice));
      html.append("\" class=\"footnote-backref\">↩</a></li>");
    }
    html.append("</ol></section>");
    record_chunk(6u, chunk_start);
  }

  return html;
}

std::string render_document(
  std::string_view source,
  const render_request& request,
  std::vector<rendered_chunk_span>* out_chunks = nullptr
) {
  document_tables tables;
  return render_document_v2(source, request, tables, true, nullptr, nullptr, out_chunks);
}

struct SourceLine {
  std::string_view text;
  std::size_t start;
  std::size_t end;
};

void append_syntax_range(
  std::vector<syntax_range>& ranges,
  std::size_t start,
  std::size_t end
) {
  if (start < end) {
    ranges.push_back({start, end});
  }
}

std::size_t syntax_content_end(std::string_view source, std::size_t end) {
  while (end > 0 && end <= source.size() && (source[end - 1] == '\n' || source[end - 1] == '\r')) {
    --end;
  }
  return end;
}

void decorate_inline_syntax(std::string_view source, syntax_node& node) {
  const std::size_t end = syntax_content_end(source, node.end_offset);
  if (node.start_offset >= end) {
    return;
  }
  const std::string_view text = source.substr(node.start_offset, end - node.start_offset);
  if (node.kind == syntax_kind::latex) {
    if (text.size() >= 4 && text[0] == '\\') {
      append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 2);
      append_syntax_range(node.content_ranges, node.start_offset + 2, end - 2);
      append_syntax_range(node.marker_ranges, end - 2, end);
      return;
    }
    if (text.size() >= 5 && text.starts_with("$$") && text.ends_with("$$") && text.find('\n') == std::string_view::npos) {
      append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 2);
      append_syntax_range(node.content_ranges, node.start_offset + 2, end - 2);
      append_syntax_range(node.marker_ranges, end - 2, end);
      return;
    }
    if (text.size() >= 3 && text.front() == '$' && text[1] != '$' && text.back() == '$') {
      append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 1);
      append_syntax_range(node.content_ranges, node.start_offset + 1, end - 1);
      append_syntax_range(node.marker_ranges, end - 1, end);
      return;
    }
  }
  if (node.kind == syntax_kind::footnote && text.starts_with("[^")) {
    const std::size_t close = text.find(']');
    if (close != std::string_view::npos) {
      append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 2);
      append_syntax_range(node.content_ranges, node.start_offset + 2, node.start_offset + close);
      if (close + 1 < text.size() && text[close + 1] == ':') {
        append_syntax_range(node.marker_ranges, node.start_offset + close, node.start_offset + close + 2);
        std::size_t body = close + 2;
        while (body < text.size() && (text[body] == ' ' || text[body] == '\t')) {
          ++body;
        }
        append_syntax_range(node.content_ranges, node.start_offset + body, end);
      } else {
        append_syntax_range(node.marker_ranges, node.start_offset + close, node.start_offset + close + 1);
      }
      return;
    }
  }
  if ((node.kind == syntax_kind::link || node.kind == syntax_kind::image) && text.front() == '<') {
    append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 1);
    append_syntax_range(node.content_ranges, node.start_offset + 1, end - 1);
    append_syntax_range(node.marker_ranges, end - 1, end);
    return;
  }
  if (node.kind == syntax_kind::link || node.kind == syntax_kind::image) {
    const bool image = node.kind == syntax_kind::image;
    const std::size_t label_open = image ? 1 : 0;
    const std::size_t label_end = text.find(']', label_open + 1);
    if (image) {
      append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 2);
    } else {
      append_syntax_range(node.marker_ranges, node.start_offset, node.start_offset + 1);
    }
    if (label_end != std::string_view::npos) {
      append_syntax_range(
        node.content_ranges,
        node.start_offset + label_open + 1,
        node.start_offset + label_end
      );
      if (label_end + 1 < text.size() && (text[label_end + 1] == '(' || text[label_end + 1] == '[')) {
        append_syntax_range(
          node.marker_ranges,
          node.start_offset + label_end,
          node.start_offset + label_end + 2
        );
        append_syntax_range(
          node.content_ranges,
          node.start_offset + label_end + 2,
          end - 1
        );
        append_syntax_range(node.marker_ranges, end - 1, end);
      } else {
        append_syntax_range(
          node.marker_ranges,
          node.start_offset + label_end,
          node.start_offset + label_end + 1
        );
      }
      return;
    }
  }
  append_syntax_range(node.content_ranges, node.start_offset, end);
}

void decorate_line_syntax(std::string_view source, syntax_node& node) {
  std::size_t line_start = node.start_offset;
  while (line_start < node.end_offset) {
    const std::size_t newline = source.find('\n', line_start);
    const std::size_t line_end = std::min(
      newline == std::string_view::npos ? source.size() : newline,
      node.end_offset
    );
    const std::string_view line = source.substr(line_start, line_end - line_start);
    std::size_t cursor = 0;
    while (cursor < line.size() && (line[cursor] == ' ' || line[cursor] == '\t')) {
      ++cursor;
    }
    if (node.kind == syntax_kind::quote && cursor < line.size() && line[cursor] == '>') {
      std::size_t marker_end = cursor + 1;
      if (marker_end < line.size() && line[marker_end] == ' ') {
        ++marker_end;
      }
      append_syntax_range(node.marker_ranges, line_start + cursor, line_start + marker_end);
      append_syntax_range(node.content_ranges, line_start + marker_end, line_end);
    } else if (node.kind == syntax_kind::list || node.kind == syntax_kind::task) {
      std::size_t marker_end = cursor;
      if (marker_end < line.size() && (line[marker_end] == '-' || line[marker_end] == '*' || line[marker_end] == '+')) {
        ++marker_end;
      } else {
        while (marker_end < line.size() && is_digit(line[marker_end])) {
          ++marker_end;
        }
        if (marker_end < line.size() && (line[marker_end] == '.' || line[marker_end] == ')')) {
          ++marker_end;
        }
      }
      if (marker_end > cursor) {
        while (marker_end < line.size() && line[marker_end] == ' ') {
          ++marker_end;
        }
        if (
          node.kind == syntax_kind::task &&
          marker_end + 2 < line.size() &&
          line[marker_end] == '[' &&
          line[marker_end + 2] == ']'
        ) {
          marker_end += 3;
          while (marker_end < line.size() && line[marker_end] == ' ') {
            ++marker_end;
          }
        }
        append_syntax_range(node.marker_ranges, line_start + cursor, line_start + marker_end);
        append_syntax_range(node.content_ranges, line_start + marker_end, line_end);
      } else {
        append_syntax_range(node.content_ranges, line_start, line_end);
      }
    }
    if (newline == std::string_view::npos || newline >= node.end_offset) {
      break;
    }
    line_start = newline + 1;
  }
}

void decorate_table_syntax(std::string_view source, syntax_node& node) {
  std::size_t line_start = node.start_offset;
  while (line_start < node.end_offset) {
    const std::size_t newline = source.find('\n', line_start);
    const std::size_t line_end = std::min(
      newline == std::string_view::npos ? source.size() : newline,
      node.end_offset
    );
    const std::string_view line = source.substr(line_start, line_end - line_start);
    // The envelope can span blank separators between actual rendered rows.
    if (trim(line).empty()) {
      if (newline == std::string_view::npos || newline >= node.end_offset) {
        break;
      }
      line_start = newline + 1;
      continue;
    }
    const std::size_t row_index = node.table_row_ranges.size();
    node.table_row_ranges.push_back({line_start, line_end});
    std::vector<std::size_t> delimiters;
    const auto cell_ranges = table_cell_source_ranges(line, &delimiters);
    std::vector<syntax_range> absolute_cell_ranges;
    absolute_cell_ranges.reserve(cell_ranges.size());
    for (const auto& range : cell_ranges) {
      absolute_cell_ranges.push_back({
        line_start + range.start,
        line_start + range.end,
      });
    }
    node.table_cell_ranges.push_back(std::move(absolute_cell_ranges));

    std::vector<table_alignment> alignments;
    if (parse_table_separator_row_from_ranges(line, cell_ranges, alignments)) {
      node.table_separator_row = row_index;
      node.table_alignments = alignments;
      const std::string_view trimmed = trim(line);
      const std::size_t offset = line.find(trimmed);
      append_syntax_range(node.marker_ranges, line_start + offset, line_start + offset + trimmed.size());
    } else {
      for (const auto& range : cell_ranges) {
        append_syntax_range(
          node.content_ranges,
          line_start + range.start,
          line_start + range.end
        );
      }
      for (const std::size_t delimiter : delimiters) {
        append_syntax_range(
          node.marker_ranges,
          line_start + delimiter,
          line_start + delimiter + 1
        );
      }
    }
    if (newline == std::string_view::npos || newline >= node.end_offset) {
      break;
    }
    line_start = newline + 1;
  }
}

void decorate_block_syntax(std::string_view source, syntax_node& node) {
  const std::size_t end = syntax_content_end(source, node.end_offset);
  if (node.start_offset >= end) {
    return;
  }
  const std::string_view text = source.substr(node.start_offset, end - node.start_offset);
  const std::size_t first_newline = text.find('\n');
  if (node.kind == syntax_kind::heading) {
    const std::string_view first_line = first_newline == std::string_view::npos
      ? text
      : text.substr(0, first_newline);
    const std::string_view trimmed = trim_left(first_line);
    const std::size_t indent = first_line.size() - trimmed.size();
    if (!trimmed.empty() && trimmed.front() == '#') {
      std::size_t marker_end = 0;
      while (marker_end < trimmed.size() && trimmed[marker_end] == '#') {
        ++marker_end;
      }
      while (marker_end < trimmed.size() && trimmed[marker_end] == ' ') {
        ++marker_end;
      }
      append_syntax_range(
        node.marker_ranges,
        node.start_offset + indent,
        node.start_offset + indent + marker_end
      );
      std::size_t content_end = trimmed.size();
      while (content_end > marker_end && trimmed[content_end - 1] == ' ') {
        --content_end;
      }
      std::size_t closing = content_end;
      while (closing > marker_end && trimmed[closing - 1] == '#') {
        --closing;
      }
      if (closing < content_end && closing > marker_end && trimmed[closing - 1] == ' ') {
        append_syntax_range(
          node.marker_ranges,
          node.start_offset + indent + closing - 1,
          node.start_offset + indent + content_end
        );
        content_end = closing - 1;
      }
      append_syntax_range(
        node.content_ranges,
        node.start_offset + indent + marker_end,
        node.start_offset + indent + content_end
      );
      return;
    }
    if (first_newline != std::string_view::npos) {
      append_syntax_range(node.content_ranges, node.start_offset, node.start_offset + first_newline);
      append_syntax_range(node.marker_ranges, node.start_offset + first_newline + 1, end);
      return;
    }
  }
  if (node.kind == syntax_kind::list || node.kind == syntax_kind::task || node.kind == syntax_kind::quote) {
    decorate_line_syntax(source, node);
    return;
  }
  if (node.kind == syntax_kind::table) {
    decorate_table_syntax(source, node);
    return;
  }
  if (
    node.kind == syntax_kind::latex &&
    (
      (text.size() >= 4 && text.front() == '\\') ||
      (text.size() >= 3 && text.front() == '$' && text[1] != '$' && text.back() == '$') ||
      (text.size() >= 5 && text.starts_with("$$") && text.ends_with("$$") && first_newline == std::string_view::npos)
    )
  ) {
    decorate_inline_syntax(source, node);
    return;
  }
  if (
    node.status == syntax_status::malformed &&
    node.diagnostic_code.starts_with("unclosed-")
  ) {
    const std::size_t open_end = first_newline == std::string_view::npos
      ? end
      : node.start_offset + first_newline;
    append_syntax_range(node.marker_ranges, node.start_offset, open_end);
    append_syntax_range(
      node.content_ranges,
      std::min(end, open_end + 1),
      end
    );
    return;
  }
  if (
    node.kind == syntax_kind::code ||
    node.kind == syntax_kind::mermaid ||
    node.kind == syntax_kind::latex ||
    node.kind == syntax_kind::explicit_paragraph
  ) {
    const std::size_t open_end = first_newline == std::string_view::npos ? end : node.start_offset + first_newline;
    const std::size_t last_line_start = text.rfind('\n');
    const std::size_t close_start = last_line_start == std::string_view::npos
      ? end
      : node.start_offset + last_line_start + 1;
    append_syntax_range(node.marker_ranges, node.start_offset, open_end);
    if (close_start > open_end) {
      append_syntax_range(
        node.content_ranges,
        std::min(end, open_end + 1),
        std::min(end, close_start)
      );
      append_syntax_range(node.marker_ranges, close_start, end);
    }
    return;
  }
  decorate_inline_syntax(source, node);
}

bool is_atx_heading_line(std::string_view line) {
  if (is_indented_code_line(line)) {
    return false;
  }
  const std::string_view trimmed = trim_left(line);
  std::size_t level = 0;
  while (level < trimmed.size() && trimmed[level] == '#') {
    ++level;
  }
  return level >= 1 && level <= 6 && (level == trimmed.size() || trimmed[level] == ' ');
}

bool is_footnote_definition_line(std::string_view line) {
  const std::string_view trimmed = trim_left(line);
  if (!trimmed.starts_with("[^")) {
    return false;
  }
  return trimmed.find("]:") != std::string_view::npos;
}

bool is_reference_definition_line(std::string_view line) {
  const std::string_view trimmed = trim_left(line);
  if (!trimmed.starts_with("[") || trimmed.starts_with("[^")) {
    return false;
  }
  const std::size_t label_end = trimmed.find("]:");
  if (label_end == std::string_view::npos) {
    return false;
  }
  std::string_view destination = trim_left(trimmed.substr(label_end + 2));
  return !normalize_reference_label(trimmed.substr(1, label_end - 1)).empty() &&
    !destination.empty();
}

std::size_t exclusive_line_end(std::string_view source, const SourceLine& line) {
  if (line.end < source.size()) {
    return line.end + 1;
  }
  return line.end;
}

bool unclosed_bracket_destination(std::string_view text, std::size_t label_end) {
  return label_end + 1 < text.size()
    && text[label_end + 1] == '('
    && text.find(')', label_end + 2) == std::string_view::npos;
}

void scan_inline_syntax(
  std::string_view source,
  std::size_t start,
  std::size_t end,
  std::vector<syntax_node>& nodes,
  bool in_link = false
) {
  if (end > source.size()) {
    end = source.size();
  }
  if (start >= end) {
    return;
  }

  const std::string_view text = source.substr(start, end - start);
  const char* data = text.data();
  const std::size_t len = text.size();

  // Monotone forward cursors prevent O(N^2) rescanning on unmatched delimiters.
  std::size_t next_latex_paren = 0;
  std::size_t next_latex_bracket = 0;
  std::size_t dollar1_fail_until = 0;
  std::size_t dollar2_fail_until = 0;
  std::size_t next_gt = 0;
  std::size_t next_at = 0;
  std::size_t next_space = 0;
  std::size_t next_colon = 0;
  std::size_t next_rbracket = 0;
  std::size_t next_rparen = 0;
  std::size_t cached_ref_label_end = std::string_view::npos;
  std::size_t cached_ref_end = std::string_view::npos;
  backtick_scan_state backtick_state;

  auto find_next_char = [&](std::size_t& cursor, char target, std::size_t from) noexcept -> std::size_t {
    if (cursor < from) {
      cursor = text.find(target, from);
    }
    return cursor;
  };

  static constexpr std::array<std::uint8_t, 256> kScanSpecialLut = []() {
    std::array<std::uint8_t, 256> lut{};
    lut[static_cast<unsigned char>('\\')] = 1;
    lut[static_cast<unsigned char>('$')] = 1;
    lut[static_cast<unsigned char>('`')] = 1;
    lut[static_cast<unsigned char>('<')] = 1;
    lut[static_cast<unsigned char>('[')] = 1;
    lut[static_cast<unsigned char>('!')] = 1;
    return lut;
  }();

#ifdef __wasm_simd128__
  // Zero-false-positive nibble classifier for kScanSpecialLut ('!', '$', '<', '[', '\\', '`')
  const v128_t kScanMask0F = wasm_i8x16_const_splat(0x0F);
  const v128_t kScanZero = wasm_i8x16_const_splat(0);
  const v128_t kScanHiLut = wasm_i8x16_const(
    0x00, 0x00, 0x01, 0x02, 0x00, 0x04, 0x08, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
  const v128_t kScanLoLut = wasm_i8x16_const(
    0x08, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x04, 0x06, 0x00, 0x00, 0x00);
#endif

  std::size_t index = 0;
  while (index < len) {
#ifdef __wasm_simd128__
    while (index + 16 <= len) {
      const v128_t v = wasm_v128_load(data + index);
      const v128_t hit = wasm_v128_and(
        wasm_i8x16_swizzle(kScanLoLut, wasm_v128_and(v, kScanMask0F)),
        wasm_i8x16_swizzle(kScanHiLut, wasm_u8x16_shr(v, 4)));
      if (wasm_v128_any_true(hit)) {
        const std::uint32_t m =
          static_cast<std::uint32_t>(~wasm_i8x16_bitmask(wasm_i8x16_eq(hit, kScanZero))) & 0xFFFFu;
        index += static_cast<std::size_t>(__builtin_ctz(m));
        break;
      }
      index += 16;
    }
    if (index < len && !kScanSpecialLut[static_cast<unsigned char>(data[index])]) {
      while (index < len && !kScanSpecialLut[static_cast<unsigned char>(data[index])]) {
        ++index;
      }
    }
#else
    while (index < len && !kScanSpecialLut[static_cast<unsigned char>(data[index])]) {
      ++index;
    }
#endif
    if (index >= len) {
      break;
    }

    const char ch = data[index];

    if (ch == '\\' && index + 1 < len) {
      const char next_ch = data[index + 1];
      if (next_ch == '(' || next_ch == '[') {
        std::size_t& latex_cursor = (next_ch == '(') ? next_latex_paren : next_latex_bracket;
        if (latex_cursor < index + 2) {
          const std::string_view needle = next_ch == '(' ? std::string_view{"\\)"} : std::string_view{"\\]"};
          latex_cursor = text.find(needle, index + 2);
        }
        if (latex_cursor != std::string_view::npos) {
          const std::size_t next_index = latex_cursor + 2;
          nodes.push_back({syntax_kind::latex, start + index, start + next_index});
          index = next_index;
          continue;
        }
      }
      index += 2;
      continue;
    }

    if (ch == '$') {
      std::size_t dlen = 0;
      std::size_t close = 0;
      if (find_inline_dollar_math_close(text, index, dlen, close, dollar1_fail_until, dollar2_fail_until)) {
        const std::size_t next_index = close + dlen;
        nodes.push_back({syntax_kind::latex, start + index, start + next_index});
        index = next_index;
        continue;
      }
      index += (index + 1 < len && data[index + 1] == '$') ? 2 : 1;
      continue;
    }

    if (ch == '`') {
      std::size_t close = 0;
      std::size_t run_length = 0;
      if (backtick_state.find_end(text, index, close, run_length)) {
        index = close + run_length;
        continue;
      }
      index += run_length;
      continue;
    }

    if (ch == '<' && next_gt != std::string_view::npos) {
      const std::size_t close = find_next_char(next_gt, '>', index + 1);
      if (close != std::string_view::npos) {
        const std::string_view target = text.substr(index + 1, close - index - 1);
        const bool is_autolink = starts_with_ascii_ci(target, "http://")
          || starts_with_ascii_ci(target, "https://")
          || starts_with_ascii_ci(target, "mailto:");
        bool is_email = false;
        if (!is_autolink) {
          const std::size_t at_pos = find_next_char(next_at, '@', index + 1);
          if (at_pos < close) {
            const std::size_t sp_pos = find_next_char(next_space, ' ', index + 1);
            if (sp_pos >= close) {
              const std::size_t col_pos = find_next_char(next_colon, ':', index + 1);
              is_email = col_pos >= close;
            }
          }
        }
        if (!in_link && (is_autolink || is_email)) {
          nodes.push_back({syntax_kind::link, start + index, start + close + 1});
          index = close + 1;
          continue;
        }
      }
    }

    if (ch == '[' && index + 1 < len && data[index + 1] == '^') {
      const std::size_t label_end = find_next_char(next_rbracket, ']', index + 2);
      if (label_end != std::string_view::npos && label_end > index + 2) {
        nodes.push_back({syntax_kind::footnote, start + index, start + label_end + 1});
        index = label_end + 1;
        continue;
      }
      nodes.push_back({syntax_kind::malformed, start + index, start + len});
      break;
    }

    if (ch == '!' && index + 1 < len && data[index + 1] == '[') {
      const std::size_t label_end = find_next_char(next_rbracket, ']', index + 2);
      if (label_end == std::string_view::npos) {
        nodes.push_back({syntax_kind::malformed, start + index, start + len});
        break;
      }
      if (label_end + 1 < len) {
        if (data[label_end + 1] == '(') {
          const std::size_t url_end = find_next_char(next_rparen, ')', label_end + 2);
          if (url_end != std::string_view::npos) {
            nodes.push_back({syntax_kind::image, start + index, start + url_end + 1});
            index = url_end + 1;
            continue;
          }
          nodes.push_back({syntax_kind::malformed, start + index, start + len});
          break;
        }
        if (data[label_end + 1] == '[') {
          if (cached_ref_label_end != label_end) {
            cached_ref_label_end = label_end;
            cached_ref_end = text.find(']', label_end + 2);
          }
          if (cached_ref_end != std::string_view::npos) {
            nodes.push_back({syntax_kind::image, start + index, start + cached_ref_end + 1});
            index = cached_ref_end + 1;
            continue;
          }
        }
      }
      ++index;
      continue;
    }

    if (!in_link && ch == '[') {
      const std::size_t label_end = find_inline_link_label_end(
        text,
        index,
        true,
        next_rbracket,
        backtick_state
      );
      if (label_end != std::string_view::npos && label_end + 1 < len) {
        if (data[label_end + 1] == '(') {
          const std::size_t url_end = find_next_char(next_rparen, ')', label_end + 2);
          if (url_end != std::string_view::npos) {
            nodes.push_back({syntax_kind::link, start + index, start + url_end + 1});
            scan_inline_syntax(source, start + index + 1, start + label_end, nodes, true);
            index = url_end + 1;
            continue;
          }
          nodes.push_back({syntax_kind::malformed, start + index, start + len});
          break;
        }
        if (data[label_end + 1] == '[') {
          if (cached_ref_label_end != label_end) {
            cached_ref_label_end = label_end;
            cached_ref_end = text.find(']', label_end + 2);
          }
          if (cached_ref_end != std::string_view::npos) {
            nodes.push_back({syntax_kind::link, start + index, start + cached_ref_end + 1});
            scan_inline_syntax(source, start + index + 1, start + label_end, nodes, true);
            index = cached_ref_end + 1;
            continue;
          }
        }
      }
    }

    ++index;
  }
}

bool is_inline_bearing_kind(syntax_kind kind) {
  switch (kind) {
    case syntax_kind::heading:
    case syntax_kind::paragraph:
    case syntax_kind::list:
    case syntax_kind::task:
    case syntax_kind::quote:
    case syntax_kind::table:
    case syntax_kind::explicit_paragraph:
      return true;
    default:
      return false;
  }
}

void assign_syntax_parents(std::vector<syntax_node>& nodes) {
  const std::size_t count = nodes.size();
  if (count == 0) {
    return;
  }

  bool has_zero_width = false;
  for (std::size_t i = 0; i < count; ++i) {
    if (nodes[i].start_offset == nodes[i].end_offset) {
      has_zero_width = true;
      break;
    }
  }

  std::vector<std::size_t> active;
  active.reserve(32);

  std::size_t index = 0;
  if (!has_zero_width) {
    // O(N) laminar monotonic stack fast-path (covers 100% of real Markdown).
    // Automatically drops into exact active-set sweep if crossing intervals appear.
    for (; index < count; ++index) {
      const syntax_node& child = nodes[index];
      while (!active.empty() && nodes[active.back()].end_offset <= child.start_offset) {
        active.pop_back();
      }
      if (!active.empty() && child.end_offset > nodes[active.back()].end_offset) {
        // Crossing interval detected: transition seamlessly to exact sweep.
        break;
      }
      if (active.empty()) {
        nodes[index].parent_index = static_cast<std::size_t>(-1);
        active.push_back(index);
      } else {
        const syntax_node& top = nodes[active.back()];
        if (top.start_offset == child.start_offset && top.end_offset == child.end_offset) {
          // Exact duplicate range: earlier twin on stack always wins tie-breaking,
          // so inherit its strict parent and do not push duplicate onto stack.
          nodes[index].parent_index = active.size() >= 2
            ? active[active.size() - 2]
            : static_cast<std::size_t>(-1);
        } else {
          nodes[index].parent_index = active.back();
          active.push_back(index);
        }
      }
    }
  }

  for (; index < count; ++index) {
    const syntax_node& child = nodes[index];
    active.erase(std::remove_if(active.begin(), active.end(), [&](std::size_t candidate) {
      return nodes[candidate].end_offset < child.start_offset;
    }), active.end());
    std::size_t best = static_cast<std::size_t>(-1);
    std::size_t best_span = static_cast<std::size_t>(-1);
    for (const std::size_t candidate : active) {
      const syntax_node& parent = nodes[candidate];
      const bool contains =
        parent.start_offset <= child.start_offset &&
        parent.end_offset >= child.end_offset &&
        (parent.start_offset < child.start_offset || parent.end_offset > child.end_offset);
      if (!contains) {
        continue;
      }
      const std::size_t span = parent.end_offset - parent.start_offset;
      if (span < best_span) {
        best_span = span;
        best = candidate;
      }
    }
    nodes[index].parent_index = best;
    active.push_back(index);
  }
}

std::size_t find_next_non_empty_source_line(const std::vector<SourceLine>& lines, std::size_t start) noexcept {
  std::size_t cursor = start;
  while (cursor < lines.size()) {
    if (!trim(lines[cursor].text).empty()) {
      return cursor;
    }
    ++cursor;
  }
  return std::string_view::npos;
}

std::size_t find_next_table_body_source_line(const std::vector<SourceLine>& lines, std::size_t cursor) {
  if (cursor >= lines.size()) {
    return std::string_view::npos;
  }
  if (trim(lines[cursor].text).empty()) {
    cursor = find_next_non_empty_source_line(lines, cursor + 1);
    if (cursor == std::string_view::npos) {
      return cursor;
    }
  }
  const auto row = trim(lines[cursor].text);
  if (row.find('|') == std::string_view::npos) {
    return std::string_view::npos;
  }
  std::vector<table_alignment> ignored;
  return parse_table_separator_row(row, ignored) ? std::string_view::npos : cursor;
}

std::vector<syntax_node> collect_syntax_blocks_impl(
  std::string_view source,
  std::vector<anchor_owner_block>* additional_anchor_regions = nullptr
) {
  std::vector<SourceLine> raw_lines;
  raw_lines.reserve(source.size() / 40 + 32);
  std::size_t line_start = 0;
  while (line_start <= source.size()) {
    const std::size_t line_end = source.find('\n', line_start);
    if (line_end == std::string_view::npos) {
      raw_lines.push_back({source.substr(line_start), line_start, source.size()});
      break;
    }
    raw_lines.push_back({
      source.substr(line_start, line_end - line_start),
      line_start,
      line_end,
    });
    line_start = line_end + 1;
  }

  std::vector<syntax_node> nodes;
  nodes.reserve(raw_lines.size() / 2 + 16);
  std::vector<SourceLine> lines;
  lines.reserve(raw_lines.size());
  for (const auto& line : raw_lines) {
    if (is_footnote_definition_line(line.text)) {
      nodes.push_back({
        syntax_kind::footnote,
        line.start,
        exclusive_line_end(source, line),
      });
      continue;
    }
    if (is_reference_definition_line(line.text)) {
      continue;
    }
    lines.push_back(line);
  }
  std::size_t paragraph_start = 0;
  bool in_paragraph = false;
  std::size_t list_start = 0;
  std::size_t list_end = 0;
  bool in_list = false;
  std::size_t active_nested_list_depth = 0;
  bool list_is_task = false;
  bool in_code_block = false;
  std::size_t code_start = 0;
  char fence_char = '`';
  std::string_view fence_lang;
  bool in_latex_block = false;
  std::size_t latex_start = 0;

  auto flush_paragraph = [&](std::size_t end_offset) {
    if (!in_paragraph) {
      return;
    }
    nodes.push_back({syntax_kind::paragraph, paragraph_start, end_offset});
    in_paragraph = false;
  };

  auto flush_list = [&]() {
    if (!in_list) {
      return;
    }
    nodes.push_back({
      list_is_task ? syntax_kind::task : syntax_kind::list,
      list_start,
      list_end,
    });
    in_list = false;
    list_is_task = false;
    active_nested_list_depth = 0;
  };

  auto start_paragraph = [&](std::size_t start_offset) {
    if (!in_paragraph) {
      paragraph_start = start_offset;
      in_paragraph = true;
    }
  };

  auto append_list_item = [&](const SourceLine& line, bool task_item) {
    active_nested_list_depth = 0;
    if (!in_list) {
      list_start = line.start;
      list_is_task = task_item;
      in_list = true;
    } else if (task_item) {
      list_is_task = true;
    }
    list_end = exclusive_line_end(source, line);
  };

  std::size_t cached_next_non_blank_block = 0;

  const bool doc_has_pipe = source.find('|') != std::string_view::npos;

  for (std::size_t index = 0; index < lines.size(); ++index) {
    const SourceLine& line = lines[index];
    const std::string_view trimmed = trim(line.text);

    if (in_code_block) {
      if (parse_fence_end(line.text, fence_char)) {
        in_code_block = false;
        const syntax_kind kind = trim(fence_lang) == "mermaid"
          ? syntax_kind::mermaid
          : syntax_kind::code;
        nodes.push_back({kind, code_start, exclusive_line_end(source, line)});
      }
      continue;
    }

    if (in_latex_block) {
      if (trimmed == "$$") {
        in_latex_block = false;
        nodes.push_back({syntax_kind::latex, latex_start, exclusive_line_end(source, line)});
      }
      continue;
    }

    if (trimmed.empty()) {
      flush_paragraph(line.start);
      if (additional_anchor_regions && in_list) {
        if (cached_next_non_blank_block <= index) {
          std::size_t next = index + 1;
          while (next < lines.size() && trim(lines[next].text).empty()) {
            ++next;
          }
          cached_next_non_blank_block = next;
        }
        if (cached_next_non_blank_block < lines.size() && continues_nested_list(lines[cached_next_non_blank_block].text)) {
          continue;
        }
      }
      flush_list();
      continue;
    }

    if (is_paragraph_group_start(line.text)) {
      flush_paragraph(line.start);
      flush_list();
      std::size_t group_index = index + 1;
      std::size_t depth = 1;
      while (group_index < lines.size()) {
        if (is_paragraph_group_start(lines[group_index].text)) {
          ++depth;
        } else if (is_paragraph_group_end(lines[group_index].text)) {
          --depth;
          if (depth == 0) {
            break;
          }
        }
        ++group_index;
      }
      if (group_index < lines.size() && depth == 0) {
        nodes.push_back({
          syntax_kind::explicit_paragraph,
          line.start,
          exclusive_line_end(source, lines[group_index]),
        });
        index = group_index;
        continue;
      }
      nodes.push_back({
        syntax_kind::malformed,
        line.start,
        source.size(),
        static_cast<std::size_t>(-1),
        {},
        {},
        syntax_status::malformed,
        "unclosed-explicit-paragraph",
      });
      index = lines.size();
      continue;
    }

    if (!trimmed.empty() && trimmed.front() == '>') {
      flush_paragraph(line.start);
      flush_list();
      std::size_t quote_index = index;
      char quoted_fence = '\0';
      std::size_t quoted_fence_start = index;
      while (quote_index < lines.size()) {
        const auto& quote_line = lines[quote_index];
        const std::string_view quote_trimmed = trim_left(quote_line.text);
        if (quote_trimmed.empty() || quote_trimmed.front() != '>') {
          break;
        }
        if (additional_anchor_regions) {
          const auto inner = strip_blockquote_prefix(quote_line.text, 0);
          if (quoted_fence != '\0') {
            if (parse_fence_end(inner.source, quoted_fence)) {
              quoted_fence = '\0';
            }
          } else {
            std::string_view language;
            if (parse_fence_start(inner.source, quoted_fence, language)) {
              quoted_fence_start = quote_index;
            }
          }
        }
        ++quote_index;
      }
      // A quote ending inside its child's code fence does not have an inline
      // anchor on its final line. The child renderer flushes the literal code.
      if (additional_anchor_regions && quoted_fence != '\0') {
        additional_anchor_regions->push_back({
          syntax_kind::code,
          {lines[quoted_fence_start].start, exclusive_line_end(source, lines[quote_index - 1])},
        });
      }
      if (quote_index > index) {
        nodes.push_back({
          syntax_kind::quote,
          line.start,
          exclusive_line_end(source, lines[quote_index - 1]),
        });
        index = quote_index - 1;
      }
      continue;
    }

    if (is_horizontal_rule(line.text)) {
      flush_paragraph(line.start);
      flush_list();
      continue;
    }

    if (index + 1 < lines.size()) {
      const int setext_level = parse_setext_heading_level(lines[index + 1].text);
      char setext_fence_char = '\0';
      std::string_view setext_fence_lang;
      if (
        setext_level > 0 &&
        !trimmed.empty() &&
        trimmed.front() != '>' &&
        !is_indented_code_line(line.text) &&
        !parse_fence_start(line.text, setext_fence_char, setext_fence_lang)
      ) {
        flush_paragraph(line.start);
        flush_list();
        nodes.push_back({
          syntax_kind::heading,
          line.start,
          exclusive_line_end(source, lines[index + 1]),
        });
        ++index;
        continue;
      }
    }

    if (trimmed.front() == '#' && is_atx_heading_line(line.text)) {
      flush_paragraph(line.start);
      flush_list();
      nodes.push_back({syntax_kind::heading, line.start, exclusive_line_end(source, line)});
      continue;
    }

    if (parse_fence_start(line.text, fence_char, fence_lang)) {
      flush_paragraph(line.start);
      flush_list();
      in_code_block = true;
      code_start = line.start;
      continue;
    }

    if (additional_anchor_regions && in_list && continues_nested_list(line.text)) {
      const std::size_t indent = line.text.size() - trim_left(line.text).size();
      const bool uses_spaces = line.text.substr(0, indent).find_first_not_of(' ') == std::string_view::npos;
      std::size_t depth = 0;
      std::size_t remaining = indent;
      // Every open ancestor list copies away exactly two columns. At the
      // first level without a list item, four residual spaces start code.
      // Keep levels in sync when a sibling replaces the current item.
      while (uses_spaces && depth <= active_nested_list_depth && remaining >= 2) {
        remaining -= 2;
        ++depth;
      }
      if (uses_spaces && remaining < 4) {
        active_nested_list_depth = depth;
      } else {
        // Do not strip a marker when this copied line cannot bind an item.
        additional_anchor_regions->push_back({
          syntax_kind::list, {line.start, exclusive_line_end(source, line)},
        });
        active_nested_list_depth = depth > 0 ? depth - 1 : 0;
      }
      list_end = exclusive_line_end(source, line);
      continue;
    }

    if (is_indented_code_line(line.text)) {
      flush_paragraph(line.start);
      flush_list();
      std::size_t code_index = index;
      while (code_index < lines.size()) {
        if (trim(lines[code_index].text).empty()) {
          ++code_index;
          continue;
        }
        if (!is_indented_code_line(lines[code_index].text)) {
          break;
        }
        ++code_index;
      }
      nodes.push_back({
        syntax_kind::code,
        line.start,
        exclusive_line_end(source, lines[code_index > index ? code_index - 1 : index]),
      });
      index = code_index > 0 ? code_index - 1 : index;
      continue;
    }

    if (line.text.starts_with("::embed[") || trim_left(line.text).starts_with("::embed[")) {
      flush_paragraph(line.start);
      flush_list();
      const bool looks_closed = line.text.starts_with("::embed[") &&
        line.text.find(']') != std::string_view::npos;
      nodes.push_back({
        looks_closed ? syntax_kind::embed : syntax_kind::malformed,
        line.start,
        exclusive_line_end(source, line),
      });
      continue;
    }

    if (trimmed.starts_with(":::mermaid")) {
      flush_paragraph(line.start);
      flush_list();
      std::size_t mermaid_index = index + 1;
      while (mermaid_index < lines.size() && trim(lines[mermaid_index].text) != ":::") {
        ++mermaid_index;
      }
      if (mermaid_index < lines.size()) {
        nodes.push_back({
          syntax_kind::mermaid,
          line.start,
          exclusive_line_end(source, lines[mermaid_index]),
        });
        index = mermaid_index;
      } else {
        nodes.push_back({
          syntax_kind::malformed,
          line.start,
          source.size(),
          static_cast<std::size_t>(-1),
          {},
          {},
          syntax_status::malformed,
          "unclosed-mermaid",
        });
        index = lines.size();
      }
      continue;
    }

    if (trimmed.starts_with("$$")) {
      flush_paragraph(line.start);
      flush_list();
      if (trimmed.size() > 4 && trimmed.ends_with("$$")) {
        nodes.push_back({syntax_kind::latex, line.start, exclusive_line_end(source, line)});
      } else {
        in_latex_block = true;
        latex_start = line.start;
      }
      continue;
    }

    if (doc_has_pipe && index + 1 < lines.size() && trimmed.find('|') != std::string_view::npos) {
      std::vector<table_alignment> alignments;
      const std::size_t separator = find_next_non_empty_source_line(lines, index + 1);
      if (
        separator != std::string_view::npos &&
        parse_table_separator_row(trim(lines[separator].text), alignments) &&
        !table_cell_source_ranges(trimmed).empty()
      ) {
        flush_paragraph(line.start);
        flush_list();
        std::size_t cursor = separator + 1;
        while (cursor < lines.size()) {
          const auto row_index = find_next_table_body_source_line(lines, cursor);
          if (row_index == std::string_view::npos) {
            break;
          }
          cursor = row_index + 1;
        }
        const std::size_t last_index = cursor > index ? cursor - 1 : index;
        nodes.push_back({
          syntax_kind::table,
          line.start,
          exclusive_line_end(source, lines[last_index]),
        });
        index = last_index;
        continue;
      }
    }

    std::string_view list_item;
    if (parse_unordered_list_item(line.text, list_item) || parse_ordered_list_item(line.text, list_item)) {
      flush_paragraph(line.start);
      bool checked = false;
      std::string_view task_content;
      append_list_item(line, parse_task_list_marker(list_item, checked, task_content));
      continue;
    }

    flush_list();
    start_paragraph(line.start);
  }

  if (in_code_block) {
    nodes.push_back({
      syntax_kind::malformed,
      code_start,
      source.size(),
      static_cast<std::size_t>(-1),
      {},
      {},
      syntax_status::malformed,
      trim(fence_lang) == "mermaid" ? "unclosed-mermaid" : "unclosed-code-fence",
    });
  }
  if (in_latex_block) {
    nodes.push_back({
      syntax_kind::malformed,
      latex_start,
      source.size(),
      static_cast<std::size_t>(-1),
      {},
      {},
      syntax_status::malformed,
      "unclosed-latex",
    });
  }
  flush_paragraph(source.size());
  flush_list();

  return nodes;
}

std::vector<syntax_node> collect_syntax_nodes_impl(std::string_view source) {
  auto nodes = collect_syntax_blocks_impl(source);
  const std::size_t block_count = nodes.size();
  for (std::size_t i = 0; i < block_count; ++i) {
    const syntax_kind kind = nodes[i].kind;
    if (is_inline_bearing_kind(kind)) {
      const std::size_t b_start = nodes[i].start_offset;
      const std::size_t b_end = nodes[i].end_offset;
      scan_inline_syntax(source, b_start, b_end, nodes);
    } else if (kind == syntax_kind::footnote) {
      const std::size_t b_start = nodes[i].start_offset;
      const std::size_t b_end = nodes[i].end_offset;
      const std::size_t def_sep = source.substr(b_start, b_end - b_start).find("]:");
      if (def_sep != std::string_view::npos) {
        scan_inline_syntax(source, b_start + def_sep + 2, b_end, nodes);
      }
    }
  }

  std::sort(nodes.begin(), nodes.end(), [](const syntax_node& left, const syntax_node& right) {
    if (left.start_offset != right.start_offset) {
      return left.start_offset < right.start_offset;
    }
    if (left.end_offset != right.end_offset) {
      return left.end_offset > right.end_offset;
    }
    return syntax_kind_name(left.kind) < syntax_kind_name(right.kind);
  });

  assign_syntax_parents(nodes);
  for (auto& node : nodes) {
    if (node.kind == syntax_kind::malformed) {
      node.status = syntax_status::malformed;
      if (node.diagnostic_code.empty()) {
        node.diagnostic_code = "malformed-syntax";
      }
    }
    decorate_block_syntax(source, node);
  }
  return nodes;
}

} // namespace

void append_escaped_html(std::string& out, std::string_view input) {
  const char* data = input.data();
  const std::size_t len = input.size();
  std::size_t cursor = 0;
  std::size_t chunk_start = 0;

  auto emit_escape = [&](std::size_t hit) {
    if (hit > chunk_start) {
      out.append(data + chunk_start, hit - chunk_start);
    }
    switch (data[hit]) {
      case '&': out.append("&amp;"); break;
      case '<': out.append("&lt;"); break;
      case '>': out.append("&gt;"); break;
      case '"': out.append("&quot;"); break;
      case '\'': out.append("&#39;"); break;
      default: out.push_back(data[hit]); break;
    }
    chunk_start = hit + 1;
  };

#ifdef __wasm_simd128__
  // Zero-false-positive 2-swizzle nibble classifier for {'"', '&', '\'', '<', '>'}
  // High nibbles: 0x2 -> 0x01 (" & '), 0x3 -> 0x02 (< >)
  // Low nibbles: 0x2 -> 0x01 ("), 0x6 -> 0x01 (&), 0x7 -> 0x01 ('), 0xC -> 0x02 (<), 0xE -> 0x02 (>)
  const v128_t kMask0F = wasm_i8x16_const_splat(0x0F);
  const v128_t kZero = wasm_i8x16_const_splat(0);
  const v128_t kHiLut = wasm_i8x16_const(
    0x00, 0x00, 0x01, 0x02, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
  const v128_t kLoLut = wasm_i8x16_const(
    0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00);

  auto classify16 = [&](const char* p) noexcept -> v128_t {
    const v128_t v = wasm_v128_load(p);
    return wasm_v128_and(
      wasm_i8x16_swizzle(kLoLut, wasm_v128_and(v, kMask0F)),
      wasm_i8x16_swizzle(kHiLut, wasm_u8x16_shr(v, 4)));
  };

  while (cursor + 64 <= len) {
    const v128_t h0 = classify16(data + cursor);
    const v128_t h1 = classify16(data + cursor + 16);
    const v128_t h2 = classify16(data + cursor + 32);
    const v128_t h3 = classify16(data + cursor + 48);
    const v128_t any = wasm_v128_or(wasm_v128_or(h0, h1), wasm_v128_or(h2, h3));
    if (!wasm_v128_any_true(any)) {
      cursor += 64;
      continue;
    }
    const v128_t hs[4] = {h0, h1, h2, h3};
    for (int lane = 0; lane < 4; ++lane) {
      if (wasm_v128_any_true(hs[lane])) {
        std::uint32_t mask =
          static_cast<std::uint32_t>(~wasm_i8x16_bitmask(wasm_i8x16_eq(hs[lane], kZero))) & 0xFFFFu;
        const std::size_t base = cursor + static_cast<std::size_t>(lane << 4);
        while (mask != 0u) {
          emit_escape(base + static_cast<std::size_t>(__builtin_ctz(mask)));
          mask &= (mask - 1u);
        }
      }
    }
    cursor += 64;
  }

  while (cursor + 16 <= len) {
    const v128_t hit = classify16(data + cursor);
    if (!wasm_v128_any_true(hit)) {
      cursor += 16;
      continue;
    }
    std::uint32_t mask =
      static_cast<std::uint32_t>(~wasm_i8x16_bitmask(wasm_i8x16_eq(hit, kZero))) & 0xFFFFu;
    while (mask != 0u) {
      emit_escape(cursor + static_cast<std::size_t>(__builtin_ctz(mask)));
      mask &= (mask - 1u);
    }
    cursor += 16;
  }
#endif

  static constexpr std::array<std::uint8_t, 256> kHtmlEscLut = []() {
    std::array<std::uint8_t, 256> lut{};
    lut[static_cast<unsigned char>('&')] = 1;
    lut[static_cast<unsigned char>('<')] = 1;
    lut[static_cast<unsigned char>('>')] = 1;
    lut[static_cast<unsigned char>('"')] = 1;
    lut[static_cast<unsigned char>('\'')] = 1;
    return lut;
  }();

  while (cursor < len) {
    if (kHtmlEscLut[static_cast<unsigned char>(data[cursor])]) {
      emit_escape(cursor);
    }
    ++cursor;
  }
  if (len > chunk_start) {
    out.append(data + chunk_start, len - chunk_start);
  }
}

std::string normalize_source(std::string_view input) {
  std::size_t start = 0;
  if (input.size() >= 3 &&
      static_cast<unsigned char>(input[0]) == 0xEF &&
      static_cast<unsigned char>(input[1]) == 0xBB &&
      static_cast<unsigned char>(input[2]) == 0xBF) {
    start = 3;
  }
  const std::string_view view = input.substr(start);
  const std::size_t first_cr = view.find('\r');
  if (first_cr == std::string_view::npos) {
    return std::string(view);
  }

  std::string normalized;
  normalized.reserve(view.size());
  std::size_t cursor = 0;
  std::size_t cr_pos = first_cr;
  while (cr_pos != std::string_view::npos) {
    if (cr_pos > cursor) {
      normalized.append(view.data() + cursor, cr_pos - cursor);
    }
    cursor = cr_pos + 1;
    cr_pos = view.find('\r', cursor);
  }
  if (cursor < view.size()) {
    normalized.append(view.data() + cursor, view.size() - cursor);
  }

  // Handle rare BOM-after-leading-CR identically to original erase(0, 3)
  if (start == 0 && normalized.size() >= 3 &&
      static_cast<unsigned char>(normalized[0]) == 0xEF &&
      static_cast<unsigned char>(normalized[1]) == 0xBB &&
      static_cast<unsigned char>(normalized[2]) == 0xBF) {
    normalized.erase(0, 3);
  }

  return normalized;
}

std::string escape_html(std::string_view input) {
  std::string escaped;
  escaped.reserve(input.size() + (input.size() >> 3));
  append_escaped_html(escaped, input);
  return escaped;
}

bool contains_feature(std::string_view source, feature kind) {
  switch (kind) {
    case feature::code_block:
      return source.find("```") != std::string_view::npos || source.find("~~~") != std::string_view::npos;
    case feature::latex:
      return source.find("$$") != std::string_view::npos || source.find("\\(") != std::string_view::npos || source.find("\\[") != std::string_view::npos || has_inline_dollar_math(source);
    case feature::mermaid:
      return source.find("```mermaid") != std::string_view::npos || source.find(":::mermaid") != std::string_view::npos;
    case feature::table:
      return source.find('|') != std::string_view::npos && source.find('-') != std::string_view::npos && source.find('\n') != std::string_view::npos;
    case feature::image:
      return source.find("![") != std::string_view::npos;
    case feature::heading:
      return source.find('#') != std::string_view::npos;
    case feature::link:
      return source.find('[') != std::string_view::npos && source.find("](") != std::string_view::npos;
    case feature::emphasis: {
      // Zero-allocation linear check using tracked failure watermarks.
      std::size_t star_fail_until[4] = {0, 0, 0, 0};
      std::size_t under_fail_until[4] = {0, 0, 0, 0};
      for (std::size_t index = 0; index < source.size(); ++index) {
        const char ch = source[index];
        if (ch == '\\' && index + 1 < source.size()) {
          if (source[index + 1] == '(' || source[index + 1] == '[') {
            const std::string_view needle = source[index + 1] == '(' ? std::string_view{"\\)"} : std::string_view{"\\]"};
            const std::size_t close = source.find(needle, index + 2);
            if (close != std::string_view::npos) {
              index = close + 1;
              continue;
            }
          }
          ++index;
          continue;
        }
        if (ch == '$') {
          std::size_t dlen = 0;
          std::size_t close = 0;
          std::size_t dummy1 = 0;
          std::size_t dummy2 = 0;
          if (find_inline_dollar_math_close(source, index, dlen, close, dummy1, dummy2)) {
            index = close + dlen - 1;
            continue;
          }
          if (index + 1 < source.size() && source[index + 1] == '$') {
            ++index;
          }
          continue;
        }
        if (ch == '`') {
          const std::size_t tick_run = count_repeated(source, index, '`');
          if (tick_run == 1) {
            const std::size_t close = source.find('`', index + 1);
            if (close != std::string_view::npos && count_repeated(source, close, '`') == 1) {
              index = close;
              continue;
            }
          }
          index += tick_run - 1;
          continue;
        }
        if (ch != '*' && ch != '_') {
          continue;
        }
        std::size_t dlen = 0;
        std::size_t close_idx = 0;
        if (find_emphasis_match(source, index, star_fail_until, under_fail_until, dlen, close_idx)) {
          return true;
        }
        index += count_repeated(source, index, ch) - 1;
      }
      return false;
    }
    case feature::footnote:
      return source.find("[^") != std::string_view::npos;
  }

  return false;
}

void scan_features_and_lines(
  std::string_view source,
  std::vector<feature>& features_out,
  std::size_t& line_count_out
) {
  static constexpr std::array<std::uint8_t, 256> kFeatureTriggerLut = []() {
    std::array<std::uint8_t, 256> lut{};
    lut[static_cast<unsigned char>('\n')] = 1;
    lut[static_cast<unsigned char>('`')] = 1;
    lut[static_cast<unsigned char>('~')] = 1;
    lut[static_cast<unsigned char>('$')] = 1;
    lut[static_cast<unsigned char>('\\')] = 1;
    lut[static_cast<unsigned char>(':')] = 1;
    lut[static_cast<unsigned char>('|')] = 1;
    lut[static_cast<unsigned char>('-')] = 1;
    lut[static_cast<unsigned char>('!')] = 1;
    lut[static_cast<unsigned char>('#')] = 1;
    lut[static_cast<unsigned char>('[')] = 1;
    lut[static_cast<unsigned char>(']')] = 1;
    lut[static_cast<unsigned char>('*')] = 1;
    lut[static_cast<unsigned char>('_')] = 1;
    return lut;
  }();

  const char* data = source.data();
  const std::size_t len = source.size();
  std::size_t nl_count = 0;

  bool has_code_block = false;
  bool has_latex = false;
  bool has_mermaid = false;
  bool has_pipe = false;
  bool has_dash = false;
  bool has_image = false;
  bool has_heading = false;
  bool has_lbracket = false;
  bool has_rbracket_lparen = false;
  bool has_star_or_under = false;
  bool has_footnote = false;
  std::size_t feat_dollar1_fail_until = 0;
  std::size_t feat_dollar2_fail_until = 0;

#ifdef __wasm_simd128__
  // Zero-false-positive nibble classifier for kFeatureTriggerLut (14 bytes across 6 high nibbles)
  const v128_t kFeatMask0F = wasm_i8x16_const_splat(0x0F);
  const v128_t kFeatZero = wasm_i8x16_const_splat(0);
  const v128_t kFeatHiLut = wasm_i8x16_const(
    0x01, 0x00, 0x02, 0x04, 0x00, 0x08, 0x10, 0x20,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
  const v128_t kFeatLoLut = wasm_i8x16_const(
    0x10, 0x02, 0x00, 0x02, 0x02, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x07, 0x08, 0x28, 0x0A, 0x20, 0x08);
#endif

  for (std::size_t i = 0; i < len; ++i) {
#ifdef __wasm_simd128__
    while (i + 16 <= len) {
      const v128_t v = wasm_v128_load(data + i);
      const v128_t hit = wasm_v128_and(
        wasm_i8x16_swizzle(kFeatLoLut, wasm_v128_and(v, kFeatMask0F)),
        wasm_i8x16_swizzle(kFeatHiLut, wasm_u8x16_shr(v, 4)));
      if (wasm_v128_any_true(hit)) {
        const std::uint32_t m =
          static_cast<std::uint32_t>(~wasm_i8x16_bitmask(wasm_i8x16_eq(hit, kFeatZero))) & 0xFFFFu;
        i += static_cast<std::size_t>(__builtin_ctz(m));
        break;
      }
      i += 16;
    }
    if (i >= len) {
      break;
    }
#endif
    const unsigned char u = static_cast<unsigned char>(data[i]);
    if (!kFeatureTriggerLut[u]) {
      continue;
    }
    switch (static_cast<char>(u)) {
      case '\n':
        ++nl_count;
        break;
      case '`':
        if ((!has_code_block || !has_mermaid) && i + 2 < len && data[i + 1] == '`' && data[i + 2] == '`') {
          has_code_block = true;
          if (!has_mermaid && i + 10 <= len && std::memcmp(data + i + 3, "mermaid", 7) == 0) {
            has_mermaid = true;
          }
        }
        break;
      case '~':
        if (!has_code_block && i + 2 < len && data[i + 1] == '~' && data[i + 2] == '~') {
          has_code_block = true;
        }
        break;
      case '$':
        if (!has_latex) {
          if (i + 1 < len && data[i + 1] == '$') {
            has_latex = true;
          } else {
            std::size_t dlen = 0;
            std::size_t close = 0;
            if (find_inline_dollar_math_close(source, i, dlen, close, feat_dollar1_fail_until, feat_dollar2_fail_until)) {
              has_latex = true;
            }
          }
        }
        break;
      case '\\':
        if (!has_latex && i + 1 < len && (data[i + 1] == '(' || data[i + 1] == '[')) {
          has_latex = true;
        }
        break;
      case ':':
        if (!has_mermaid && i + 10 <= len && std::memcmp(data + i, ":::mermaid", 10) == 0) {
          has_mermaid = true;
        }
        break;
      case '|':
        has_pipe = true;
        break;
      case '-':
        has_dash = true;
        break;
      case '!':
        if (!has_image && i + 1 < len && data[i + 1] == '[') {
          has_image = true;
        }
        break;
      case '#':
        has_heading = true;
        break;
      case '[':
        has_lbracket = true;
        if (!has_footnote && i + 1 < len && data[i + 1] == '^') {
          has_footnote = true;
        }
        break;
      case ']':
        if (!has_rbracket_lparen && i + 1 < len && data[i + 1] == '(') {
          has_rbracket_lparen = true;
        }
        break;
      case '*':
      case '_':
        has_star_or_under = true;
        break;
      default:
        break;
    }
  }

  line_count_out = len == 0 ? 0 : (nl_count + 1);
  features_out.clear();
  features_out.reserve(9);
  if (has_code_block) features_out.push_back(feature::code_block);
  if (has_latex) features_out.push_back(feature::latex);
  if (has_mermaid) features_out.push_back(feature::mermaid);
  if (has_pipe && has_dash && nl_count > 0) features_out.push_back(feature::table);
  if (has_image) features_out.push_back(feature::image);
  if (has_heading) features_out.push_back(feature::heading);
  if (has_lbracket && has_rbracket_lparen) features_out.push_back(feature::link);
  if (has_star_or_under && contains_feature(source, feature::emphasis)) {
    features_out.push_back(feature::emphasis);
  }
  if (has_footnote) features_out.push_back(feature::footnote);
}

std::vector<placeholder> collect_placeholders(std::string_view source) {
  struct PlaceholderLine {
    std::size_t start;
    std::size_t end;
    std::string_view text;
    std::string_view trimmed;
    bool is_mermaid_close;
    bool is_latex_close;
  };

  std::vector<PlaceholderLine> lines;
  lines.reserve(source.size() / 40 + 16);
  std::vector<std::size_t> mermaid_closes;
  std::vector<std::size_t> latex_closes;

  std::size_t line_start = 0;
  while (line_start <= source.size()) {
    const std::size_t line_end = source.find('\n', line_start);
    const std::size_t actual_end = line_end == std::string_view::npos ? source.size() : line_end;
    const std::string_view text = source.substr(line_start, actual_end - line_start);
    const std::string_view trimmed = trim_left(text);
    const bool m_close = trimmed == ":::" || trimmed.starts_with("```");
    const bool l_close = trimmed == "$$" || trimmed.starts_with("$$ ");
    const std::size_t idx = lines.size();
    lines.push_back({line_start, actual_end, text, trimmed, m_close, l_close});
    if (m_close) mermaid_closes.push_back(idx);
    if (l_close) latex_closes.push_back(idx);
    if (line_end == std::string_view::npos) {
      break;
    }
    line_start = line_end + 1;
  }

  std::vector<placeholder> placeholders;
  std::size_t mc_cursor = 0;
  std::size_t lc_cursor = 0;

  for (std::size_t idx = 0; idx < lines.size(); ++idx) {
    const auto& line = lines[idx];
    const std::size_t line_no = idx + 1;
    const std::size_t column = line.text.size() - line.trimmed.size() + 1;

    if (line.trimmed.starts_with("```mermaid") || line.trimmed.starts_with(":::mermaid")) {
      while (mc_cursor < mermaid_closes.size() && mermaid_closes[mc_cursor] <= idx) {
        ++mc_cursor;
      }
      std::size_t block_end_line = line_no;
      std::size_t block_end_offset = line.end;
      std::string mermaid_source;
      if (idx + 1 >= lines.size()) {
        block_end_line = line_no + 1;
        block_end_offset = source.size();
      } else if (mc_cursor < mermaid_closes.size()) {
        const std::size_t close_idx = mermaid_closes[mc_cursor];
        block_end_line = close_idx + 1;
        block_end_offset = lines[close_idx].end;
        mermaid_source.assign(source.substr(lines[idx + 1].start, lines[close_idx].start - lines[idx + 1].start));
      } else {
        block_end_line = lines.size();
        block_end_offset = source.size();
        mermaid_source.assign(source.substr(lines[idx + 1].start));
      }

      placeholders.push_back({
        placeholder_kind::mermaid_block,
        "mermaid",
        "Mermaid 图表将在 Wasm 渲染器中占位",
        std::move(mermaid_source),
        line_no,
        column,
        block_end_line,
        1,
        line.start,
        block_end_offset
      });
    } else if (line.is_latex_close) {
      while (lc_cursor < latex_closes.size() && latex_closes[lc_cursor] <= idx) {
        ++lc_cursor;
      }
      std::size_t block_end_line = line_no;
      std::size_t block_end_offset = line.end;
      std::string latex_source;
      if (idx + 1 >= lines.size()) {
        block_end_line = line_no + 1;
        block_end_offset = source.size();
      } else if (lc_cursor < latex_closes.size()) {
        const std::size_t close_idx = latex_closes[lc_cursor];
        block_end_line = close_idx + 1;
        block_end_offset = lines[close_idx].end;
        latex_source.assign(source.substr(lines[idx + 1].start, lines[close_idx].start - lines[idx + 1].start));
      } else {
        block_end_line = lines.size();
        block_end_offset = source.size();
        latex_source.assign(source.substr(lines[idx + 1].start));
      }

      placeholders.push_back({
        placeholder_kind::latex_block,
        "latex-block",
        "LaTeX 块公式将在 Wasm 渲染器中占位",
        std::move(latex_source),
        line_no,
        column,
        block_end_line,
        1,
        line.start,
        block_end_offset
      });
    } else {
      const std::size_t paren_pos = line.text.find("\\(");
      const std::size_t bracket_pos = line.text.find("\\[");
      std::size_t token_pos = std::min(paren_pos, bracket_pos);
      std::size_t token_len = 2;
      if (token_pos == std::string_view::npos) {
        std::size_t d1_fail = 0;
        std::size_t d2_fail = 0;
        std::size_t scan = 0;
        while (scan < line.text.size()) {
          const std::size_t hit = line.text.find('$', scan);
          if (hit == std::string_view::npos) {
            break;
          }
          std::size_t dlen = 0;
          std::size_t close = 0;
          if (find_inline_dollar_math_close(line.text, hit, dlen, close, d1_fail, d2_fail)) {
            token_pos = hit;
            token_len = dlen;
            break;
          }
          scan = (hit + 1 < line.text.size() && line.text[hit + 1] == '$') ? (hit + 2) : (hit + 1);
        }
      }
      if (token_pos != std::string_view::npos) {
        const std::size_t token_column = token_pos + 1;
        const std::size_t token_offset = line.start + token_pos;
        placeholders.push_back({
          placeholder_kind::latex_inline,
          "latex-inline",
          "LaTeX 行内公式将在 Wasm 渲染器中占位",
          std::string(line.text),
          line_no,
          token_column,
          line_no,
          token_column + token_len,
          token_offset,
          token_offset + token_len
        });
      }
    }
  }

  return placeholders;
}

std::string_view syntax_kind_name(syntax_kind kind) {
  switch (kind) {
    case syntax_kind::heading: return "heading";
    case syntax_kind::paragraph: return "paragraph";
    case syntax_kind::list: return "list";
    case syntax_kind::task: return "task";
    case syntax_kind::quote: return "quote";
    case syntax_kind::table: return "table";
    case syntax_kind::link: return "link";
    case syntax_kind::image: return "image";
    case syntax_kind::code: return "code";
    case syntax_kind::latex: return "latex";
    case syntax_kind::mermaid: return "mermaid";
    case syntax_kind::footnote: return "footnote";
    case syntax_kind::explicit_paragraph: return "explicit-paragraph";
    case syntax_kind::embed: return "embed";
    case syntax_kind::caption: return "caption";
    case syntax_kind::anchor: return "anchor";
    case syntax_kind::malformed: return "malformed";
    case syntax_kind::count: break;
  }
  return "malformed";
}

std::vector<anchor_owner_block> collect_anchor_owner_blocks(std::string_view source) {
  std::vector<anchor_owner_block> additional;
  auto blocks = collect_syntax_blocks_impl(source, &additional);
  std::vector<anchor_owner_block> primary;
  primary.reserve(blocks.size());
  for (const auto& block : blocks) {
    if (block.status == syntax_status::valid &&
        (block.kind == syntax_kind::paragraph || block.kind == syntax_kind::code ||
         block.kind == syntax_kind::table || block.kind == syntax_kind::quote)) {
      primary.push_back({ block.kind, { block.start_offset, block.end_offset } });
    }
  }
  auto cmp = [](const anchor_owner_block& a, const anchor_owner_block& b) {
    return a.range.start_offset < b.range.start_offset;
  };
  if (additional.empty()) {
    if (!std::is_sorted(primary.begin(), primary.end(), cmp)) {
      std::sort(primary.begin(), primary.end(), cmp);
    }
    return primary;
  }
  if (!std::is_sorted(primary.begin(), primary.end(), cmp)) {
    std::sort(primary.begin(), primary.end(), cmp);
  }
  if (!std::is_sorted(additional.begin(), additional.end(), cmp)) {
    std::sort(additional.begin(), additional.end(), cmp);
  }
  std::vector<anchor_owner_block> merged;
  merged.reserve(primary.size() + additional.size());
  std::merge(additional.begin(), additional.end(), primary.begin(), primary.end(), std::back_inserter(merged), cmp);
  return merged;
}

std::vector<syntax_node> collect_syntax_nodes(std::string_view source) {
  return collect_syntax_nodes_impl(source);
}

std::size_t count_placeholders(std::string_view source) {
  std::size_t placeholder_count = 0;
  std::size_t line_start = 0;

  while (line_start <= source.size()) {
    const std::size_t line_end = source.find('\n', line_start);
    const std::string_view line = line_end == std::string_view::npos
      ? source.substr(line_start)
      : source.substr(line_start, line_end - line_start);
    const std::string_view trimmed = trim_left(line);

    if (
      trimmed.starts_with("```mermaid") ||
      trimmed.starts_with(":::mermaid") ||
      trimmed == "$$" ||
      trimmed.starts_with("$$ ") ||
      line.find("\\(") != std::string_view::npos ||
      line.find("\\[") != std::string_view::npos
    ) {
      ++placeholder_count;
    }

    if (line_end == std::string_view::npos) {
      break;
    }

    line_start = line_end + 1;
  }

  return placeholder_count;
}

void fill_feature_metadata(render_result& result, const render_request& request, std::string_view normalized) {
  std::size_t line_count = 0;
  scan_features_and_lines(normalized, result.features, line_count);

  result.metadata.mode = request.mode;
  result.metadata.base_url = request.base_url;
  result.metadata.allow_latex = request.allow_latex;
  result.metadata.allow_mermaid = request.allow_mermaid;
  result.metadata.source_length = request.source.size();
  result.metadata.source_line_count = line_count;
  result.metadata.normalized_source_length = normalized.size();
  result.metadata.feature_count = result.features.size();
  result.metadata.renderer_version = std::string(renderer_version);
}

render_result build_summary_result(const render_request& request) {
  const std::string normalized = normalize_source(request.source);
  render_result result;
  result.normalized_source = normalized;
  fill_feature_metadata(result, request, normalized);
  result.metadata.placeholder_count = count_placeholders(normalized);
  result.html = render_document(normalized, request);
  return result;
}

render_result build_render_result(const render_request& request) {
  const std::string normalized = normalize_source(request.source);
  render_result result;
  result.normalized_source = normalized;
  fill_feature_metadata(result, request, normalized);

  result.placeholders = collect_placeholders(normalized);
  result.syntax_nodes = collect_syntax_nodes(normalized);
  result.metadata.placeholder_count = result.placeholders.size();
  result.html = render_document(normalized, request);
  return result;
}

render_result build_placeholder_result(const render_request& request) {
  return build_render_result(request);
}

std::string render_html(const render_request& request) {
  const std::string normalized = normalize_source(request.source);
  return render_document(normalized, request);
}

std::uint32_t compute_source_fnv1a_utf16(std::string_view normalized_utf8) noexcept {
  // Precompute FNV-1a(renderer_version + '\0') identically to JS resolveMarkdownSourceIdentityFromNormalized
  constexpr std::uint32_t kSeed = []() consteval -> std::uint32_t {
    std::uint32_t h = 0x811c9dc5u;
    for (const char ch : renderer_version) {
      h ^= static_cast<unsigned char>(ch);
      h *= 0x01000193u;
    }
    h ^= 0u;
    h *= 0x01000193u;
    return h;
  }();

  std::uint32_t h = kSeed;
  const unsigned char* data = reinterpret_cast<const unsigned char*>(normalized_utf8.data());
  const std::size_t len = normalized_utf8.size();
  std::size_t i = 0;

  while (i < len) {
#ifdef __wasm_simd128__
    // Fast-verify 16-byte ASCII spans (no UTF-8 decoding needed!)
    while (i + 16 <= len && wasm_i8x16_bitmask(wasm_v128_load(data + i)) == 0) {
      for (int k = 0; k < 16; ++k) {
        h ^= data[i + static_cast<std::size_t>(k)];
        h *= 0x01000193u;
      }
      i += 16;
    }
    if (i >= len) break;
#endif
    const unsigned char b0 = data[i];
    if (b0 < 0x80u) {
      h ^= b0;
      h *= 0x01000193u;
      ++i;
    } else if ((b0 & 0xE0u) == 0xC0u && i + 1 < len) {
      const std::uint32_t cp = ((b0 & 0x1Fu) << 6) | (data[i + 1] & 0x3Fu);
      h ^= cp;
      h *= 0x01000193u;
      i += 2;
    } else if ((b0 & 0xF0u) == 0xE0u && i + 2 < len) {
      const std::uint32_t cp =
        ((b0 & 0x0Fu) << 12) | ((data[i + 1] & 0x3Fu) << 6) | (data[i + 2] & 0x3Fu);
      h ^= cp;
      h *= 0x01000193u;
      i += 3;
    } else if ((b0 & 0xF8u) == 0xF0u && i + 3 < len) {
      const std::uint32_t cp =
        ((b0 & 0x07u) << 18) | ((data[i + 1] & 0x3Fu) << 12) |
        ((data[i + 2] & 0x3Fu) << 6) | (data[i + 3] & 0x3Fu);
      const std::uint32_t adj = cp - 0x10000u;
      const std::uint32_t hi = 0xD800u | (adj >> 10);
      const std::uint32_t lo = 0xDC00u | (adj & 0x3FFu);
      h ^= hi;
      h *= 0x01000193u;
      h ^= lo;
      h *= 0x01000193u;
      i += 4;
    } else {
      h ^= 0xFFFDu;
      h *= 0x01000193u;
      ++i;
    }
  }
  return h;
}

std::string render_html_view(
  std::string_view source,
  bool allow_latex,
  bool allow_mermaid,
  bool already_normalized
) {
  render_request request;
  request.allow_latex = allow_latex;
  request.allow_mermaid = allow_mermaid;

  if (already_normalized) {
    return render_document(source, request);
  }
  const bool has_bom = source.size() >= 3 &&
    static_cast<unsigned char>(source[0]) == 0xEF &&
    static_cast<unsigned char>(source[1]) == 0xBB &&
    static_cast<unsigned char>(source[2]) == 0xBF;
  if (!has_bom && source.find('\r') == std::string_view::npos) {
    return render_document(source, request);
  }
  const std::string normalized = normalize_source(source);
  return render_document(normalized, request);
}

render_result build_export_result(
  std::string_view source,
  bool allow_latex,
  bool allow_mermaid,
  bool include_placeholders,
  bool include_chunks,
  bool already_normalized
) {
  render_request request;
  request.allow_latex = allow_latex;
  request.allow_mermaid = allow_mermaid;

  std::string normalized_storage;
  std::string_view normalized = source;
  if (!already_normalized) {
    const bool has_bom = source.size() >= 3 &&
      static_cast<unsigned char>(source[0]) == 0xEF &&
      static_cast<unsigned char>(source[1]) == 0xBB &&
      static_cast<unsigned char>(source[2]) == 0xBF;
    if (has_bom || source.find('\r') != std::string_view::npos) {
      normalized_storage = normalize_source(source);
      normalized = normalized_storage;
    }
  }

  render_result result;
  std::size_t line_count = 0;
  scan_features_and_lines(normalized, result.features, line_count);
  result.source_fnv1a_hash = compute_source_fnv1a_utf16(normalized);

  result.metadata.mode = request.mode;
  result.metadata.allow_latex = allow_latex;
  result.metadata.allow_mermaid = allow_mermaid;
  result.metadata.source_length = source.size();
  result.metadata.source_line_count = line_count;
  result.metadata.normalized_source_length = normalized.size();
  result.metadata.feature_count = result.features.size();
  result.metadata.renderer_version.assign(renderer_version.data(), renderer_version.size());

  bool has_placeholder_feature = false;
  for (feature f : result.features) {
    if (f == feature::latex || f == feature::mermaid) {
      has_placeholder_feature = true;
      break;
    }
  }
  if (include_placeholders) {
    if (has_placeholder_feature) {
      result.placeholders = collect_placeholders(normalized);
      result.metadata.placeholder_count = result.placeholders.size();
    } else {
      result.metadata.placeholder_count = 0;
    }
  } else {
    result.metadata.placeholder_count = has_placeholder_feature ? count_placeholders(normalized) : 0;
  }

  // Export paths never read result.syntax_nodes or result.normalized_source.
  if (include_chunks) {
    result.chunk_spans.reserve(line_count > 4 ? (line_count >> 1) + 4 : 8);
    result.html = render_document(normalized, request, &result.chunk_spans);
  } else {
    result.html = render_document(normalized, request);
  }
  return result;
}

} // namespace fsusblog::wasm::markdown
