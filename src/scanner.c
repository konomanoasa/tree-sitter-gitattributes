#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <string.h>

#define NONE UINT32_MAX

enum { DECODE_ERROR = -1, CURSOR_END = -2, INVALID_UNIT = -3 };

enum Place { INSIDE, AT_START, AFTER_NEGATION, AFTER_SLASH, SET_START };

enum Quote { UNQUOTED, QUOTED, OPEN_AT_EOF };

typedef struct {
  uint32_t position, content_end, line_end;
  // `settled` bounds failed class searches or a pending quoted macro name.
  uint32_t next_end, settled;
  uint8_t kind, next, quote, place;
} Scanner;

typedef char scanner_fits_inline_state[sizeof(Scanner) == 24 ? 1 : -1];

typedef struct {
  uint32_t kind, end;
} Item;

typedef struct {
  TSLexer *lexer;
  bool quoted;
  uint32_t limit, start, end, kind;
  int32_t c, spread;
  uint32_t colon, close;
} Cursor;

static bool whitespace(int32_t c) {
  return c == ' ' || c == '\t' || c == '\r';
}

static bool boundary(int32_t c) {
  return c == 0 || c == '\n' || whitespace(c);
}

static bool name_character(int32_t c, bool first) {
  return (c >= 'a' && c <= 'z') ||
    (c >= 'A' && c <= 'Z') ||
    (c >= '0' && c <= '9') ||
    c == '_' ||
    c == '.' ||
    (!first && c == '-');
}

static int32_t take_scalar(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  lexer->advance(lexer, false);
  if (first < 0xd800 || first > 0xdfff) return first;
  int32_t low = lexer->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return DECODE_ERROR;
  lexer->advance(lexer, false);
  return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
}

static void advance(Scanner *s, TSLexer *lexer) {
  take_scalar(lexer);
  s->position++;
}

static bool emit(TSLexer *lexer, const bool *valid, enum Token token) {
  if (!valid[token]) return false;
  lexer->result_symbol = token;
  return true;
}

static enum Token absent(
  const Scanner *s,
  TSLexer *lexer,
  enum Token missing,
  enum Token incomplete
) {
  const bool quotable = s->quote == OPEN_AT_EOF && s->position >= s->settled;
  return quotable || lexer->eof(lexer) ? incomplete : missing;
}

static bool
take(Scanner *s, TSLexer *lexer, const bool *valid, enum Token token) {
  advance(s, lexer);
  lexer->mark_end(lexer);
  return emit(lexer, valid, token);
}

static void skip_whitespace(Scanner *s, TSLexer *lexer) {
  while (s->position < s->line_end && whitespace(lexer->lookahead))
    advance(s, lexer);
  lexer->mark_end(lexer);
}

static bool text_end(enum Token token, int32_t c) {
  if (token == VALUE_TEXT) return boundary(c);
  return c == 0 && token != IGNORED_TEXT;
}

static bool text_run(
  Scanner *s,
  TSLexer *lexer,
  const bool *valid,
  enum Token token,
  bool started
) {
  const uint32_t end = s->kind == MACRO_START && s->position <= s->content_end
    ? s->content_end
    : s->line_end;
  const uint32_t start = s->position;
  bool invalid = false;
  while (s->position < end && !text_end(token, lexer->lookahead)) {
    bool bad = take_scalar(lexer) < 0;
    if ((started || s->position != start) && bad != invalid) break;
    invalid = bad;
    s->position++;
    lexer->mark_end(lexer);
  }
  return emit(lexer, valid, invalid ? INVALID_ENCODING : token);
}

static int32_t raw_step(Cursor *r) {
  if (r->end >= r->limit) return CURSOR_END;
  r->end++;
  return take_scalar(r->lexer);
}

static int32_t simple_escape(int32_t c) {
  switch (c) {
    case 'a':
      return '\a';
    case 'b':
      return '\b';
    case 't':
      return '\t';
    case 'n':
      return '\n';
    case 'v':
      return '\v';
    case 'f':
      return '\f';
    case 'r':
      return '\r';
    case '\\':
    case '"':
      return c;
    default:
      return INVALID_UNIT;
  }
}

static int32_t quoted_escape(Cursor *r, int32_t c) {
  if (c != CURSOR_END && (c < '0' || c > '3')) return simple_escape(c);
  int32_t value = 0;
  for (int shift = 6; shift >= 0; shift -= 3) {
    if (c == CURSOR_END) {
      r->spread = (8 << shift) - 1;
      return value;
    }
    if (c < '0' || c > '7') return INVALID_UNIT;
    value += (c - '0') << shift;
    if (shift > 0) c = raw_step(r);
  }
  return value;
}

