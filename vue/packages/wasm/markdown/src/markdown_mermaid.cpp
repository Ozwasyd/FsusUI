#include "markdown_mermaid.hpp"
#include "markdown_contract.hpp"

#include <algorithm>
#include <charconv>
#include <cstdint>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace fsusblog::wasm::markdown::mermaid {
namespace {

constexpr std::string_view kMermaidPlaceholderClass = "markdown-renderer__mermaid";
constexpr std::string_view kPlaceholderTitleClass = "markdown-renderer__placeholder-title";
constexpr std::string_view kCodeClass = "shiki";
constexpr std::string_view kRenderedMarker = "data-mermaid-rendered=\"true\"";

[[gnu::always_inline]] inline bool is_ascii_space(char ch) noexcept {
  return ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\f' || ch == '\v';
}

[[gnu::always_inline]] inline unsigned char ascii_lower(char ch) noexcept {
  const unsigned char u = static_cast<unsigned char>(ch);
  return (u >= 'A' && u <= 'Z') ? static_cast<unsigned char>(u + 32u) : u;
}

[[gnu::always_inline]] inline void append_int(std::string& out, int value) {
  char buf[16];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
  }
}

[[gnu::always_inline]] inline void append_size(std::string& out, std::size_t value) {
  char buf[24];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
  }
}

struct node_spec final {
  std::string_view key;
  std::string_view label;
  bool has_explicit_label{ false };
};

struct edge_spec final {
  std::size_t from_idx{ 0 };
  std::size_t to_idx{ 0 };
};

struct node_layout final {
  int x{ 0 };
  int y{ 0 };
  int width{ 0 };
  int height{ 0 };
  int center_x{ 0 };
  int center_y{ 0 };
};

enum class graph_direction : std::uint8_t {
  top_down = 0,
  left_right = 1
};

struct graph_spec final {
  graph_direction direction{ graph_direction::top_down };
  std::vector<node_spec> nodes;
  std::vector<edge_spec> edges;
};

[[nodiscard]] std::string_view trim_view(std::string_view input) noexcept {
  std::size_t start = 0;
  while (start < input.size() && is_ascii_space(input[start])) {
    ++start;
  }
  std::size_t end = input.size();
  while (end > start && is_ascii_space(input[end - 1])) {
    --end;
  }
  return input.substr(start, end - start);
}

[[nodiscard]] bool starts_with_case_insensitive(std::string_view input, std::string_view prefix) noexcept {
  if (input.size() < prefix.size()) {
    return false;
  }
  for (std::size_t i = 0; i < prefix.size(); ++i) {
    if (ascii_lower(input[i]) != ascii_lower(prefix[i])) {
      return false;
    }
  }
  return true;
}

[[nodiscard]] std::string render_placeholder(std::string_view source) {
  std::string out;
  out.reserve(source.size() + 256);
  out.append("<figure class=\"");
  out.append(kMermaidPlaceholderClass);
  out.append("\" data-mermaid-placeholder=\"true\"><figcaption class=\"");
  out.append(kPlaceholderTitleClass);
  out.append("\">Mermaid 图表将在交互层激活</figcaption><pre class=\"");
  out.append(kCodeClass);
  out.append("\"><code class=\"language-mermaid\">");
  append_escaped_html(out, source);
  out.append("</code></pre></figure>");
  return out;
}

struct parsed_node_token final {
  std::string_view key;
  std::string_view label;
  bool has_explicit_label{ false };
};

