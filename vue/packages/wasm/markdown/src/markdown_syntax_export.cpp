#include "markdown_contract.hpp"

#include <charconv>
#include <cstdint>
#include <cstdlib>
#include <string>
#include <string_view>
#include <vector>

namespace {

std::string g_syntax_json;
std::string g_syntax_kinds_json;
std::vector<std::uint32_t> g_syntax_tape;
std::vector<std::uint32_t> g_anchor_owners_rows;
std::vector<fsusblog::wasm::markdown::syntax_node> g_last_nodes;
bool g_syntax_json_built = true;

std::uint32_t diagnostic_code_to_id(std::string_view code) noexcept {
  if (code.empty()) return 0;
  if (code == "unclosed-explicit-paragraph") return 1;
  if (code == "unclosed-mermaid") return 2;
  if (code == "unclosed-code-fence") return 3;
  if (code == "unclosed-latex") return 4;
  if (code == "malformed-syntax") return 5;
  return 5;
}

[[gnu::always_inline]] inline void append_uint(std::string& out, std::size_t value) {
  char buf[24];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
  }
}

void append_json_string(std::string& out, std::string_view value) {
  out.push_back('"');
  for (const char ch : value) {
    if (ch == '"' || ch == '\\') {
      out.push_back('\\');
    }
    out.push_back(ch);
  }
  out.push_back('"');
}

void append_json_ranges(
  std::string& out,
  const std::vector<fsusblog::wasm::markdown::syntax_range>& ranges
) {
  out.push_back('[');
  for (std::size_t i = 0; i < ranges.size(); ++i) {
    if (i > 0) out.push_back(',');
    out.append("{\"start\":");
    append_uint(out, ranges[i].start_offset);
    out.append(",\"end\":");
    append_uint(out, ranges[i].end_offset);
    out.push_back('}');
  }
  out.push_back(']');
}

std::string_view table_alignment_name(
  fsusblog::wasm::markdown::syntax_table_alignment alignment
) noexcept {
  using fsusblog::wasm::markdown::syntax_table_alignment;
  switch (alignment) {
    case syntax_table_alignment::left: return "left";
    case syntax_table_alignment::center: return "center";
    case syntax_table_alignment::right: return "right";
    case syntax_table_alignment::none: return "none";
  }
  return "none";
}

