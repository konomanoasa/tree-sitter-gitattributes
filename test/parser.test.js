import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, leaves } from "./support/cst.js";
import {
  applyEdits,
  assertIncrementalEqualsFresh,
  parse,
} from "./support/parser.js";

for (const { prefix, expected } of [
  {
    prefix: '"\\\\\\',
    expected: [
      ["glob_literal", '"'],
      ["escape", "\\\\"],
    ],
  },
  {
    prefix: '"[attr]a\\',
    expected: [
      ["glob_literal", '"'],
      ["set_open", "["],
      ["set_text", "a"],
      ["set_text", "t"],
      ["set_text", "t"],
      ["set_text", "r"],
      ["set_close", "]"],
      ["glob_literal", "a"],
    ],
  },
]) {
  test(`gitattributes: a decode failure after ${prefix} prevents C quoting without adding an escape issue`, () => {
    const invalid = Buffer.from([255, 254]);
    const source = Buffer.concat([
      Buffer.from(prefix),
      invalid,
      Buffer.from('"'),
    ]);
    assert.deepEqual(leaves(source, parse(source)), [
      ...expected,
      ["invalid_encoding", invalid.toString()],
      ["glob_literal", '"'],
    ]);
  });
}

const largeInputCounts = {
  literalCharacters: 200_000,
  unmatchedBrackets: 50_000,
  incompleteClassPrefixes: 16_000,
  characterSets: 10_000,
  unclosedClassPrefixes: 20_000,
  invalidEscapes: 10_000,
  octalWildcards: 10_000,
  incompleteQuotedLines: 5_000,
  mixedItemPrefixes: 80_000,
  incompleteSetPrefixes: 60_000,
};
const largeInputCases = [
  ["one long literal", "a".repeat(largeInputCounts.literalCharacters), 0],
  [
    "many unmatched open brackets",
    "[".repeat(largeInputCounts.unmatchedBrackets),
    1,
  ],
  [
    "many incomplete class prefixes",
    `${"[:".repeat(largeInputCounts.incompleteClassPrefixes)}]`,
    1,
  ],
  [
    "many complete character sets",
    "[a-z]".repeat(largeInputCounts.characterSets),
    0,
  ],
  [
    "many unmatched brackets before a class",
    `${"[".repeat(largeInputCounts.unmatchedBrackets)}[:x]`,
    0,
  ],
  [
    "many unclosed brackets holding classes",
    "[[:x:]".repeat(largeInputCounts.unclosedClassPrefixes),
    1,
  ],
  [
    "many independently invalid escapes",
    "a\\\n".repeat(largeInputCounts.invalidEscapes),
    largeInputCounts.invalidEscapes,
  ],
  [
    "many octal wildcards",
    `"${"\\052".repeat(largeInputCounts.octalWildcards)}" text`,
    0,
  ],
  [
    "many unclosed quotes are ordinary globs",
    '"a\\12\n'.repeat(largeInputCounts.incompleteQuotedLines),
    0,
  ],
  [
    "many mixed named item prefixes",
    `${"[:[.[=".repeat(largeInputCounts.mixedItemPrefixes)}]`,
    0,
  ],
  [
    "many wildcards inside an incomplete set",
    "[[[[?".repeat(largeInputCounts.incompleteSetPrefixes),
    1,
  ],
];
for (const [name, source, expectedIssues] of largeInputCases)
  test(`gitattributes: large input: ${name}`, () => {
    assert.equal(issues(parse(source)).length, expectedIssues);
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
