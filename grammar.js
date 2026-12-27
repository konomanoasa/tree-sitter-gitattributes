const missingKinds = (name) => [
  [`missing_${name}`, "invalid_syntax", `missing_${name}`],
  [`incomplete_${name}`, "incomplete_syntax", `missing_${name}`],
];
const issueKinds = [
  ...missingKinds("set_close"),
  ["invalid_encoding", "invalid_syntax", "invalid_encoding"],
  ["negative_pattern", "invalid_syntax", "negative_pattern"],
  ["ended_escape", "invalid_syntax", "incomplete_escape"],
  ["incomplete_escape", "incomplete_syntax", "incomplete_escape"],
  ...missingKinds("attribute_name"),
  ["invalid_name_character", "invalid_syntax", "invalid_name_character"],
  ["incomplete_name_character", "incomplete_syntax", "invalid_name_character"],
  [
    "invalid_name_escape",
    "invalid_syntax",
    "invalid_name_character",
    "quoted_escape",
  ],
];

const issueRules = Object.fromEntries(
  issueKinds.flatMap(([token, outcome, reason, child]) => [
    ...(child ? [[`_${token}_reason`, ($) => alias($[token], $[child])]] : []),
    [
      `_${token}_outcome`,
      ($) => alias($[child ? `_${token}_reason` : `_${token}`], $[reason]),
    ],
    [`_${token}_issue`, ($) => alias($[`_${token}_outcome`], $[outcome])],
  ]),
);
const issue = ($, name) =>
  field("issue", alias($[`_${name}_issue`], $.syntax_issue));
const issues = ($, ...names) => names.map((name) => issue($, name));
const missing = ($, name) =>
  choice(issue($, `missing_${name}`), issue($, `incomplete_${name}`));
const attributeName = ($) =>
  choice(field("name", $.attribute_name), missing($, "attribute_name"));
const globIssues = ($) =>
  issues($, "invalid_encoding", "ended_escape", "incomplete_escape");

function quotedEscape($, simple, octal) {
  return choice(
    simple,
    seq(octal, $.escape_marker, field("digits", $.octal_digits)),
  );
}