[[nodiscard]] parsed_node_token parse_node_token(std::string_view token) noexcept {
  const std::string_view trimmed = trim_view(token);
  if (trimmed.empty()) {
    return {};
  }

  const std::size_t bracket_open = trimmed.find('[');
  const std::size_t bracket_close = trimmed.rfind(']');
  if (bracket_open != std::string_view::npos && bracket_close != std::string_view::npos && bracket_close > bracket_open) {
    const std::string_view key = trim_view(trimmed.substr(0, bracket_open));
    const std::string_view label = trim_view(trimmed.substr(bracket_open + 1, bracket_close - bracket_open - 1));
    return {
      .key = key.empty() ? label : key,
      .label = label.empty() ? key : label,
      .has_explicit_label = true
    };
  }

  const std::size_t paren_open = trimmed.find('(');
  const std::size_t paren_close = trimmed.rfind(')');
  if (paren_open != std::string_view::npos && paren_close != std::string_view::npos && paren_close > paren_open) {
    const std::string_view key = trim_view(trimmed.substr(0, paren_open));
    std::string_view label = trim_view(trimmed.substr(paren_open + 1, paren_close - paren_open - 1));
    if (label.size() >= 2 && label.front() == '"' && label.back() == '"') {
      label = label.substr(1, label.size() - 2);
    }
    return {
      .key = key.empty() ? label : key,
      .label = label.empty() ? key : label,
      .has_explicit_label = true
    };
  }

  return {
    .key = trimmed,
    .label = trimmed,
    .has_explicit_label = false
  };
}

[[nodiscard]] bool parse_header(std::string_view header, graph_direction& direction) noexcept {
  const std::string_view trimmed = trim_view(header);
  std::string_view remainder;
  if (starts_with_case_insensitive(trimmed, "graph")) {
    remainder = trim_view(trimmed.substr(5));
  } else if (starts_with_case_insensitive(trimmed, "flowchart")) {
    remainder = trim_view(trimmed.substr(9));
  } else {
    return false;
  }

  if (remainder == "LR" || remainder == "RL") {
    direction = graph_direction::left_right;
  } else {
    direction = graph_direction::top_down;
  }
  return true;
}

[[nodiscard]] int estimate_node_width(std::string_view label) noexcept {
  constexpr int kMinNodeWidth = 148;
  constexpr int kMaxNodeWidth = 320;
  constexpr int kHorizontalPadding = 32;
  constexpr int kGlyphWidth = 8;

  const std::size_t safe_length = std::min<std::size_t>(label.size(), 256);
  const int estimated = static_cast<int>(safe_length) * kGlyphWidth + kHorizontalPadding;
  return std::clamp(estimated, kMinNodeWidth, kMaxNodeWidth);
}

