import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-gitattributes";
import Parser from "tree-sitter";
import { root } from "../scripts/tree-sitter.js";
import nodeTypes from "../src/node-types.json" with { type: "json" };
import { issues, leaves, parseCst } from "./support/cst.js";
import { parse } from "./support/parser.js";

function owners(nodes) {
  return nodes
    .filter(({ kind }) => kind === "syntax_issue")
    .map(({ parent }) => nodes[parent].kind);
}

function parseCorpus(text) {
  const sections = text.split("==================\n");
  assert.equal(sections.shift(), "", "corpus must begin with a header");
  assert.equal(sections.length % 2, 0, "corpus headers must be paired");
  const cases = [];
  for (let index = 0; index < sections.length; index += 2) {
    const [name, ...attributes] = sections[index].trimEnd().split("\n");
    assert.ok(name, "corpus case must have a name");
    for (const attribute of attributes) {
      assert.ok(
        attribute === ":cst" || attribute === ":error",
        `unsupported corpus attribute: ${attribute}`,
      );
    }
    const body = sections[index + 1];
    const end = body.lastIndexOf("\n---\n");
    assert.notEqual(end, -1, `${name}: missing output separator`);
    const input = body.slice(0, end);
    const source = input.endsWith("\r") ? input.slice(0, -1) : input;
    cases.push({ name, source });
  }
  return cases;
}

const corpusDirectory = join(root, "test/corpus");
for (const file of readdirSync(corpusDirectory).sort()) {
  assert.ok(file.endsWith(".txt"), `unexpected corpus entry: ${file}`);
  const entries = parseCorpus(
    readFileSync(join(corpusDirectory, file), "utf8"),
  );
  for (const { name, source } of entries) {
    test(`gitattributes: corpus source coverage issue structure and fresh determinism: ${file}: ${name}`, () => {
      const tree = parse(source);
      if (issues(tree).length === 0) {
        const bytes = Buffer.from(source);
        const parents = new Set(tree.map(({ parent }) => parent));
        const terminal = tree.filter((_, index) => !parents.has(index));
        let end = source.startsWith("\uFEFF") ? 3 : 0;
        for (const node of terminal) {
          assert.ok(node.start >= end);
          assert.match(
            bytes.subarray(end, node.start).toString(),
            /^[ \t\r]*$/,
          );
          end = node.end;
        }
        assert.match(bytes.subarray(end).toString(), /^[ \t\r]*$/);
      }
      for (const node of tree.filter(({ kind }) => kind === "syntax_issue")) {
        assert.equal(node.field, "issue");
      }
      assert.deepEqual(parse(source), tree);
    });
  }
}

test("gitattributes: corpus inputs retain BOM NUL whitespace and line endings", () => {
  const text = [
    "==================\nEmpty\n==================\n\n---\n(document)\n\n",
    "==================\nLayout\n:cst\n==================\n",
    "\uFEFF \t\v\f\r\n---\na text\n\n\n---\nignored output\n\n",
    "==================\nNUL\n:cst\n==================\n",
    "\0=\0\n---\nignored output\n\n",
    "==================\nFinal CR\n:cst\n==================\n",
    "a text\r\r\n---\nignored output\n",
  ].join("");
  assert.deepEqual(parseCorpus(text), [
    { name: "Empty", source: "" },
    { name: "Layout", source: "\uFEFF \t\v\f\r\n---\na text\n\n" },
    { name: "NUL", source: "\0=\0" },
    { name: "Final CR", source: "a text\r" },
  ]);
});

test("gitattributes: corpus input reader rejects unsupported conditions and framing", () => {
  for (const text of [
    "not a corpus file",
    "==================\nUnclosed header\n",
    "==================\nSkipped\n:skip\n==================\na text\n---\n",
    "==================\nNo separator\n==================\na text\n",
  ]) {
    assert.throws(() => parseCorpus(text), { code: "ERR_ASSERTION" }, text);
  }
});

test("gitattributes: public issue nodes have one outcome and one reason", () => {
  const issue = nodeTypes.find(({ type }) => type === "syntax_issue");
  assert.ok(issue);
  assert.ok(issue.children);
  assert.equal(issue.children.required, true);
  assert.equal(issue.children.multiple, false);
  assert.deepEqual(
    issue.children.types.map(({ type }) => type),
    ["incomplete_syntax", "invalid_syntax"],
  );
  for (const { type } of issue.children.types) {
    const outcome = nodeTypes.find((node) => node.type === type);
    assert.ok(outcome, type);
    assert.ok(outcome.children, type);
    assert.equal(outcome.children.required, true);
    assert.equal(outcome.children.multiple, false);
    for (const child of outcome.children.types) {
      const reason = nodeTypes.find((node) => node.type === child.type);
      assert.ok(reason, child.type);
      if (child.type === "invalid_name_character") {
        assert.ok(reason.children);
        assert.equal(reason.children.multiple, false);
        assert.deepEqual(reason.children.types, [
          { type: "quoted_escape", named: true },
        ]);
      } else {
        assert.equal(reason.children, undefined);
      }
    }
  }
});