export default grammar({
  name: "gitattributes",
  externals: ($) => [
    $._line_start,
    $._blank_start,
    $._comment_start,
    $._rule_start,
    $._macro_start,
    $._eof,
    $.line_ending,
    $._layout,
    $._separator,
    $._pattern_end,
    $._glob_start,
    $._set_item_start,
    $.comment_marker,
    $.comment_text,
    $.ignored_text,
    $.macro_marker,
    $._macro_space_escape,
    $._macro_space_octal,
    $._invalid_name_octal,
    $.unset_marker,
    $.unspecified_marker,
    $.assignment_operator,
    $.name_text,
    $.value_text,
    $.quote_open,
    $.quote_close,
    $.glob_literal,
    $.wildcard,
    $.recursive_wildcard,
    $.single_character,
    $.path_separator,
    $.escape,
    $._quoted_escape,
    $._octal_start,
    $.escape_marker,
    $.octal_digits,
    $._escape_prefix,
    $.set_open,
    $.set_negation,
    $.set_text,
    $.set_close,
    $.range_character,
    $.range_operator,
    $._compound_open,
    $._compound_close,
    $._class_open,
    $.class_name,
    $._class_close,
    ...issueKinds.map(([name]) => $[`_${name}`]),
    $._error_sentinel,
  ],
  extras: ($) => [$._unmatchable],
  rules: {
    document: ($) =>
      repeat(
        seq(
          $._line_start,
          choice($.blank_line, $.comment, $.attribute_rule, $.macro_definition),
        ),
      ),
    _unmatchable: () => token(seq(/[\s\S]/, /[^\s\S]/)),
    _end: ($) =>
      seq(
        optional($._layout),
        optional($.ignored_suffix),
        choice($.line_ending, $._eof),
      ),
    ignored_suffix: ($) =>
      seq(
        $.ignored_text,
        repeat(choice($.ignored_text, issue($, "invalid_encoding"))),
      ),
    blank_line: ($) => seq($._blank_start, $._end),
    comment: ($) =>
      seq(
        $._comment_start,
        $.comment_marker,
        repeat(choice($.comment_text, issue($, "invalid_encoding"))),
        $._end,
      ),
    attribute_rule: ($) =>
      seq(
        $._rule_start,
        field("pattern", $.pattern),
        optional($._attributes),
        $._end,
      ),
    macro_definition: ($) =>
      seq($._macro_start, $._macro_name, optional($._attributes), $._end),
    _macro_name: ($) =>
      choice(
        seq(field("marker", $.macro_marker), attributeName($)),
        seq(
          field("opening", $.quote_open),
          field("marker", $.macro_marker),
          repeat(
            choice($._layout, alias($.macro_space_escape, $.quoted_escape)),
          ),
          attributeName($),
          optional($.ignored_suffix),
          field("closing", $.quote_close),
        ),
      ),
    _attributes: ($) => repeat1(seq($._separator, $.attribute)),
    attribute: ($) =>
      seq(
        optional(
          field("modifier", choice($.unset_marker, $.unspecified_marker)),
        ),
        attributeName($),
        optional(
          seq(
            field("operator", $.assignment_operator),
            optional(field("value", $.attribute_value)),
          ),
        ),
      ),
    quoted_escape: ($) => quotedEscape($, $._quoted_escape, $._octal_start),
    macro_space_escape: ($) =>
      quotedEscape($, $._macro_space_escape, $._macro_space_octal),
    invalid_name_escape: ($) =>
      quotedEscape($, $._invalid_name_escape, $._invalid_name_octal),
    attribute_name: ($) =>
      repeat1(
        choice(
          $.name_text,
          $.quoted_escape,
          ...issues(
            $,
            "invalid_encoding",
            "invalid_name_character",
            "incomplete_name_character",
            "invalid_name_escape",
          ),
        ),
      ),
    attribute_value: ($) =>
      repeat1(choice($.value_text, issue($, "invalid_encoding"))),
    pattern: ($) =>
      seq(
        choice(
          repeat1($._glob),
          seq(
            field("opening", $.quote_open),
            repeat($._glob),
            field("closing", $.quote_close),
          ),
        ),
        $._pattern_end,
      ),
    _glob: ($) => choice($.glob_literal, $._glob_token, $._glob_issue),
    _glob_token: ($) =>
      seq(
        $._glob_start,
        choice(
          $.wildcard,
          $.recursive_wildcard,
          $.single_character,
          $.path_separator,
          $.escape,
          $.quoted_escape,
          $._escape_prefix,
          $.character_set,
        ),
      ),
    _glob_issue: ($) =>
      seq(
        $._glob_start,
        choice(issue($, "negative_pattern"), ...globIssues($)),
      ),
    character_set: ($) =>
      seq(
        field("opening", $.set_open),
        optional(field("negation", $.set_negation)),
        repeat(choice($._set_item, $._set_issue)),
        choice(field("closing", $.set_close), missing($, "set_close")),
      ),
    _set_item: ($) =>
      seq(
        $._set_item_start,
        choice(
          $.set_text,
          $.escape,
          $.quoted_escape,
          $._escape_prefix,
          $.character_range,
          $.character_class,
        ),
      ),
    _set_issue: ($) => seq($._set_item_start, choice(...globIssues($))),
    character_range: ($) =>
      seq(
        field("start", $._endpoint),
        field("operator", $.range_operator),
        field("end", $._endpoint),
      ),
    _endpoint: ($) => choice($.range_character, $.escape, $.quoted_escape),
    character_class: ($) =>
      seq(
        alias($._compound_open, "["),
        alias($._class_open, ":"),
        repeat(
          choice(
            field("name", choice($.class_name, $.quoted_escape)),
            issue($, "invalid_encoding"),
          ),
        ),
        alias($._class_close, ":"),
        alias($._compound_close, "]"),
      ),
    ...issueRules,
  },
});