static void step(Cursor *r) {
  const uint32_t colon = r->c == ':' ? r->start : NONE;
  r->start = r->end;
  r->kind = 0;
  r->spread = 0;
  r->c = raw_step(r);
  if (r->c == DECODE_ERROR) r->kind = INVALID_ENCODING;
  else if (r->c == '\\' && r->quoted) {
    r->kind = QUOTED_ESCAPE;
    r->c = quoted_escape(r, raw_step(r));
  }
  if (r->c == ']' && r->close == NONE) {
    r->close = r->start;
    r->colon = colon;
  }
}

static Cursor cursor(const Scanner *s, TSLexer *lexer, uint32_t limit) {
  Cursor r = {
    .lexer = lexer,
    .quoted = s->quote == QUOTED && s->position < s->content_end,
    .limit = limit,
    .end = s->position,
    .colon = NONE,
    .close = NONE
  };
  step(&r);
  return r;
}

static void include(Scanner *s, const Cursor *r) {
  s->position = r->end;
  r->lexer->mark_end(r->lexer);
}

static bool
unit(Scanner *s, TSLexer *lexer, const bool *valid, enum Token token) {
  const Cursor r = cursor(s, lexer, s->content_end);
  include(s, &r);
  return emit(lexer, valid, token);
}

static bool start_line(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (lexer->eof(lexer)) return false;
  *s = (Scanner){.content_end = NONE, .kind = BLANK_START, .place = AT_START};
  int32_t c = 0;
  lexer->mark_end(lexer);
  while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
    c = lexer->lookahead;
    if (s->content_end == NONE) {
      if (c == 0 || (s->kind != BLANK_START && whitespace(c)))
        s->content_end = s->position;
      else if (s->kind == BLANK_START && !whitespace(c))
        s->kind = c == '#' ? COMMENT_START : RULE_START;
    }
    advance(s, lexer);
  }
  s->line_end = s->position;
  if (c == '\r' && !lexer->eof(lexer)) s->line_end--;
  if (s->content_end > s->line_end) s->content_end = s->line_end;
  s->position = 0;
  return emit(lexer, valid, LINE_START);
}

static uint32_t macro_marker(Cursor *r) {
  static const char marker[] = "[attr]";
  for (unsigned i = 0; i < sizeof(marker) - 1; i++) {
    step(r);
    if (r->c != marker[i]) return NONE;
  }
  return r->end;
}

static bool in_quotes(const Cursor *r) {
  return r->c != CURSOR_END &&
    r->c != INVALID_UNIT &&
    (r->kind || (r->c != '"' && r->c != 0));
}

static void first_token(Scanner *s, TSLexer *lexer) {
  const bool quoted = lexer->lookahead == '"';
  if (quoted) lexer->advance(lexer, false);
  Cursor r = {
    .lexer = lexer,
    .quoted = quoted,
    .limit = quoted ? s->line_end : s->content_end,
    .end = s->position + quoted
  };
  const uint32_t marker = macro_marker(&r);
  if (quoted) {
    if (marker != NONE) {
      do step(&r);
      while (in_quotes(&r) && r.c != 0 && boundary(r.c));
      const bool attribute = r.start > s->content_end;
      while (in_quotes(&r) && !boundary(r.c)) step(&r);
      if (attribute) s->settled = r.start + 1;
    }
    while (in_quotes(&r)) step(&r);
    if (r.c != '"') {
      if (r.c == CURSOR_END && lexer->eof(lexer)) s->quote = OPEN_AT_EOF;
      return;
    }
    s->quote = QUOTED;
    s->content_end = r.start;
  }
  if (marker < s->content_end) {
    s->kind = MACRO_START;
    s->next = MACRO_MARKER;
    s->next_end = marker;
  }
}

static bool start_content(Scanner *s, TSLexer *lexer, const bool *valid) {
  skip_whitespace(s, lexer);
  if (s->kind == RULE_START) first_token(s, lexer);
  return emit(lexer, valid, (enum Token)s->kind);
}

static Item escape(const Scanner *s, Cursor *r) {
  const uint32_t end = r->end;
  step(r);
  if (r->c == CURSOR_END)
    return (Item){absent(s, r->lexer, ENDED_ESCAPE, INCOMPLETE_ESCAPE), end};
  if (r->c < 0) return (Item){ESCAPE_PREFIX, end};
  return (Item){ESCAPE, r->end};
}

