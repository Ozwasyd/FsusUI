#include "markdown_latex.hpp"
#include "markdown_contract.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace fsusblog::wasm::markdown::latex {
namespace {

constexpr std::string_view kLatexPlaceholderClass = "markdown-renderer__latex";
constexpr std::string_view kPlaceholderTitleClass = "markdown-renderer__placeholder-title";
constexpr std::string_view kCodeClass = "shiki";

[[gnu::always_inline]] inline bool is_ascii_alpha(char ch) noexcept {
  const unsigned char u = static_cast<unsigned char>(ch) | 0x20u;
  return u >= 'a' && u <= 'z';
}

[[gnu::always_inline]] inline bool is_ascii_digit(char ch) noexcept {
  return static_cast<unsigned char>(ch - '0') <= 9u;
}

[[gnu::always_inline]] inline bool is_ascii_space(char ch) noexcept {
  return ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\f' || ch == '\v';
}

struct symbol_entry {
  std::string_view key;
  std::string_view value;
};

constexpr std::array<symbol_entry, 9> kGreekSymbols = {{
  { "alpha", "α" },
  { "beta", "β" },
  { "gamma", "γ" },
  { "lambda", "λ" },
  { "mu", "μ" },
  { "phi", "φ" },
  { "pi", "π" },
  { "sigma", "σ" },
  { "theta", "θ" },
}};

constexpr std::array<symbol_entry, 20> kCommandOperators = {{
  { "approx", "&#x2248;" },
  { "cdot", "&#x22C5;" },
  { "div", "&#x00F7;" },
  { "ge", "&#x2265;" },
  { "geq", "&#x2265;" },
  { "infty", "&#x221E;" },
  { "int", "&#x222B;" },
  { "le", "&#x2264;" },
  { "leftarrow", "&#x2190;" },
  { "leftrightarrow", "&#x2194;" },
  { "leq", "&#x2264;" },
  { "mp", "&#x2213;" },
  { "ne", "&#x2260;" },
  { "neq", "&#x2260;" },
  { "pm", "&#x00B1;" },
  { "prod", "&#x220F;" },
  { "rightarrow", "&#x2192;" },
  { "sum", "&#x2211;" },
  { "times", "&#x00D7;" },
  { "to", "&#x2192;" },
}};

constexpr std::array<std::string_view, 12> kFunctionNames = {{
  "cos", "cot", "csc", "exp", "lim", "ln",
  "log", "max", "min", "sec", "sin", "tan",
}};

template <std::size_t N>
[[nodiscard]] std::string_view lookup_symbol(
  const std::array<symbol_entry, N>& table,
  std::string_view key
) noexcept {
  std::size_t lo = 0;
  std::size_t hi = N;
  while (lo < hi) {
    const std::size_t mid = lo + ((hi - lo) >> 1);
    const int cmp = table[mid].key.compare(key);
    if (cmp == 0) return table[mid].value;
    if (cmp < 0) lo = mid + 1;
    else hi = mid;
  }
  return {};
}

[[nodiscard]] bool is_function_name(std::string_view key) noexcept {
  std::size_t lo = 0;
  std::size_t hi = kFunctionNames.size();
  while (lo < hi) {
    const std::size_t mid = lo + ((hi - lo) >> 1);
    const int cmp = kFunctionNames[mid].compare(key);
    if (cmp == 0) return true;
    if (cmp < 0) lo = mid + 1;
    else hi = mid;
  }
  return false;
}

enum class token_kind : std::uint8_t {
  identifier = 0,
  number = 1,
  command = 2,
  op = 3,
  lbrace = 4,
  rbrace = 5,
  lparen = 6,
  rparen = 7,
  underscore = 8,
  caret = 9,
  end = 10,
  invalid = 11
};

struct token final {
  token_kind kind{ token_kind::end };
  std::string_view text;
};

class tokenizer final {
public:
  explicit tokenizer(std::string_view source) noexcept
    : source_(source) {}

