import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, leaves } from "./support/cst.js";
import {
  applyEdits,
  assertIncrementalEqualsFresh,
  parse,
} from "./support/parser.js";

test("octal digits stay together unless decoding gives the entire escape a glob role", () => {
  const source = String.raw`"abc\141\052def" text`;
  const tree = parse(source);
  assert.deepEqual(issues(tree), []);
  assert.deepEqual(leaves(source, tree), [
    ["quote_open", '"'],
    ["glob_literal", "abc"],
    ["escape_marker", "\\"],
    ["octal_digits", "141"],
    ["wildcard", "\\052"],
    ["glob_literal", "def"],
    ["quote_close", '"'],
    ["name_text", "text"],
  ]);
});

test("ordinary sets and stars retain one leaf per member unless the stars are recursive", () => {
  for (const { source, expected } of [
    {
      source: "abc[xyz]*",
      expected: [
        ["glob_literal", 0, 3],
        ["set_text", 4, 5],
        ["set_text", 5, 6],
        ["set_text", 6, 7],
        ["wildcard", 8, 9],
      ],
    },
    {
      source: "a/***/b",
      expected: [
        ["glob_literal", 0, 1],
        ["recursive_wildcard", 2, 5],
        ["glob_literal", 6, 7],
      ],
    },
    {
      source: "a/x***/b",
      expected: [
        ["glob_literal", 0, 1],
        ["glob_literal", 2, 3],
        ["wildcard", 3, 4],
        ["wildcard", 4, 5],
        ["wildcard", 5, 6],
        ["glob_literal", 7, 8],
      ],
    },
  ]) {
    const tree = parse(source);
    assert.deepEqual(issues(tree), []);
    assert.deepEqual(
      tree
        .filter(({ kind }) =>
          [
            "glob_literal",
            "set_text",
            "wildcard",
            "recursive_wildcard",
          ].includes(kind),
        )
        .map(({ kind, start, end }) => [kind, start, end]),
      expected,
      source,
    );
  }
});

test("gitattributes: closing a macro quote turns a trailing CR into a name boundary", () => {
  const source = '"[attr]a$\r';
  const original = parse(source);
  assert.deepEqual(issues(original), []);
  const edits = [{ byte: 10, deleteBytes: 0, insert: '"' }];
  const completed = `${source}"`;
  const closed = assertIncrementalEqualsFresh(source, edits, completed);
  assert.deepEqual(issues(closed), [
    ["invalid_syntax", "invalid_name_character", 8, 9],
  ]);
  assert.deepEqual(leaves(completed, closed).slice(-2), [
    ["ignored_text", "\r"],
    ["quote_close", '"'],
  ]);
  edits.push({ byte: 10, deleteBytes: 1, insert: "" });
  assert.deepEqual(parse(source, edits), original);
});

for (const { name, source, closing, open, closed } of [
  {
    name: "a decoded name character",
    source: '"[attr] \\141',
    closing: '"',
    open: [["incomplete_syntax", "invalid_name_character", 8, 9]],
    closed: [],
  },
  {
    name: "a decoded byte outside names",
    source: '"[attr] \\303',
    closing: '"',
    open: [["invalid_syntax", "invalid_name_character", 8, 9]],
    closed: [["invalid_syntax", "invalid_name_character", 8, 12]],
  },
  {
    name: "an escaped backslash",
    source: '"[attr] \\\\',
    closing: '"',
    open: [["invalid_syntax", "invalid_name_character", 8, 10]],
    closed: [["invalid_syntax", "invalid_name_character", 8, 10]],
  },
  {
    name: "an encoded space before an encoded hyphen",
    source: '"[attr] \\040\\055',
    closing: '"',
    open: [
      ["incomplete_syntax", "invalid_name_character", 8, 9],
      ["invalid_syntax", "invalid_name_character", 12, 13],
    ],
    closed: [["invalid_syntax", "invalid_name_character", 12, 16]],
  },
  {
    name: "a prefix of an encoded letter",
    source: '"[attr] \\1',
    closing: '01"',
    open: [["incomplete_syntax", "invalid_name_character", 8, 9]],
    closed: [],
  },
  {
    name: "a prefix of encoded bytes outside names",
    source: '"[attr] \\2',
    closing: '00"',
    open: [["invalid_syntax", "invalid_name_character", 8, 9]],
    closed: [["invalid_syntax", "invalid_name_character", 8, 12]],
  },
  {
    name: "an encoded tab after a macro name",
    source: '"[attr] a\\tb$',
    closing: '"',
    open: [
      ["incomplete_syntax", "invalid_name_character", 9, 10],
      ["incomplete_syntax", "invalid_name_character", 12, 13],
    ],
    closed: [],
  },
  {
    name: "a hyphen after an unset marker",
    source: '"[attr] --',
    closing: '"',
    open: [["incomplete_syntax", "invalid_name_character", 9, 10]],
    closed: [["invalid_syntax", "invalid_name_character", 8, 9]],
  },
  {
    name: "an unset marker without a name",
    source: '"[attr] - ',
    closing: '"',
    open: [["invalid_syntax", "missing_attribute_name", 9, 9]],
    closed: [["invalid_syntax", "invalid_name_character", 8, 9]],
  },
]) {
  test(`gitattributes: only issues that closing the quote resolves are incomplete in ${name}`, () => {
    assert.deepEqual(issues(parse(source)), open);
    assert.deepEqual(issues(parse(source + closing)), closed);
  });
}