[[nodiscard]] bool parse_graph(std::string_view source, graph_spec& graph) {
  std::vector<std::string_view> statements;
  statements.reserve(16);
  std::size_t stmt_start = 0;
  for (std::size_t i = 0; i <= source.size(); ++i) {
    if (i == source.size() || source[i] == ';' || source[i] == '\n') {
      const std::string_view trimmed = trim_view(source.substr(stmt_start, i - stmt_start));
      if (!trimmed.empty()) {
        statements.push_back(trimmed);
      }
      stmt_start = i + 1;
    }
  }

  if (statements.empty()) {
    return false;
  }

  if (!parse_header(statements.front(), graph.direction)) {
    return false;
  }

  graph.nodes.reserve(statements.size() * 2);
  graph.edges.reserve(statements.size());

  // Reusable flat open-addressed lookup table (eliminates per-node std::unordered_map mallocs)
  struct flat_slot {
    std::string_view key;
    std::size_t index{0};
    std::uint32_t hash{0};
    std::uint32_t epoch{0};
  };
  static thread_local std::vector<flat_slot> slot_table;
  static thread_local std::uint32_t table_epoch = 0;
  std::size_t desired_cap = 32;
  const std::size_t min_cap = statements.size() * 4 + 16;
  while (desired_cap < min_cap) desired_cap <<= 1;
  if (slot_table.size() < desired_cap) {
    slot_table.assign(desired_cap, flat_slot{});
    table_epoch = 1;
  } else {
    ++table_epoch;
    if (table_epoch == 0) {
      std::fill(slot_table.begin(), slot_table.end(), flat_slot{});
      table_epoch = 1;
    }
  }
  const std::size_t slot_mask = slot_table.size() - 1;
  const std::uint32_t cur_epoch = table_epoch;

  auto hash_sv = [](std::string_view sv) noexcept -> std::uint32_t {
    std::uint32_t h = 0x811c9dc5u;
    for (const char ch : sv) {
      h ^= static_cast<unsigned char>(ch);
      h *= 0x01000193u;
    }
    return h;
  };

  auto ensure_node = [&](const parsed_node_token& parsed, std::size_t& out_idx) -> bool {
    if (parsed.key.empty()) {
      return false;
    }
    const std::uint32_t h = hash_sv(parsed.key);
    std::size_t pos = h & slot_mask;
    while (true) {
      auto& slot = slot_table[pos];
      if (slot.epoch != cur_epoch) {
        out_idx = graph.nodes.size();
        slot.key = parsed.key;
        slot.index = out_idx;
        slot.hash = h;
        slot.epoch = cur_epoch;
        graph.nodes.push_back({
          .key = parsed.key,
          .label = parsed.label.empty() ? parsed.key : parsed.label,
          .has_explicit_label = parsed.has_explicit_label
        });
        return true;
      }
      if (slot.hash == h && slot.key == parsed.key) {
        out_idx = slot.index;
        if (parsed.has_explicit_label || !graph.nodes[out_idx].has_explicit_label) {
          graph.nodes[out_idx].label = parsed.label.empty() ? parsed.key : parsed.label;
          graph.nodes[out_idx].has_explicit_label = parsed.has_explicit_label;
        }
        return true;
      }
      pos = (pos + 1) & slot_mask;
    }
  };

  for (std::size_t index = 1; index < statements.size(); ++index) {
    const std::string_view statement = statements[index];
    const std::size_t first_edge = statement.find("-->");
    if (first_edge == std::string_view::npos) {
      std::size_t idx = 0;
      if (!ensure_node(parse_node_token(statement), idx)) {
        return false;
      }
      continue;
    }

    std::size_t prev_idx = 0;
    if (!ensure_node(parse_node_token(statement.substr(0, first_edge)), prev_idx)) {
      return false;
    }

    std::size_t cursor = first_edge;
    while (cursor != std::string_view::npos) {
      const std::size_t next_token_start = cursor + 3;
      const std::size_t next_edge = statement.find("-->", next_token_start);
      const std::string_view next_token = next_edge == std::string_view::npos
        ? statement.substr(next_token_start)
        : statement.substr(next_token_start, next_edge - next_token_start);

      std::size_t next_idx = 0;
      if (!ensure_node(parse_node_token(next_token), next_idx)) {
        return false;
      }
      graph.edges.push_back({ prev_idx, next_idx });
      prev_idx = next_idx;
      cursor = next_edge;
    }
  }

  return !graph.nodes.empty();
}

void format_marker_id(std::string& id, std::string_view source, std::size_t diagram_index) {
  std::uint32_t hash = 2166136261u;
  for (const unsigned char ch : source) {
    hash ^= static_cast<std::uint32_t>(ch);
    hash *= 16777619u;
  }
  constexpr char kHex[] = "0123456789abcdef";
  id.reserve(36);
  id.append("mermaid-arrow-");
  for (int shift = 28; shift >= 0; shift -= 4) {
    id.push_back(kHex[(hash >> shift) & 0x0fu]);
  }
  id.push_back('-');
  append_size(id, diagram_index);
}