static Item item(const Scanner *s, Cursor *r) {
  Item a = {r->kind ? r->kind : SET_TEXT, r->end};
  if (r->c == '\\') a = escape(s, r);
  step(r);
  return a;
}

static bool endpoint(Item a) {
  return a.kind == SET_TEXT || a.kind == ESCAPE || a.kind == QUOTED_ESCAPE;
}

static bool literal_boundary(const Cursor *r) {
  if (r->c < 0 || r->kind == QUOTED_ESCAPE) return true;
  const int32_t c = r->c;
  return c == '\\' || c == '*' || c == '?' || c == '/' || c == '[';
}

static bool prepare_glob(Scanner *s, TSLexer *lexer, const bool *valid) {
  Cursor r = cursor(s, lexer, s->content_end);
  enum Place place = INSIDE;
  s->next_end = r.end;
  if (r.c < 0) s->next = r.kind;
  else if (r.c == '!' && s->place == AT_START) {
    s->next = NEGATIVE_PATTERN;
    place = AFTER_NEGATION;
  } else if (r.c == '?') s->next = SINGLE_CHARACTER;
  else if (r.c == '/') {
    s->next = PATH_SEPARATOR;
    place = AFTER_SLASH;
  } else if (r.c == '\\') {
    const Item a = escape(s, &r);
    s->next = a.kind;
    s->next_end = a.end;
    if (r.c == '/') place = AFTER_SLASH;
  } else if (r.c == '*') {
    s->next = WILDCARD;
    if (s->place != INSIDE) {
      step(&r);
      if (r.c == '*') {
        do step(&r);
        while (r.c == '*');
        const uint32_t end = r.start;
        const bool tail = r.c == CURSOR_END && s->place == AFTER_SLASH;
        if (r.c == '\\') step(&r);
        if (tail || r.c == '/') {
          s->next = RECURSIVE_WILDCARD;
          s->next_end = end;
        }
      }
    }
  } else if (r.c == '[') {
    s->next = SET_OPEN;
    place = SET_START;
  } else if (r.kind == QUOTED_ESCAPE) s->next = QUOTED_ESCAPE;
  else {
    do {
      include(s, &r);
      step(&r);
    } while (!literal_boundary(&r));
    s->place = INSIDE;
    return emit(lexer, valid, GLOB_LITERAL);
  }
  s->place = place;
  return emit(lexer, valid, GLOB_START);
}

static bool set_ends(const Cursor *r) {
  return r->c == CURSOR_END || r->c == ']';
}

static bool set_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  Cursor r = cursor(s, lexer, s->content_end);
  const uint32_t start = s->position;
  if (r.c == CURSOR_END)
    return emit(
      lexer,
      valid,
      absent(s, lexer, MISSING_SET_CLOSE, INCOMPLETE_SET_CLOSE)
    );
  if (r.c == ']' && s->place != SET_START) {
    include(s, &r);
    return emit(lexer, valid, SET_CLOSE);
  }
  if (valid[SET_NEGATION] && (r.c == '!' || r.c == '^')) {
    include(s, &r);
    return emit(lexer, valid, SET_NEGATION);
  }
  s->place = INSIDE;
  const bool bracket = r.c == '[' && start >= s->settled;
  const Item current = item(s, &r);
  s->next = current.kind;
  s->next_end = current.end;
  if (bracket && r.c == ':') {
    const uint32_t opening = r.start;
    while (r.close == NONE && r.c != CURSOR_END) step(&r);
    if (r.colon == NONE || r.colon == opening) s->settled = r.start;
    else {
      s->next = CLASS_OPEN;
      s->next_end = r.colon;
    }
  } else if (endpoint(current) && r.c == '-') {
    step(&r);
    if (!set_ends(&r) && endpoint(item(s, &r))) s->next = RANGE_CHARACTER;
  }
  return emit(lexer, valid, SET_ITEM_START);
}

static bool octal(const Cursor *r) {
  return r->kind == QUOTED_ESCAPE && r->end - r->start == 4;
}