  [[nodiscard]] token next() noexcept {
    while (index_ < source_.size() && is_ascii_space(source_[index_])) {
      ++index_;
    }
    if (index_ >= source_.size()) {
      return { token_kind::end, {} };
    }

    const char ch = source_[index_];
    if (is_ascii_alpha(ch)) {
      const std::size_t start = index_;
      while (index_ < source_.size() && is_ascii_alpha(source_[index_])) {
        ++index_;
      }
      return { token_kind::identifier, source_.substr(start, index_ - start) };
    }
    if (is_ascii_digit(ch)) {
      const std::size_t start = index_;
      while (index_ < source_.size() && (is_ascii_digit(source_[index_]) || source_[index_] == '.')) {
        ++index_;
      }
      return { token_kind::number, source_.substr(start, index_ - start) };
    }
    if (ch == '\\') {
      ++index_;
      if (index_ >= source_.size()) {
        return { token_kind::invalid, {} };
      }
      const std::size_t start = index_;
      while (index_ < source_.size() && is_ascii_alpha(source_[index_])) {
        ++index_;
      }
      if (start == index_) {
        const char sym = source_[index_++];
        if (sym == ',' || sym == ':' || sym == ';' || sym == '!' || sym == ' ') {
          return { token_kind::command, source_.substr(start, 1) };
        }
        return { token_kind::invalid, {} };
      }
      return { token_kind::command, source_.substr(start, index_ - start) };
    }

    const std::string_view single = source_.substr(index_, 1);
    ++index_;
    switch (ch) {
      case '{': return { token_kind::lbrace, single };
      case '}': return { token_kind::rbrace, single };
      case '(': return { token_kind::lparen, single };
      case ')': return { token_kind::rparen, single };
      case '_': return { token_kind::underscore, single };
      case '^': return { token_kind::caret, single };
      case '+':
      case '-':
      case '=':
      case '*':
      case '/':
      case '<':
      case '>':
      case ',':
      case ':':
      case ';':
      case '[':
      case ']':
      case '|':
        return { token_kind::op, single };
      default:
        return { token_kind::invalid, {} };
    }
  }

private:
  std::string_view source_;
  std::size_t index_{ 0 };
};

enum class ast_kind : std::uint8_t {
  mi_escaped = 0,
  mi_raw = 1,
  mn_escaped = 2,
  mo_escaped = 3,
  mo_raw = 4,
  mspace_raw = 5,
  row = 6,
  group = 7,
  paren = 8,
  frac = 9,
  sqrt = 10,
  msub = 11,
  msup = 12,
  msubsup = 13
};

struct ast_node final {
  ast_kind kind{ ast_kind::row };
  std::uint32_t a{ 0 };
  std::uint32_t b{ 0 };
  std::uint32_t c{ 0 };
  std::uint32_t next{ 0 };
  std::string_view text;
};

struct latex_frame final {
  std::uint32_t id;
  std::uint8_t close_tag; // 0 = visit node, else emit close tag
};

thread_local std::vector<ast_node> g_latex_nodes_scratch;
thread_local std::vector<latex_frame> g_latex_stack_scratch;

class parser final {
public:
  explicit parser(std::string_view source, std::string& out)
    : tokenizer_(source),
      current_(tokenizer_.next()),
      out_(out),
      nodes_(g_latex_nodes_scratch) {
    nodes_.clear();
    if (nodes_.capacity() > 4096 && source.size() < 512) {
      nodes_.shrink_to_fit();
    }
    const std::size_t needed = source.size() / 2 + 16;
    if (nodes_.capacity() < needed) {
      nodes_.reserve(needed);
    }
    // Index 0 is sentinel null node.
    nodes_.push_back({});
  }

  [[nodiscard]] bool parse_expression() {
    const std::uint32_t root = parse_row(token_kind::end);
    if (!ok_ || root == 0 || current_.kind != token_kind::end) {
      ok_ = false;
      return false;
    }
    serialize_iterative(root);
    return true;
  }

private:
  [[nodiscard]] std::uint32_t alloc_node(
    ast_kind kind,
    std::uint32_t a = 0,
    std::uint32_t b = 0,
    std::uint32_t c = 0,
    std::string_view text = {}
  ) {
    const std::uint32_t id = static_cast<std::uint32_t>(nodes_.size());
    nodes_.push_back({ kind, a, b, c, 0, text });
    return id;
  }