[[nodiscard]] std::string render_svg(const graph_spec& graph, std::string_view marker_id) {
  constexpr int node_height = 56;
  constexpr int horizontal_gap = 52;
  constexpr int vertical_gap = 48;
  constexpr int padding = 24;

  const std::size_t count = graph.nodes.size();
  const bool horizontal = graph.direction == graph_direction::left_right;
  std::vector<node_layout> node_boxes(count);
  int width = padding * 2;
  int height = padding * 2;
  int cursor_x = padding;

  for (std::size_t index = 0; index < count; ++index) {
    const int node_width = estimate_node_width(graph.nodes[index].label);
    const int x = horizontal ? cursor_x : padding;
    if (horizontal) {
      cursor_x += node_width + horizontal_gap;
    }
    const int y = horizontal ? padding : padding + static_cast<int>(index) * (node_height + vertical_gap);
    node_boxes[index] = {
      .x = x,
      .y = y,
      .width = node_width,
      .height = node_height,
      .center_x = x + node_width / 2,
      .center_y = y + node_height / 2
    };
    width = std::max(width, x + node_width + padding);
    height = std::max(height, y + node_height + padding);
  }

  std::string out;
  out.reserve(512 + count * 256 + graph.edges.size() * 140);
  out.append("<figure class=\"");
  out.append(kMermaidPlaceholderClass);
  out.append("\" ");
  out.append(kRenderedMarker);
  out.append(" data-mermaid-width=\"");
  append_int(out, width);
  out.append("\" data-mermaid-height=\"");
  append_int(out, height);
  out.append("\"><svg class=\"mermaid\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 ");
  append_int(out, width);
  out.push_back(' ');
  append_int(out, height);
  out.append("\" width=\"");
  append_int(out, width);
  out.append("\" height=\"");
  append_int(out, height);
  out.append("\" preserveAspectRatio=\"xMidYMid meet\" role=\"img\" aria-label=\"Mermaid diagram\"><defs><marker id=\"");
  out.append(marker_id);
  out.append("\" viewBox=\"0 0 10 10\" refX=\"9\" refY=\"5\" markerWidth=\"7\" markerHeight=\"7\" orient=\"auto-start-reverse\"><path class=\"mermaid-arrow\" d=\"M 0 0 L 10 5 L 0 10 z\" fill=\"var(--fsus-color-text-quiet, #71717a)\" /></marker></defs>");

  for (const auto& edge : graph.edges) {
    if (edge.from_idx >= count || edge.to_idx >= count) {
      continue;
    }
    const node_layout& from = node_boxes[edge.from_idx];
    const node_layout& to = node_boxes[edge.to_idx];
    const int x1 = horizontal ? from.x + from.width : from.center_x;
    const int y1 = horizontal ? from.center_y : from.y + from.height;
    const int x2 = horizontal ? to.x : to.center_x;
    const int y2 = horizontal ? to.center_y : to.y;

    out.append("<line class=\"mermaid-edge\" x1=\"");
    append_int(out, x1);
    out.append("\" y1=\"");
    append_int(out, y1);
    out.append("\" x2=\"");
    append_int(out, x2);
    out.append("\" y2=\"");
    append_int(out, y2);
    out.append("\" stroke=\"var(--fsus-color-text-quiet, #71717a)\" stroke-width=\"2\" marker-end=\"url(#");
    out.append(marker_id);
    out.append(")\" />");
  }

  for (std::size_t index = 0; index < count; ++index) {
    const node_layout& box = node_boxes[index];
    out.append("<rect class=\"mermaid-node\" x=\"");
    append_int(out, box.x);
    out.append("\" y=\"");
    append_int(out, box.y);
    out.append("\" width=\"");
    append_int(out, box.width);
    out.append("\" height=\"");
    append_int(out, box.height);
    out.append("\" rx=\"16\" fill=\"var(--fsus-color-surface-overlay, #ffffff)\" stroke=\"var(--fsus-color-border-subtle, #e4e4e7)\" stroke-width=\"1.5\" /><text class=\"mermaid-label\" x=\"");
    append_int(out, box.center_x);
    out.append("\" y=\"");
    append_int(out, box.center_y);
    out.append("\" text-anchor=\"middle\" dominant-baseline=\"middle\" fill=\"var(--fsus-color-text-primary, #0f0f11)\" font-size=\"14\" font-family=\"Google Sans, Noto Sans SC, system-ui, sans-serif\">");
    append_escaped_html(out, graph.nodes[index].label);
    out.append("</text>");
  }

  out.append("</svg></figure>");
  return out;
}

} // namespace

std::string render_block(std::string_view source, std::size_t diagram_index) {
  graph_spec graph;
  if (!parse_graph(source, graph) || graph.edges.empty()) {
    return render_placeholder(source);
  }

  std::string marker_id;
  format_marker_id(marker_id, source, diagram_index);
  return render_svg(graph, marker_id);
}

} // namespace fsusblog::wasm::markdown::mermaid