static bool class_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (valid[COMPOUND_OPEN]) return unit(s, lexer, valid, COMPOUND_OPEN);
  if (valid[CLASS_OPEN]) return unit(s, lexer, valid, CLASS_OPEN);
  if (s->position == s->next_end) return unit(s, lexer, valid, CLASS_CLOSE);
  if (s->position > s->next_end) return unit(s, lexer, valid, COMPOUND_CLOSE);
  Cursor r = cursor(s, lexer, s->next_end);
  if (octal(&r)) return emit(lexer, valid, OCTAL_START);
  const uint32_t kind = r.kind;
  do {
    include(s, &r);
    step(&r);
  } while (r.c != CURSOR_END && r.kind == kind && kind != QUOTED_ESCAPE);
  return emit(lexer, valid, kind ? (enum Token)kind : CLASS_NAME);
}

static bool endpoint_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  Cursor r = cursor(s, lexer, s->content_end);
  enum Token token = r.kind ? QUOTED_ESCAPE : RANGE_CHARACTER;
  if (r.c == '\\') {
    token = ESCAPE;
    step(&r);
  } else if (octal(&r)) return emit(lexer, valid, OCTAL_START);
  include(s, &r);
  return emit(lexer, valid, token);
}

static bool name_end(const Scanner *s, uint32_t position, int32_t c) {
  return position == s->content_end ||
    (position > s->content_end && c == '=') ||
    boundary(c);
}

static enum Token name_token(const Cursor *r, bool first) {
  if (r->c < 0) return (enum Token)r->kind;
  if (!name_character(r->c, first))
    return r->kind == QUOTED_ESCAPE ? INVALID_NAME_ESCAPE
                                    : INVALID_NAME_CHARACTER;
  return r->kind == QUOTED_ESCAPE ? QUOTED_ESCAPE : NAME_TEXT;
}

static bool quote_resolves(
  Scanner *s,
  Cursor *r,
  uint32_t start,
  int32_t last,
  bool first
) {
  if (start >= s->settled || start == s->position) return true;
  if (last != '\\' || start + 1 != s->position) return false;
  first = first || start == s->next_end;
  const int32_t low = quoted_escape(r, r->c);
  if (first && boundary(low)) s->next_end = r->end;
  for (int32_t c = low; c <= low + r->spread; c++)
    if (c == 0 ? !first : boundary(c) || name_character(c, first)) return true;
  return false;
}

static bool name_piece(Scanner *s, TSLexer *lexer, const bool *valid) {
  const bool macro = s->position < s->content_end;
  Cursor r = cursor(s, lexer, macro ? s->content_end : s->line_end);
  const bool first = valid[MISSING_ATTRIBUTE_NAME];
  if (macro && boundary(r.c)) {
    if (first && r.c == 0) return emit(lexer, valid, MISSING_ATTRIBUTE_NAME);
    if (first && octal(&r)) return emit(lexer, valid, MACRO_SPACE_OCTAL);
    include(s, &r);
    if (first) return emit(lexer, valid, r.kind ? MACRO_SPACE_ESCAPE : LAYOUT);
    return text_run(s, lexer, valid, IGNORED_TEXT, true);
  }
  enum Token token = name_token(&r, first);
  if (octal(&r))
    return emit(
      lexer,
      valid,
      token == INVALID_NAME_ESCAPE ? INVALID_NAME_OCTAL : OCTAL_START
    );
  const uint32_t start = s->position + (r.c == '-');
  int32_t last;
  do {
    last = r.c;
    include(s, &r);
    step(&r);
  } while (
    r.kind != QUOTED_ESCAPE &&
    !name_end(s, r.start, r.c) &&
    name_token(&r, false) == token
  );
  if (
    token == INVALID_NAME_CHARACTER &&
    s->quote == OPEN_AT_EOF &&
    quote_resolves(s, &r, start, last, valid[UNSET_MARKER])
  )
    token = INCOMPLETE_NAME_CHARACTER;
  return emit(lexer, valid, token);
}

static bool end_line(Scanner *s, TSLexer *lexer, const bool *valid) {
  const bool eof = lexer->eof(lexer);
  if (lexer->lookahead == '\r') advance(s, lexer);
  if (!eof) advance(s, lexer);
  lexer->mark_end(lexer);
  *s = (Scanner){0};
  return emit(lexer, valid, eof ? END_OF_FILE : LINE_ENDING);
}