  static constexpr std::size_t kMaxParseDepth = 256;
  std::size_t parse_depth_ = 0;

  // Returns 0 if 0 parts emitted, single child id if 1 part, or row node id if >= 2 parts.
  std::uint32_t parse_row(token_kind stop_kind = token_kind::end) {
    if (parse_depth_ >= kMaxParseDepth) {
      ok_ = false;
      return 0;
    }
    ++parse_depth_;
    struct depth_pop {
      std::size_t& d;
      ~depth_pop() noexcept { --d; }
    } pop_guard{ parse_depth_ };
    std::uint32_t first = 0;
    std::uint32_t last = 0;
    std::uint32_t part_count = 0;

    while (ok_) {
      if (current_.kind == token_kind::end) {
        break;
      }
      if (stop_kind != token_kind::end && current_.kind == stop_kind) {
        break;
      }

      std::uint32_t child = 0;
      if (current_.kind == token_kind::op) {
        if (current_.text == "*") {
          child = alloc_node(ast_kind::mo_raw, 0, 0, 0, "&#x2217;");
        } else {
          child = alloc_node(ast_kind::mo_escaped, 0, 0, 0, current_.text);
        }
        advance();
      } else {
        child = parse_atom();
        if (!ok_ || child == 0) {
          break;
        }
      }

      if (first == 0) {
        first = child;
      } else {
        nodes_[last].next = child;
      }
      last = child;
      ++part_count;
    }

    if (!ok_ || part_count == 0) {
      return 0;
    }
    if (part_count == 1) {
      return first;
    }
    return alloc_node(ast_kind::row, first, part_count, 0);
  }

  std::uint32_t parse_primary() {
    switch (current_.kind) {
      case token_kind::identifier: {
        const std::string_view text = current_.text;
        advance();
        return alloc_node(ast_kind::mi_escaped, 0, 0, 0, text);
      }
      case token_kind::number: {
        const std::string_view text = current_.text;
        advance();
        return alloc_node(ast_kind::mn_escaped, 0, 0, 0, text);
      }
      case token_kind::lbrace:
        advance();
        return parse_group();
      case token_kind::lparen:
        advance();
        return parse_parenthesized();
      case token_kind::command:
        return parse_command();
      default:
        ok_ = false;
        return 0;
    }
  }

  std::uint32_t parse_atom() {
    const std::uint32_t base = parse_primary();
    if (!ok_ || base == 0) {
      return 0;
    }

    if (current_.kind != token_kind::underscore && current_.kind != token_kind::caret) {
      return base;
    }

    std::uint32_t sub = 0;
    std::uint32_t sup = 0;

    while (current_.kind == token_kind::underscore || current_.kind == token_kind::caret) {
      const token_kind script_kind = current_.kind;
      advance();
      const std::uint32_t val = (current_.kind == token_kind::lbrace)
        ? (advance(), parse_group())
        : parse_primary();
      if (!ok_ || val == 0) {
        ok_ = false;
        return 0;
      }
      if (script_kind == token_kind::underscore) {
        sub = val;
      } else {
        sup = val;
      }
    }

    if (sub != 0 && sup != 0) {
      return alloc_node(ast_kind::msubsup, base, sub, sup);
    }
    if (sub != 0) {
      return alloc_node(ast_kind::msub, base, sub, 0);
    }
    if (sup != 0) {
      return alloc_node(ast_kind::msup, base, sup, 0);
    }
    return base;
  }

  std::uint32_t parse_group() {
    const std::uint32_t inner = parse_row(token_kind::rbrace);
    if (!ok_ || current_.kind != token_kind::rbrace) {
      ok_ = false;
      return 0;
    }
    advance();
    return alloc_node(ast_kind::group, inner);
  }

  std::uint32_t parse_parenthesized() {
    const std::uint32_t inner = parse_row(token_kind::rparen);
    if (!ok_ || current_.kind != token_kind::rparen) {
      ok_ = false;
      return 0;
    }
    advance();
    return alloc_node(ast_kind::paren, inner);
  }