void ensure_syntax_json_built() {
  if (g_syntax_json_built) return;
  g_syntax_json_built = true;

  const auto& nodes = g_last_nodes;
  const std::size_t n = nodes.size();
  std::vector<std::uint32_t> child_counts(n, 0);
  std::uint32_t total_children = 0;
  for (std::size_t index = 0; index < n; ++index) {
    const std::size_t parent = nodes[index].parent_index;
    if (parent < n) {
      ++child_counts[parent];
      ++total_children;
    }
  }
  std::vector<std::uint32_t> child_offsets(n + 1, 0);
  for (std::size_t i = 0; i < n; ++i) {
    child_offsets[i + 1] = child_offsets[i] + child_counts[i];
  }
  std::vector<std::uint32_t> child_write = child_offsets;
  std::vector<std::uint32_t> child_flat(total_children);
  for (std::size_t index = 0; index < n; ++index) {
    const std::size_t parent = nodes[index].parent_index;
    if (parent < n) {
      child_flat[child_write[parent]++] = static_cast<std::uint32_t>(index);
    }
  }

  g_syntax_json.clear();
  g_syntax_json.reserve(n * 192 + total_children * 28 + 16);
  g_syntax_json.push_back('[');
  for (std::size_t index = 0; index < n; ++index) {
    const auto& node = nodes[index];
    if (index > 0) g_syntax_json.push_back(',');
    g_syntax_json.append("{\"kind\":");
    append_json_string(g_syntax_json, fsusblog::wasm::markdown::syntax_kind_name(node.kind));
    g_syntax_json.append(",\"start\":");
    append_uint(g_syntax_json, node.start_offset);
    g_syntax_json.append(",\"end\":");
    append_uint(g_syntax_json, node.end_offset);
    g_syntax_json.append(",\"status\":");
    g_syntax_json.append(
      node.status == fsusblog::wasm::markdown::syntax_status::malformed
        ? "\"malformed\""
        : "\"valid\""
    );
    g_syntax_json.append(",\"diagnosticCode\":");
    if (node.diagnostic_code.empty()) {
      g_syntax_json.append("null");
    } else {
      append_json_string(g_syntax_json, node.diagnostic_code);
    }
    g_syntax_json.append(",\"contentRanges\":");
    append_json_ranges(g_syntax_json, node.content_ranges);
    g_syntax_json.append(",\"markerRanges\":");
    append_json_ranges(g_syntax_json, node.marker_ranges);
    if (!node.table_row_ranges.empty()) {
      g_syntax_json.append(",\"tableRows\":[");
      for (std::size_t row_index = 0; row_index < node.table_row_ranges.size(); ++row_index) {
        if (row_index > 0) g_syntax_json.push_back(',');
        const auto& row = node.table_row_ranges[row_index];
        g_syntax_json.append("{\"start\":");
        append_uint(g_syntax_json, row.start_offset);
        g_syntax_json.append(",\"end\":");
        append_uint(g_syntax_json, row.end_offset);
        g_syntax_json.append(",\"cells\":");
        append_json_ranges(g_syntax_json, node.table_cell_ranges[row_index]);
        g_syntax_json.push_back('}');
      }
      g_syntax_json.append("],\"tableSeparatorRow\":");
      append_uint(g_syntax_json, node.table_separator_row);
      g_syntax_json.append(",\"tableAlignments\":[");
      for (std::size_t ai = 0; ai < node.table_alignments.size(); ++ai) {
        if (ai > 0) g_syntax_json.push_back(',');
        append_json_string(g_syntax_json, table_alignment_name(node.table_alignments[ai]));
      }
      g_syntax_json.push_back(']');
    }
    if (node.parent_index < n) {
      const auto& parent = nodes[node.parent_index];
      g_syntax_json.append(",\"parentStart\":");
      append_uint(g_syntax_json, parent.start_offset);
      g_syntax_json.append(",\"parentEnd\":");
      append_uint(g_syntax_json, parent.end_offset);
    }
    g_syntax_json.append(",\"children\":[");
    const std::uint32_t c_begin = child_offsets[index];
    const std::uint32_t c_end = child_offsets[index + 1];
    for (std::uint32_t ci = c_begin; ci < c_end; ++ci) {
      if (ci > c_begin) g_syntax_json.push_back(',');
      const auto& child = nodes[child_flat[ci]];
      g_syntax_json.append("{\"start\":");
      append_uint(g_syntax_json, child.start_offset);
      g_syntax_json.append(",\"end\":");
      append_uint(g_syntax_json, child.end_offset);
      g_syntax_json.push_back('}');
    }
    g_syntax_json.append("]}");
  }
  g_syntax_json.push_back(']');
}

} // namespace

