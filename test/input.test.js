import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gitattributes";
import Parser from "tree-sitter";
import { issues, leaves } from "./support/cst.js";
import { parse } from "./support/parser.js";

function owners(nodes) {
  return nodes
    .filter(({ kind }) => kind === "syntax_issue")
    .map(({ parent }) => nodes[parent].kind);
}

const encodingCases = [
  [
    "consecutive decode failures within pattern",
    Buffer.from([97, 255, 254, 128, 98]),
    [["invalid_syntax", "invalid_encoding", 1, 4]],
    ["pattern"],
  ],
  [
    "consecutive decode failures within comment",
    Buffer.from([35, 255, 254, 128, 98]),
    [["invalid_syntax", "invalid_encoding", 1, 4]],
    ["comment"],
  ],
  [
    "consecutive decode failures within name",
    Buffer.from([97, 32, 110, 255, 254, 128, 109]),
    [["invalid_syntax", "invalid_encoding", 3, 6]],
    ["attribute_name"],
  ],
  [
    "consecutive decode failures within value",
    Buffer.from([97, 32, 110, 61, 118, 255, 254, 128, 120]),
    [["invalid_syntax", "invalid_encoding", 5, 8]],
    ["attribute_value"],
  ],
  [
    "consecutive decode failures within an ignored suffix",
    Buffer.from([97, 32, 110, 0, 255, 254, 128, 0]),
    [["invalid_syntax", "invalid_encoding", 4, 7]],
    ["ignored_suffix"],
  ],
  [
    "decode failures in a quoted macro suffix stop at the closing quote",
    Buffer.from([34, 91, 97, 116, 116, 114, 93, 97, 32, 255, 254, 98, 34, 113]),
    [["invalid_syntax", "invalid_encoding", 9, 11]],
    ["ignored_suffix"],
  ],
  [
    "consecutive decode failures after glob escape",
    Buffer.from([92, 255, 254, 128, 98]),
    [["invalid_syntax", "invalid_encoding", 1, 4]],
    ["pattern"],
  ],
  [
    "consecutive decode failures cancel C quoting after a backslash",
    Buffer.from([34, 92, 255, 254, 128, 98, 34]),
    [["invalid_syntax", "invalid_encoding", 2, 5]],
    ["pattern"],
  ],
  [
    "consecutive decode failures stay inside the character set",
    Buffer.from([91, 97, 255, 254, 128, 93]),
    [["invalid_syntax", "invalid_encoding", 2, 5]],
    ["character_set"],
  ],
  [
    "consecutive decode failures after three backslashes in a literal quote pattern",
    Buffer.from([34, 92, 92, 92, 255, 254, 128, 34]),
    [["invalid_syntax", "invalid_encoding", 4, 7]],
    ["pattern"],
  ],
  [
    "consecutive decode failures stop before a character class delimiter",
    Buffer.from([91, 91, 58, 100, 255, 254, 128, 58, 93, 93]),
    [["invalid_syntax", "invalid_encoding", 4, 7]],
    ["character_class"],
  ],
];
for (const [name, source, expected, expectedOwners] of encodingCases)
  test(`gitattributes: ${name}`, () => {
    const tree = parse(source);
    assert.deepEqual(issues(tree), expected);
    assert.deepEqual(owners(tree), expectedOwners);
    for (const node of tree.filter(({ kind }) => kind === "syntax_issue"))
      assert.equal(node.field, "issue");
  });

function terminals(node) {
  return node.childCount
    ? node.children.flatMap(terminals)
    : [[node.type, node.startIndex, node.endIndex]];
}

for (const { name, source, expected } of [
  {
    name: "one comment body",
    source: "#a日本😀éz\n",
    expected: [
      ["comment_marker", 0, 1],
      ["comment_text", 1, 8],
      ["line_ending", 8, 9],
    ],
  },
  {
    name: "a glob literal",
    source: "a😀b",
    expected: [["glob_literal", 0, 4]],
  },
  {
    name: "an escaped character",
    source: "\\😀b",
    expected: [
      ["escape", 0, 3],
      ["glob_literal", 3, 4],
    ],
  },
  {
    name: "set characters and range endpoints",
    source: "[😀a-😁]",
    expected: [
      ["set_open", 0, 1],
      ["set_text", 1, 3],
      ["range_character", 3, 4],
      ["range_operator", 4, 5],
      ["range_character", 5, 7],
      ["set_close", 7, 8],
    ],
  },
  {
    name: "a class name and its decode failures",
    source: "[[:😀\ud83d\ud83d:]]",
    expected: [
      ["set_open", 0, 1],
      ["[", 1, 2],
      [":", 2, 3],
      ["class_name", 3, 5],
      ["invalid_encoding", 5, 7],
      [":", 7, 8],
      ["]", 8, 9],
      ["set_close", 9, 10],
    ],
  },
  {
    name: "glob literals between decode failures",
    source: "a\ude00\ud83d😀b\ud83d",
    expected: [
      ["glob_literal", 0, 1],
      ["invalid_encoding", 1, 3],
      ["glob_literal", 3, 6],
      ["invalid_encoding", 6, 7],
    ],
  },
  {
    name: "a set character after decode failures",
    source: "[\\\ud83d\ud83d😀]",
    expected: [
      ["set_open", 0, 1],
      ["invalid_encoding", 2, 4],
      ["set_text", 4, 6],
      ["set_close", 6, 7],
    ],
  },
  {
    name: "a quoted glob literal",
    source: '"a😀\ud83d"',
    expected: [
      ["quote_open", 0, 1],
      ["glob_literal", 1, 4],
      ["invalid_encoding", 4, 5],
      ["quote_close", 5, 6],
    ],
  },
  {
    name: "an attribute name and value",
    source: "* a😀\ud83d\ud83d=b😀",
    expected: [
      ["wildcard", 0, 1],
      ["name_text", 2, 3],
      ["invalid_name_character", 3, 5],
      ["invalid_encoding", 5, 7],
      ["assignment_operator", 7, 8],
      ["value_text", 8, 11],
    ],
  },
  {
    name: "a macro name",
    source: "[attr]a\ud83d😀",
    expected: [
      ["macro_marker", 0, 6],
      ["name_text", 6, 7],
      ["invalid_encoding", 7, 8],
      ["invalid_name_character", 8, 10],
    ],
  },
]) {
  for (const bufferSize of [2, 3]) {
    test(`gitattributes: UTF-16 input with bufferSize ${bufferSize} preserves ${name}`, () => {
      const parser = new Parser();
      parser.setLanguage(language);
      const { rootNode } = parser.parse(source, null, { bufferSize });
      assert.equal(rootNode.hasError, false);
      assert.deepEqual(terminals(rootNode), expected);
    });
  }
}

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