  std::uint32_t parse_command() {
    const std::string_view name = current_.text;
    advance();

    if (name == "frac") {
      if (current_.kind != token_kind::lbrace) {
        ok_ = false;
        return 0;
      }
      advance();
      const std::uint32_t num = parse_group();
      if (num == 0 || !ok_ || current_.kind != token_kind::lbrace) {
        ok_ = false;
        return 0;
      }
      advance();
      const std::uint32_t den = parse_group();
      if (den == 0 || !ok_) {
        return 0;
      }
      return alloc_node(ast_kind::frac, num, den);
    }

    if (name == "sqrt") {
      if (current_.kind != token_kind::lbrace) {
        ok_ = false;
        return 0;
      }
      advance();
      const std::uint32_t inner = parse_group();
      if (inner == 0 || !ok_) {
        return 0;
      }
      return alloc_node(ast_kind::sqrt, inner);
    }

    if (name.size() == 1) {
      switch (name[0]) {
        case ',': return alloc_node(ast_kind::mspace_raw, 0, 0, 0, "<mspace width=\"0.167em\"></mspace>");
        case ':': return alloc_node(ast_kind::mspace_raw, 0, 0, 0, "<mspace width=\"0.222em\"></mspace>");
        case ';': return alloc_node(ast_kind::mspace_raw, 0, 0, 0, "<mspace width=\"0.278em\"></mspace>");
        case '!': return alloc_node(ast_kind::mspace_raw, 0, 0, 0, "<mspace width=\"-0.167em\"></mspace>");
        case ' ': return alloc_node(ast_kind::mspace_raw, 0, 0, 0, "<mspace width=\"0.25em\"></mspace>");
        default: break;
      }
    }

    if (const std::string_view op = lookup_symbol(kCommandOperators, name); !op.empty()) {
      return alloc_node(ast_kind::mo_raw, 0, 0, 0, op);
    }

    if (const std::string_view greek = lookup_symbol(kGreekSymbols, name); !greek.empty()) {
      return alloc_node(ast_kind::mi_raw, 0, 0, 0, greek);
    }

    if (is_function_name(name)) {
      return alloc_node(ast_kind::mi_raw, 0, 0, 0, name);
    }

    ok_ = false;
    return 0;
  }

  void serialize_iterative(std::uint32_t root) {
    auto& stack = g_latex_stack_scratch;
    stack.clear();
    if (stack.capacity() < 64) {
      stack.reserve(64);
    }
    stack.push_back({ root, 0 });

    while (!stack.empty()) {
      const latex_frame f = stack.back();
      stack.pop_back();

      if (f.close_tag != 0) {
        switch (f.close_tag) {
          case 1: out_.append("</mrow>"); break;
          case 2: out_.append("<mo>)</mo></mrow>"); break;
          case 3: out_.append("</mfrac>"); break;
          case 4: out_.append("</msqrt>"); break;
          case 5: out_.append("</msub>"); break;
          case 6: out_.append("</msup>"); break;
          case 7: out_.append("</msubsup>"); break;
          default: break;
        }
        continue;
      }

      const ast_node& node = nodes_[f.id];
      switch (node.kind) {
        case ast_kind::mi_escaped:
          out_.append("<mi>");
          append_escaped_html(out_, node.text);
          out_.append("</mi>");
          break;
        case ast_kind::mi_raw:
          out_.append("<mi>");
          out_.append(node.text);
          out_.append("</mi>");
          break;
        case ast_kind::mn_escaped:
          out_.append("<mn>");
          append_escaped_html(out_, node.text);
          out_.append("</mn>");
          break;
        case ast_kind::mo_escaped:
          out_.append("<mo>");
          append_escaped_html(out_, node.text);
          out_.append("</mo>");
          break;
        case ast_kind::mo_raw:
          out_.append("<mo>");
          out_.append(node.text);
          out_.append("</mo>");
          break;
        case ast_kind::mspace_raw:
          out_.append(node.text);
          break;
        case ast_kind::row: {
          out_.append("<mrow>");
          stack.push_back({ 0, 1 });
          // Push children in reverse order using stack slice reversal (O(k), zero extra alloc)
          const std::size_t base_pos = stack.size();
          for (std::uint32_t cur = node.a; cur != 0; cur = nodes_[cur].next) {
            stack.push_back({ cur, 0 });
          }
          std::reverse(stack.begin() + static_cast<std::ptrdiff_t>(base_pos), stack.end());
          break;
        }
        case ast_kind::group:
          out_.append("<mrow>");
          stack.push_back({ 0, 1 });
          if (node.a != 0) {
            stack.push_back({ node.a, 0 });
          }
          break;
        case ast_kind::paren:
          out_.append("<mrow><mo>(</mo>");
          stack.push_back({ 0, 2 });
          if (node.a != 0) {
            stack.push_back({ node.a, 0 });
          }
          break;
        case ast_kind::frac:
          out_.append("<mfrac>");
          stack.push_back({ 0, 3 });
          stack.push_back({ node.b, 0 });
          stack.push_back({ node.a, 0 });
          break;
        case ast_kind::sqrt:
          out_.append("<msqrt>");
          stack.push_back({ 0, 4 });
          stack.push_back({ node.a, 0 });
          break;
        case ast_kind::msub:
          out_.append("<msub>");
          stack.push_back({ 0, 5 });
          stack.push_back({ node.b, 0 });
          stack.push_back({ node.a, 0 });
          break;
        case ast_kind::msup:
          out_.append("<msup>");
          stack.push_back({ 0, 6 });
          stack.push_back({ node.b, 0 });
          stack.push_back({ node.a, 0 });
          break;
        case ast_kind::msubsup:
          out_.append("<msubsup>");
          stack.push_back({ 0, 7 });
          stack.push_back({ node.c, 0 });
          stack.push_back({ node.b, 0 });
          stack.push_back({ node.a, 0 });
          break;
      }
    }
  }