static bool scan(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (valid[ERROR_SENTINEL]) return false;
  if (valid[LINE_START]) return start_line(s, lexer, valid);
  if (
    valid[BLANK_START] ||
    valid[COMMENT_START] ||
    valid[RULE_START] ||
    valid[MACRO_START]
  )
    return start_content(s, lexer, valid);
  lexer->mark_end(lexer);
  const int32_t c = lexer->lookahead;
  if (valid[ESCAPE_MARKER]) return take(s, lexer, valid, ESCAPE_MARKER);
  if (valid[OCTAL_DIGITS]) {
    advance(s, lexer);
    advance(s, lexer);
    return take(s, lexer, valid, OCTAL_DIGITS);
  }
  if (valid[RANGE_OPERATOR] && s->next == RANGE_CHARACTER)
    return unit(s, lexer, valid, RANGE_OPERATOR);
  if (
    valid[SET_ITEM_START] ||
    valid[SET_NEGATION] ||
    valid[SET_CLOSE] ||
    valid[MISSING_SET_CLOSE] ||
    valid[INCOMPLETE_SET_CLOSE]
  )
    return set_piece(s, lexer, valid);
  if (valid[UNSET_MARKER] && c == '-')
    return take(s, lexer, valid, UNSET_MARKER);
  if (valid[UNSPECIFIED_MARKER] && c == '!')
    return take(s, lexer, valid, UNSPECIFIED_MARKER);
  if (
    valid[NAME_TEXT] &&
    (s->position < s->content_end || !name_end(s, s->position, c))
  )
    return name_piece(s, lexer, valid);
  if (valid[MISSING_ATTRIBUTE_NAME])
    return emit(
      lexer,
      valid,
      absent(s, lexer, MISSING_ATTRIBUTE_NAME, INCOMPLETE_ATTRIBUTE_NAME)
    );
  if (valid[ASSIGNMENT_OPERATOR] && c == '=')
    return take(s, lexer, valid, ASSIGNMENT_OPERATOR);
  if (valid[VALUE_TEXT] && !boundary(c))
    return text_run(s, lexer, valid, VALUE_TEXT, false);
  if (valid[QUOTE_OPEN] && s->quote == QUOTED)
    return take(s, lexer, valid, QUOTE_OPEN);
  if (valid[QUOTE_CLOSE] && s->position == s->content_end)
    return take(s, lexer, valid, QUOTE_CLOSE);
  if (
    valid[IGNORED_TEXT] &&
    s->kind == MACRO_START &&
    s->position < s->content_end
  )
    return text_run(s, lexer, valid, IGNORED_TEXT, false);
  if (valid[PATTERN_END] && s->position >= s->content_end)
    return emit(lexer, valid, PATTERN_END);
  if (s->position == s->line_end) return end_line(s, lexer, valid);
  if (c == 0) s->kind = IGNORED_TEXT;
  if (s->kind == IGNORED_TEXT)
    return text_run(s, lexer, valid, IGNORED_TEXT, false);
  if (valid[COMMENT_MARKER]) return take(s, lexer, valid, COMMENT_MARKER);
  if (valid[COMMENT_TEXT])
    return text_run(s, lexer, valid, COMMENT_TEXT, false);
  if (valid[SEPARATOR] || valid[LAYOUT]) {
    skip_whitespace(s, lexer);
    return emit(lexer, valid, boundary(lexer->lookahead) ? LAYOUT : SEPARATOR);
  }
  if (valid[GLOB_START] || valid[GLOB_LITERAL])
    return prepare_glob(s, lexer, valid);
  if (s->next == CLASS_OPEN) return class_piece(s, lexer, valid);
  if (s->next == RANGE_CHARACTER) return endpoint_piece(s, lexer, valid);
  if (s->next == INVALID_ENCODING)
    return text_run(s, lexer, valid, INVALID_ENCODING, false);
  if (s->next == QUOTED_ESCAPE && s->next_end == s->position + 4)
    return emit(lexer, valid, OCTAL_START);
  while (s->position < s->next_end) advance(s, lexer);
  lexer->mark_end(lexer);
  return emit(lexer, valid, (enum Token)s->next);
}

void *tree_sitter_gitattributes_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_gitattributes_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned tree_sitter_gitattributes_external_scanner_serialize(
  void *payload,
  char *buffer
) {
  if (payload == NULL) return 0;
  memcpy(buffer, payload, sizeof(Scanner));
  return sizeof(Scanner);
}

void tree_sitter_gitattributes_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  if (payload == NULL) return;
  memset(payload, 0, sizeof(Scanner));
  if (length == sizeof(Scanner)) memcpy(payload, buffer, length);
}

bool tree_sitter_gitattributes_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  if (payload == NULL) return false;
  Scanner next = *(Scanner *)payload;
  if (!scan(&next, lexer, valid)) return false;
  *(Scanner *)payload = next;
  return true;
}