test("gitattributes: compound delimiters are anonymous and have no opening or closing fields", () => {
  for (const type of ["[", "]", ":"]) {
    assert.equal(nodeTypes.find((node) => node.type === type)?.named, false);
  }
  const node = nodeTypes.find(({ type }) => type === "character_class");
  assert.ok(node);
  assert.ok(node.fields);
  assert.deepEqual(Object.keys(node.fields), ["issue", "name"]);
});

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

test("gitattributes: ten thousand independent attribute lines parse without issues", () => {
  const lineCount = 10_000;
  const source = "**/node_modules/ -text\n".repeat(lineCount);
  assert.deepEqual(issues(parse(source)), []);
});

test("gitattributes: CST helpers preserve fields, anonymous nodes and UTF-8 ranges across CRLF", () => {
  const source = "é0123456789\r\n[[:x:]] a=b";
  const text = [
    "0:0  - 1:11   document",
    "0:0  - 1:0      attribute_rule",
    "0:0  - 0:12       pattern: pattern",
    "0:0  - 0:12         glob_literal `é0123456789`",
    "0:12 - 1:0        line_ending",
    "0:12 - 0:14         `\\r\\n`",
    "1:0  - 1:11     attribute_rule",
    "1:0  - 1:7        pattern: pattern",
    "1:0  - 1:7          character_set",
    "1:0  - 1:1            opening: set_open `[`",
    "1:1  - 1:6            character_class",
    '1:1  - 1:2              "["',
    '1:2  - 1:3              ":"',
    "1:3  - 1:4              name: class_name `x`",
    '1:4  - 1:5              ":"',
    '1:5  - 1:6              "]"',
    "1:6  - 1:7            closing: set_close `]`",
    "1:8  - 1:11       attribute",
    "1:8  - 1:9          name: attribute_name",
    "1:8  - 1:9            name_text `a`",
    "1:9  - 1:10         operator: assignment_operator `=`",
    "1:10 - 1:11         value: attribute_value",
    "1:10 - 1:11           value_text `b`",
  ].join("\n");
  const nodes = parseCst(text, source);
  assert.deepEqual(nodes, [
    { kind: "document", field: null, start: 0, end: 25, parent: null },
    { kind: "attribute_rule", field: null, start: 0, end: 14, parent: 0 },
    { kind: "pattern", field: "pattern", start: 0, end: 12, parent: 1 },
    { kind: "glob_literal", field: null, start: 0, end: 12, parent: 2 },
    { kind: "line_ending", field: null, start: 12, end: 14, parent: 1 },
    { kind: "attribute_rule", field: null, start: 14, end: 25, parent: 0 },
    { kind: "pattern", field: "pattern", start: 14, end: 21, parent: 5 },
    { kind: "character_set", field: null, start: 14, end: 21, parent: 6 },
    { kind: "set_open", field: "opening", start: 14, end: 15, parent: 7 },
    { kind: "character_class", field: null, start: 15, end: 20, parent: 7 },
    { kind: "[", field: null, start: 15, end: 16, parent: 9 },
    { kind: ":", field: null, start: 16, end: 17, parent: 9 },
    { kind: "class_name", field: "name", start: 17, end: 18, parent: 9 },
    { kind: ":", field: null, start: 18, end: 19, parent: 9 },
    { kind: "]", field: null, start: 19, end: 20, parent: 9 },
    { kind: "set_close", field: "closing", start: 20, end: 21, parent: 7 },
    { kind: "attribute", field: null, start: 22, end: 25, parent: 5 },
    { kind: "attribute_name", field: "name", start: 22, end: 23, parent: 16 },
    { kind: "name_text", field: null, start: 22, end: 23, parent: 17 },
    {
      kind: "assignment_operator",
      field: "operator",
      start: 23,
      end: 24,
      parent: 16,
    },
    { kind: "attribute_value", field: "value", start: 24, end: 25, parent: 16 },
    { kind: "value_text", field: null, start: 24, end: 25, parent: 20 },
  ]);
  assert.deepEqual(leaves(source, nodes), [
    ["glob_literal", "é0123456789"],
    ["line_ending", "\r\n"],
    ["set_open", "["],
    ["[", "["],
    [":", ":"],
    ["class_name", "x"],
    [":", ":"],
    ["]", "]"],
    ["set_close", "]"],
    ["name_text", "a"],
    ["assignment_operator", "="],
    ["value_text", "b"],
  ]);
});

test("gitattributes: CST helpers reject truncated roots and native recovery nodes", () => {
  assert.throws(() => parseCst("0:0 - 0:1   document", "é"));
  for (const kind of ["ERROR", "MISSING"]) {
    const text = `0:0 - 0:1   document\n0:0 - 0:1     ${kind}`;
    assert.throws(() => parseCst(text, "a"));
  }
});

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