extern "C" {

void* markdown_syntax_alloc(int size) {
  return std::malloc(static_cast<std::size_t>(size));
}

void markdown_syntax_free(void* pointer) {
  std::free(pointer);
}

int markdown_syntax_collect(const char* source_ptr, int source_len) {
  if (source_ptr == nullptr || source_len < 0) {
    g_syntax_json = "[]";
    g_syntax_tape.clear();
    g_last_nodes.clear();
    g_syntax_json_built = true;
    return 0;
  }

  const std::string_view raw(source_ptr, static_cast<std::size_t>(source_len));
  const bool has_bom = raw.size() >= 3 &&
    static_cast<unsigned char>(raw[0]) == 0xEF &&
    static_cast<unsigned char>(raw[1]) == 0xBB &&
    static_cast<unsigned char>(raw[2]) == 0xBF;
  const bool needs_norm = has_bom || raw.find('\r') != std::string_view::npos;
  std::string normalized_storage;
  std::string_view normalized = raw;
  if (needs_norm) {
    normalized_storage = fsusblog::wasm::markdown::normalize_source(raw);
    normalized = normalized_storage;
  }

  g_last_nodes = fsusblog::wasm::markdown::collect_syntax_nodes(normalized);
  g_syntax_json_built = false;

  const auto& nodes = g_last_nodes;
  const std::size_t n = nodes.size();

  // Flat CSR children list (reusable scratch buffers)
  static thread_local std::vector<std::uint32_t> child_counts;
  static thread_local std::vector<std::uint32_t> child_offsets;
  static thread_local std::vector<std::uint32_t> child_write;
  static thread_local std::vector<std::uint32_t> child_flat;
  child_counts.assign(n, 0);
  std::uint32_t total_children = 0;
  for (std::size_t index = 0; index < n; ++index) {
    const std::size_t parent = nodes[index].parent_index;
    if (parent < n) {
      ++child_counts[parent];
      ++total_children;
    }
  }
  child_offsets.resize(n + 1);
  child_offsets[0] = 0;
  for (std::size_t i = 0; i < n; ++i) {
    child_offsets[i + 1] = child_offsets[i] + child_counts[i];
  }
  child_write.assign(child_offsets.begin(), child_offsets.end());
  child_flat.resize(total_children);
  for (std::size_t index = 0; index < n; ++index) {
    const std::size_t parent = nodes[index].parent_index;
    if (parent < n) {
      child_flat[child_write[parent]++] = static_cast<std::uint32_t>(index);
    }
  }

  // Encode compact binary uint32 tape (eliminates JSON serialization & JSON.parse!)
  // Layout: [nodeCount, ...perNode]
  // Per node:
  //   kind, start, end, status, diagId, hasParent, parentStart, parentEnd,
  //   contentCount, (start, end)*,
  //   markerCount, (start, end)*,
  //   childCount, (start, end)*,
  //   tableRowCount,
  //   [if tableRowCount > 0: tableSepRow, alignCount, align*, (rowStart, rowEnd, cellCount, (cStart, cEnd)*)*]
  g_syntax_tape.clear();
  g_syntax_tape.reserve(1 + n * 16 + total_children * 2);
  g_syntax_tape.push_back(static_cast<std::uint32_t>(n));

  for (std::size_t index = 0; index < n; ++index) {
    const auto& node = nodes[index];
    g_syntax_tape.push_back(static_cast<std::uint32_t>(node.kind));
    g_syntax_tape.push_back(static_cast<std::uint32_t>(node.start_offset));
    g_syntax_tape.push_back(static_cast<std::uint32_t>(node.end_offset));
    g_syntax_tape.push_back(node.status == fsusblog::wasm::markdown::syntax_status::malformed ? 1u : 0u);
    g_syntax_tape.push_back(diagnostic_code_to_id(node.diagnostic_code));
    if (node.parent_index < n) {
      g_syntax_tape.push_back(1u);
      g_syntax_tape.push_back(static_cast<std::uint32_t>(nodes[node.parent_index].start_offset));
      g_syntax_tape.push_back(static_cast<std::uint32_t>(nodes[node.parent_index].end_offset));
    } else {
      g_syntax_tape.push_back(0u);
      g_syntax_tape.push_back(0u);
      g_syntax_tape.push_back(0u);
    }

    g_syntax_tape.push_back(static_cast<std::uint32_t>(node.content_ranges.size()));
    for (const auto& r : node.content_ranges) {
      g_syntax_tape.push_back(static_cast<std::uint32_t>(r.start_offset));
      g_syntax_tape.push_back(static_cast<std::uint32_t>(r.end_offset));
    }

    g_syntax_tape.push_back(static_cast<std::uint32_t>(node.marker_ranges.size()));
    for (const auto& r : node.marker_ranges) {
      g_syntax_tape.push_back(static_cast<std::uint32_t>(r.start_offset));
      g_syntax_tape.push_back(static_cast<std::uint32_t>(r.end_offset));
    }

    const std::uint32_t c_begin = child_offsets[index];
    const std::uint32_t c_end = child_offsets[index + 1];
    g_syntax_tape.push_back(c_end - c_begin);
    for (std::uint32_t ci = c_begin; ci < c_end; ++ci) {
      const auto& child = nodes[child_flat[ci]];
      g_syntax_tape.push_back(static_cast<std::uint32_t>(child.start_offset));
      g_syntax_tape.push_back(static_cast<std::uint32_t>(child.end_offset));
    }

    const std::size_t row_count = node.table_row_ranges.size();
    g_syntax_tape.push_back(static_cast<std::uint32_t>(row_count));
    if (row_count > 0) {
      g_syntax_tape.push_back(static_cast<std::uint32_t>(node.table_separator_row));
      g_syntax_tape.push_back(static_cast<std::uint32_t>(node.table_alignments.size()));
      for (const auto al : node.table_alignments) {
        g_syntax_tape.push_back(static_cast<std::uint32_t>(al));
      }
      for (std::size_t ri = 0; ri < row_count; ++ri) {
        const auto& row = node.table_row_ranges[ri];
        g_syntax_tape.push_back(static_cast<std::uint32_t>(row.start_offset));
        g_syntax_tape.push_back(static_cast<std::uint32_t>(row.end_offset));
        const auto& cells = node.table_cell_ranges[ri];
        g_syntax_tape.push_back(static_cast<std::uint32_t>(cells.size()));
        for (const auto& cell : cells) {
          g_syntax_tape.push_back(static_cast<std::uint32_t>(cell.start_offset));
          g_syntax_tape.push_back(static_cast<std::uint32_t>(cell.end_offset));
        }
      }
    }
  }

  return 1;
}

const std::uint32_t* markdown_syntax_tape_ptr() {
  return g_syntax_tape.empty() ? nullptr : g_syntax_tape.data();
}

int markdown_syntax_tape_len() {
  return static_cast<int>(g_syntax_tape.size());
}

const char* markdown_syntax_kinds_json_ptr() {
  if (g_syntax_kinds_json.empty()) {
    g_syntax_kinds_json.reserve(256);
    g_syntax_kinds_json.push_back('[');
    for (
      std::uint8_t value = 0;
      value < static_cast<std::uint8_t>(fsusblog::wasm::markdown::syntax_kind::count);
      ++value
    ) {
      if (value > 0) {
        g_syntax_kinds_json.push_back(',');
      }
      append_json_string(
        g_syntax_kinds_json,
        fsusblog::wasm::markdown::syntax_kind_name(
          static_cast<fsusblog::wasm::markdown::syntax_kind>(value)
        )
      );
    }
    g_syntax_kinds_json.push_back(']');
  }
  return g_syntax_kinds_json.c_str();
}

int markdown_syntax_kinds_json_len() {
  markdown_syntax_kinds_json_ptr();
  return static_cast<int>(g_syntax_kinds_json.size());
}

const char* markdown_syntax_json_ptr() {
  ensure_syntax_json_built();
  return g_syntax_json.c_str();
}

int markdown_syntax_json_len() {
  ensure_syntax_json_built();
  return static_cast<int>(g_syntax_json.size());
}

int markdown_anchor_owners_collect(const char* source_ptr, int source_len) {
  if (source_ptr == nullptr || source_len < 0) {
    g_anchor_owners_rows.clear();
    return -1;
  }
  const auto owners = fsusblog::wasm::markdown::collect_anchor_owner_blocks(
    std::string_view(source_ptr, static_cast<std::size_t>(source_len)));
  g_anchor_owners_rows.clear();
  g_anchor_owners_rows.reserve(owners.size() * 3);
  for (const auto& owner : owners) {
    g_anchor_owners_rows.push_back(static_cast<std::uint32_t>(owner.kind));
    g_anchor_owners_rows.push_back(static_cast<std::uint32_t>(owner.range.start_offset));
    g_anchor_owners_rows.push_back(static_cast<std::uint32_t>(owner.range.end_offset));
  }
  return static_cast<int>(owners.size());
}

const std::uint32_t* markdown_anchor_owners_ptr() {
  return g_anchor_owners_rows.empty() ? nullptr : g_anchor_owners_rows.data();
}

int markdown_anchor_owners_len() {
  return static_cast<int>(g_anchor_owners_rows.size());
}

}