test("gitattributes: a normal name character splits and rejoins an invalid run", () => {
  const source = "* a@@b";
  const edits = [{ byte: 4, deleteBytes: 0, insert: "x" }];
  const split = parse(source, edits);
  assert.deepEqual(issues(split), [
    ["invalid_syntax", "invalid_name_character", 3, 4],
    ["invalid_syntax", "invalid_name_character", 5, 6],
  ]);
  assert.deepEqual(split, parse("* a@x@b"));
  edits.push({ byte: 4, deleteBytes: 1, insert: "" });
  const joined = parse(source, edits);
  assert.deepEqual(issues(joined), [
    ["invalid_syntax", "invalid_name_character", 3, 5],
  ]);
  assert.deepEqual(joined, parse(source));
});

const escapedSeparatorHistories = [
  {
    name: "change the escaped slash before double asterisk",
    source: "x\\/**/b",
    edits: [
      { byte: 2, deleteBytes: 1, insert: "a" },
      { byte: 2, deleteBytes: 1, insert: "/" },
      { byte: 1, deleteBytes: 1, insert: "" },
      { byte: 1, deleteBytes: 0, insert: "\\" },
    ],
    expected: [
      ["wildcard", "wildcard"],
      ["recursive_wildcard"],
      ["recursive_wildcard"],
      ["recursive_wildcard"],
    ],
  },
  {
    name: "change the escaped slash after double asterisk",
    source: "x/**b",
    edits: [
      { byte: 4, deleteBytes: 0, insert: "\\/" },
      { byte: 5, deleteBytes: 1, insert: "a" },
      { byte: 5, deleteBytes: 1, insert: "/" },
      { byte: 4, deleteBytes: 1, insert: "" },
    ],
    expected: [
      ["recursive_wildcard"],
      ["wildcard", "wildcard"],
      ["recursive_wildcard"],
      ["recursive_wildcard"],
    ],
  },
  {
    name: "change backslash parity before the following slash",
    source: "x/**\\/b",
    edits: [
      { byte: 4, deleteBytes: 0, insert: "\\" },
      { byte: 4, deleteBytes: 1, insert: "" },
    ],
    expected: [["wildcard", "wildcard"], ["recursive_wildcard"]],
  },
  {
    name: "extend and restore the double asterisk run",
    source: "x\\/**\\/b",
    edits: [
      { byte: 3, deleteBytes: 0, insert: "*" },
      { byte: 3, deleteBytes: 1, insert: "" },
    ],
    expected: [["recursive_wildcard"], ["recursive_wildcard"]],
  },
  {
    name: "change octal separators around encoded double asterisk",
    source: '"x\\134\\057\\052\\052\\134\\057b"',
    edits: [
      { byte: 23, deleteBytes: 3, insert: "141" },
      { byte: 23, deleteBytes: 3, insert: "057" },
      { byte: 7, deleteBytes: 3, insert: "141" },
      { byte: 7, deleteBytes: 3, insert: "057" },
      { byte: 18, deleteBytes: 0, insert: "\\052" },
      { byte: 18, deleteBytes: 4, insert: "" },
    ],
    expected: [
      ["wildcard", "wildcard"],
      ["recursive_wildcard"],
      ["wildcard", "wildcard"],
      ["recursive_wildcard"],
      ["recursive_wildcard"],
      ["recursive_wildcard"],
    ],
  },
];
for (const { name, source, edits, expected } of escapedSeparatorHistories) {
  test(`gitattributes: ${name}`, () => {
    for (let length = 1; length <= edits.length; length++) {
      const history = edits.slice(0, length);
      const incremental = assertIncrementalEqualsFresh(
        source,
        history,
        applyEdits(source, history),
      );
      assert.deepEqual(issues(incremental), []);
      assert.deepEqual(
        incremental
          .filter(
            ({ kind }) => kind === "wildcard" || kind === "recursive_wildcard",
          )
          .map(({ kind }) => kind),
        expected[length - 1],
      );
    }
  });
}
