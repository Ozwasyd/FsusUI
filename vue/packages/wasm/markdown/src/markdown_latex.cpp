#include "markdown_latex.hpp"
#include "markdown_contract.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <utility>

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

class parser final {
public:
  explicit parser(std::string_view source, std::string& out) noexcept
    : tokenizer_(source),
      current_(tokenizer_.next()),
      out_(out) {}

  [[nodiscard]] bool parse_expression() {
    const std::size_t start_len = out_.size();
    const bool has_content = parse_row(token_kind::end);
    if (!ok_ || !has_content || current_.kind != token_kind::end) {
      ok_ = false;
      out_.resize(start_len);
      return false;
    }
    return true;
  }

private:
  // Appends row into out_; returns true if >= 1 part was emitted.
  bool parse_row(token_kind stop_kind = token_kind::end) {
    const std::size_t row_start = out_.size();
    std::size_t part_count = 0;

    while (ok_) {
      if (current_.kind == token_kind::end) {
        break;
      }
      if (stop_kind != token_kind::end && current_.kind == stop_kind) {
        break;
      }

      if (part_count == 1) {
        // Insert <mrow> before the first emitted part only when >= 2 parts exist
        out_.insert(row_start, "<mrow>");
      }

      if (current_.kind == token_kind::op) {
        if (current_.text == "*") {
          out_.append("<mo>&#x2217;</mo>");
        } else {
          out_.append("<mo>");
          append_escaped_html(out_, current_.text);
          out_.append("</mo>");
        }
        advance();
        ++part_count;
        continue;
      }

      const std::size_t atom_start = out_.size();
      if (!parse_atom() || !ok_ || out_.size() == atom_start) {
        break;
      }
      ++part_count;
    }

    if (!ok_ || part_count == 0) {
      out_.resize(row_start);
      return false;
    }

    if (part_count > 1) {
      out_.append("</mrow>");
    }
    return true;
  }

  bool parse_primary() {
    switch (current_.kind) {
      case token_kind::identifier:
        out_.append("<mi>");
        append_escaped_html(out_, current_.text);
        out_.append("</mi>");
        advance();
        return true;
      case token_kind::number:
        out_.append("<mn>");
        append_escaped_html(out_, current_.text);
        out_.append("</mn>");
        advance();
        return true;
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
        return false;
    }
  }

  bool parse_atom() {
    const std::size_t base_start = out_.size();
    if (!parse_primary() || !ok_ || out_.size() == base_start) {
      return false;
    }

    if (current_.kind != token_kind::underscore && current_.kind != token_kind::caret) {
      return true;
    }

    // Handle sub/superscripts
    std::string sub_buf;
    std::string sup_buf;
    bool has_sub = false;
    bool has_sup = false;

    while (current_.kind == token_kind::underscore || current_.kind == token_kind::caret) {
      const token_kind script_kind = current_.kind;
      advance();
      const std::size_t val_start = out_.size();
      const bool parsed = (current_.kind == token_kind::lbrace)
        ? (advance(), parse_group())
        : parse_primary();
      if (!ok_ || !parsed || out_.size() == val_start) {
        ok_ = false;
        return false;
      }
      if (script_kind == token_kind::underscore) {
        sub_buf.assign(out_.data() + val_start, out_.size() - val_start);
        has_sub = true;
      } else {
        sup_buf.assign(out_.data() + val_start, out_.size() - val_start);
        has_sup = true;
      }
      out_.resize(val_start);
    }

    if (has_sub && has_sup) {
      out_.insert(base_start, "<msubsup>");
      out_.append(sub_buf);
      out_.append(sup_buf);
      out_.append("</msubsup>");
    } else if (has_sub) {
      out_.insert(base_start, "<msub>");
      out_.append(sub_buf);
      out_.append("</msub>");
    } else if (has_sup) {
      out_.insert(base_start, "<msup>");
      out_.append(sup_buf);
      out_.append("</msup>");
    }
    return true;
  }

  bool parse_group() {
    out_.append("<mrow>");
    parse_row(token_kind::rbrace);
    if (!ok_ || current_.kind != token_kind::rbrace) {
      ok_ = false;
      return false;
    }
    advance();
    out_.append("</mrow>");
    return true;
  }

  bool parse_parenthesized() {
    out_.append("<mrow><mo>(</mo>");
    parse_row(token_kind::rparen);
    if (!ok_ || current_.kind != token_kind::rparen) {
      ok_ = false;
      return false;
    }
    advance();
    out_.append("<mo>)</mo></mrow>");
    return true;
  }

  bool parse_command() {
    const std::string_view name = current_.text;
    advance();

    if (name == "frac") {
      if (current_.kind != token_kind::lbrace) {
        ok_ = false;
        return false;
      }
      advance();
      out_.append("<mfrac>");
      if (!parse_group() || !ok_ || current_.kind != token_kind::lbrace) {
        ok_ = false;
        return false;
      }
      advance();
      if (!parse_group() || !ok_) {
        return false;
      }
      out_.append("</mfrac>");
      return true;
    }

    if (name == "sqrt") {
      if (current_.kind != token_kind::lbrace) {
        ok_ = false;
        return false;
      }
      advance();
      out_.append("<msqrt>");
      if (!parse_group() || !ok_) {
        return false;
      }
      out_.append("</msqrt>");
      return true;
    }

    if (name.size() == 1) {
      switch (name[0]) {
        case ',': out_.append("<mspace width=\"0.167em\"></mspace>"); return true;
        case ':': out_.append("<mspace width=\"0.222em\"></mspace>"); return true;
        case ';': out_.append("<mspace width=\"0.278em\"></mspace>"); return true;
        case '!': out_.append("<mspace width=\"-0.167em\"></mspace>"); return true;
        case ' ': out_.append("<mspace width=\"0.25em\"></mspace>"); return true;
        default: break;
      }
    }

    if (const std::string_view op = lookup_symbol(kCommandOperators, name); !op.empty()) {
      out_.append("<mo>");
      out_.append(op);
      out_.append("</mo>");
      return true;
    }

    if (const std::string_view greek = lookup_symbol(kGreekSymbols, name); !greek.empty()) {
      out_.append("<mi>");
      out_.append(greek);
      out_.append("</mi>");
      return true;
    }

    if (is_function_name(name)) {
      out_.append("<mi>");
      out_.append(name);
      out_.append("</mi>");
      return true;
    }

    ok_ = false;
    return false;
  }

  [[gnu::always_inline]] void advance() noexcept {
    current_ = tokenizer_.next();
  }

  tokenizer tokenizer_;
  token current_;
  std::string& out_;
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