  [[gnu::always_inline]] void advance() noexcept {
    current_ = tokenizer_.next();
  }

  tokenizer tokenizer_;
  token current_;
  std::string& out_;
  std::vector<ast_node>& nodes_;
  bool ok_{ true };
};

[[nodiscard]] std::string render_placeholder(std::string_view source, fragment_kind kind) {
  std::string out;
  out.reserve(source.size() + 192);

  if (kind == fragment_kind::inline_math) {
    out.append("<span class=\"");
    out.append(kLatexPlaceholderClass);
    out.append("\" data-latex-placeholder=\"true\"><span class=\"");
    out.append(kPlaceholderTitleClass);
    out.append("\">LaTeX 公式将在交互层激活</span><code class=\"language-latex\">");
    append_escaped_html(out, source);
    out.append("</code></span>");
    return out;
  }

  out.append("<div class=\"");
  out.append(kLatexPlaceholderClass);
  out.append("\" data-latex-placeholder=\"true\"><p class=\"");
  out.append(kPlaceholderTitleClass);
  out.append("\">LaTeX 公式将在交互层激活</p><pre class=\"");
  out.append(kCodeClass);
  out.append("\"><code class=\"language-latex\">");
  append_escaped_html(out, source);
  out.append("</code></pre></div>");
  return out;
}

} // namespace

std::string render_fragment(const render_input& input) {
  std::string out;
  out.reserve(input.source.size() * 3 + 160);
  if (input.kind == fragment_kind::inline_math) {
    out.append("<span class=\"");
    out.append(kLatexPlaceholderClass);
    out.append("\" data-latex-rendered=\"mathml\"><math xmlns=\"http://www.w3.org/1998/Math/MathML\">");
  } else {
    out.append("<div class=\"");
    out.append(kLatexPlaceholderClass);
    out.append("\" data-latex-rendered=\"mathml\"><math xmlns=\"http://www.w3.org/1998/Math/MathML\" display=\"block\">");
  }

  parser math_parser(input.source, out);
  if (math_parser.parse_expression()) {
    out.append(input.kind == fragment_kind::inline_math ? "</math></span>" : "</math></div>");
    return out;
  }
  return render_placeholder(input.source, input.kind);
}

} // namespace fsusblog::wasm::markdown::latex
