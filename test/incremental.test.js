import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyEdits,
  assertIncrementalEqualsFresh,
  parse,
} from "./support/parser.js";

function assertEditHistory({ source, edits }) {
  for (let count = 1; count <= edits.length; count++) {
    const history = edits.slice(0, count);
    assertIncrementalEqualsFresh(source, history, applyEdits(source, history));
  }
}

const editCases = [
  {
    name: "change a quoted character to an encoded wildcard and restore it",
    source: String.raw`"abc\141def" text`,
    edits: [
      { byte: 5, deleteBytes: 3, insert: "052" },
      { byte: 5, deleteBytes: 3, insert: "141" },
    ],
  },
  {
    name: "change the first star from a recursive component to three ordinary wildcards and back",
    source: "a/***/b",
    edits: [
      { byte: 2, deleteBytes: 0, insert: "x" },
      { byte: 2, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "split a UTF-8 character",
    source: "éx",
    edits: [{ byte: 1, deleteBytes: 1, insert: "" }],
  },
  {
    name: "repair a decode failure",
    source: Buffer.from([97, 255, 98]),
    edits: [{ byte: 1, deleteBytes: 1, insert: "é" }],
  },
  {
    name: "extend the content before a NUL and then remove the NUL",
    source: '"a\0b" c\nd e',
    edits: [
      { byte: 2, deleteBytes: 0, insert: '" ' },
      { byte: 2, deleteBytes: 2, insert: "" },
      { byte: 2, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "insert BOM at the start",
    source: "a\n",
    edits: [{ byte: 0, deleteBytes: 0, insert: "\uFEFF" }],
  },
  {
    name: "remove a leading BOM",
    source: "\uFEFFa",
    edits: [{ byte: 0, deleteBytes: 3, insert: "" }],
  },
  {
    name: "empty an encoded class name",
    source: String.raw`"[\133:digit:\135]"`,
    edits: [{ byte: 7, deleteBytes: 5, insert: "" }],
  },
  {
    name: "fill an empty encoded class name",
    source: String.raw`"[\133::\135]"`,
    edits: [{ byte: 7, deleteBytes: 0, insert: "digit" }],
  },
  {
    name: "change an encoded class into a range upper bracket",
    source: '"[A\\133:digit:]]" text',
    edits: [{ byte: 3, deleteBytes: 0, insert: "-" }],
  },
  {
    name: "restore an encoded class from a range upper bracket",
    source: '"[A-\\133:digit:]]" text',
    edits: [{ byte: 3, deleteBytes: 1, insert: "" }],
  },
  {
    name: "turn a quoted pattern into an encoded macro definition",
    source: String.raw`"\133attr)\146oo" text`,
    edits: [{ byte: 9, deleteBytes: 1, insert: "]" }],
  },
  {
    name: "removing the closing quote turns a macro into an ordinary glob",
    source: '"[attr]foo" text',
    edits: [{ byte: 10, deleteBytes: 1, insert: "" }],
  },
  {
    name: "replace class delimiters with ordinary equal signs",
    source: "[[:digit:]]",
    edits: [
      { byte: 2, deleteBytes: 1, insert: "=" },
      { byte: 8, deleteBytes: 1, insert: "=" },
    ],
  },
  {
    name: "delete and restore a bracket inside a set",
    source: "[[.a.]-[.z.]]",
    edits: [
      { byte: 7, deleteBytes: 1, insert: "" },
      { byte: 7, deleteBytes: 0, insert: "[" },
    ],
  },
  {
    name: "replace an octal delimiter with its literal spelling",
    source: String.raw`"[\133\056a\056\135]"`,
    edits: [
      { byte: 6, deleteBytes: 4, insert: "." },
      { byte: 8, deleteBytes: 4, insert: "." },
    ],
  },
  {
    name: "complete an escape",
    source: "a\\",
    edits: [{ byte: 2, deleteBytes: 0, insert: "*" }],
  },
  {
    name: "end an incomplete escape line",
    source: "a\\",
    edits: [{ byte: 2, deleteBytes: 0, insert: "\nnext" }],
  },
  {
    name: "complete an unclosed character set",
    source: "[abc",
    edits: [{ byte: 4, deleteBytes: 0, insert: "]" }],
  },
  {
    name: "reopen a set",
    source: "[abc]",
    edits: [{ byte: 4, deleteBytes: 1, insert: "" }],
  },
  {
    name: "change a comment to a pattern",
    source: "# abc",
    edits: [{ byte: 0, deleteBytes: 1, insert: "!" }],
  },
  {
    name: "insert negation before a recursive wildcard",
    source: "**/a",
    edits: [{ byte: 0, deleteBytes: 0, insert: "!" }],
  },
  {
    name: "change an asterisk context",
    source: "a**/",
    edits: [{ byte: 0, deleteBytes: 1, insert: "" }],
  },
  {
    name: "turn a range into literal text",
    source: "[a-z]",
    edits: [{ byte: 2, deleteBytes: 1, insert: "" }],
  },
  {
    name: "turn class into set text",
    source: '"[[:alpha:]]" text',
    edits: [{ byte: 2, deleteBytes: 1, insert: "" }],
  },
  {
    name: "split and merge decode failures inside a quoted macro name",
    source: Buffer.concat([
      Buffer.from('"[attr]a'),
      Buffer.from([255, 254, 128]),
      Buffer.from('b" text'),
    ]),
    edits: [
      { byte: 9, deleteBytes: 0, insert: "x" },
      { byte: 9, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "change a valid name escape to an invalid name character and back",
    source: String.raw`"[attr]a\141b" text`,
    edits: [
      { byte: 9, deleteBytes: 3, insert: "044" },
      { byte: 9, deleteBytes: 3, insert: "141" },
    ],
  },
  {
    name: "replace pattern separators with VT and FF and restore them",
    source: "a b text",
    edits: [
      { byte: 1, deleteBytes: 1, insert: "\v" },
      { byte: 1, deleteBytes: 1, insert: "\f" },
      { byte: 1, deleteBytes: 1, insert: " " },
    ],
  },
  {
    name: "replace attribute separators with VT and FF and restore them",
    source: "a value=x other",
    edits: [
      { byte: 9, deleteBytes: 1, insert: "\v" },
      { byte: 9, deleteBytes: 1, insert: "\f" },
      { byte: 9, deleteBytes: 1, insert: " " },
    ],
  },
  {
    name: "replace comment indentation with VT and FF and restore it",
    source: " #note",
    edits: [
      { byte: 0, deleteBytes: 1, insert: "\v" },
      { byte: 0, deleteBytes: 1, insert: "\f" },
      { byte: 0, deleteBytes: 1, insert: " " },
    ],
  },
  {
    name: "make trailing spaces significant",
    source: "a  ",
    edits: [{ byte: 3, deleteBytes: 0, insert: "b" }],
  },
  {
    name: "closing a quotation moves the first attribute into the pattern",
    source: '"a b text',
    edits: [{ byte: 4, deleteBytes: 0, insert: '"' }],
  },
  {
    name: "removing the closing quote exposes a second attribute",
    source: '"a b" text',
    edits: [{ byte: 4, deleteBytes: 1, insert: "" }],
  },
  {
    name: "complete octal and closing quote",
    source: String.raw`"\12`,
    edits: [{ byte: 4, deleteBytes: 0, insert: '3" text' }],
  },
  {
    name: "turn octal literal into wildcard",
    source: String.raw`"\141" text`,
    edits: [{ byte: 2, deleteBytes: 3, insert: "052" }],
  },
  {
    name: "complete a set containing the letters of a macro marker",
    source: "[attr name -text",
    edits: [{ byte: 5, deleteBytes: 0, insert: "]" }],
  },
  {
    name: "adding and removing a name switches between a set and a macro",
    source: "[attr] q",
    edits: [
      { byte: 6, deleteBytes: 0, insert: "a" },
      { byte: 6, deleteBytes: 1, insert: "" },
    ],
  },
  {
    name: "a late invalid escape cancels quoting across whitespace",
    source: '"a b\\t"q',
    edits: [
      { byte: 5, deleteBytes: 1, insert: "q" },
      { byte: 5, deleteBytes: 1, insert: "t" },
    ],
  },
  {
    name: "an encoded separator moves the rest of the macro name into the ignored suffix",
    source: '"[attr]a\\141b"q',
    edits: [
      { byte: 9, deleteBytes: 3, insert: "040" },
      { byte: 9, deleteBytes: 3, insert: "141" },
    ],
  },
  {
    name: "fill an empty attribute name",
    source: "a -",
    edits: [{ byte: 3, deleteBytes: 0, insert: "text" }],
  },
  {
    name: "remove attribute modifier before assignment",
    source: "a -text=auto",
    edits: [{ byte: 2, deleteBytes: 1, insert: "" }],
  },
  {
    name: "preserve a quoted bracket after earlier lookahead",
    source: String.raw`"[\133"`,
    edits: [{ byte: 6, deleteBytes: 0, insert: "]" }],
  },
  {
    name: "turn CRLF into bare CR",
    source: "a\r\nb",
    edits: [{ byte: 2, deleteBytes: 1, insert: "" }],
  },
  {
    name: "split and join attribute rules",
    source: "a text b -diff",
    edits: [
      { byte: 6, deleteBytes: 1, insert: "\n" },
      { byte: 6, deleteBytes: 1, insert: " " },
    ],
  },
];
for (const entry of editCases) {
  test(`gitattributes: ${entry.name}`, () => {
    assertEditHistory(entry);
  });
}

for (const [owner, prefix, suffix] of [
  ["pattern", "a", "b text"],
  ["name", "a na", "me"],
  ["value", "a key=", "x"],
  ["comment", "# a", "b"],
  ["class", "[[:di", ":]] text"],
]) {
  for (const bom of ["", "\uFEFF"]) {
    test(`gitattributes: splitting the character after a decoding failure merges the issue in ${owner}${bom && " after a BOM"}`, () => {
      const offset = Buffer.byteLength(bom + prefix);
      const source = Buffer.concat([
        Buffer.from(bom + prefix),
        Buffer.from([255]),
        Buffer.from(`é${suffix}`),
      ]);
      const edits = [{ byte: offset + 2, deleteBytes: 1, insert: "" }];
      const incremental = assertIncrementalEqualsFresh(
        source,
        edits,
        applyEdits(source, edits),
      );
      assert.deepEqual(
        incremental
          .filter(({ kind }) => kind === "syntax_issue")
          .map(({ start, end }) => [start, end]),
        [[offset, offset + 2]],
      );
    });
  }
}

test("gitattributes: replacing and restoring an octal byte preserves incremental parsing", () => {
  const source = String.raw`"[\303\251-z]"`;
  const original = parse(source);
  const edits = [{ byte: 3, deleteBytes: 3, insert: "377" }];
  assert.deepEqual(parse(source, edits), parse(String.raw`"[\377\251-z]"`));
  edits.push({ byte: 3, deleteBytes: 3, insert: "303" });
  assert.deepEqual(parse(source, edits), original);
});

test("gitattributes: fixed-seed generated histories preserve source structure and issue ranges", () => {
  const seed = 0x731dac9;
  const historiesPerInput = 2;
  const editsPerHistory = 4;
  const maxDeletedBytes = 3;
  const lcgMultiplier = 1_664_525;
  const lcgIncrement = 1_013_904_223;
  let state = seed;
  const next = (maximum) => {
    state = (Math.imul(state, lcgMultiplier) + lcgIncrement) >>> 0;
    return state % maximum;
  };
  const alphabet = 'ab []!:.*?\\/\n\r\t-^=é"0127';
  const seeds = [
    "",
    "# comment\n**/a text !diff\n",
    "[a-z] text=auto \r\n",
    "[[:alpha:]]",
    "foo\\",
    '[attr]binary -diff -text\n"a\\12',
    String.raw`"\133attr]\146oo" text`,
    String.raw`"[[:a\q:]]" text`,
  ];
  const historyCount = seeds.length * historiesPerInput;
  for (let sample = 0; sample < historyCount; sample++) {
    const source = seeds[sample % seeds.length];
    let bytes = Buffer.from(source);
    const edits = [];
    for (let step = 0; step < editsPerHistory; step++) {
      const byte = next(bytes.length + 1);
      const edit = {
        byte,
        deleteBytes: Math.min(next(maxDeletedBytes + 1), bytes.length - byte),
        insert: alphabet[next(alphabet.length)],
      };
      edits.push(edit);
      bytes = applyEdits(bytes, [edit]);
    }
    assertEditHistory({ source, edits });
  }
});

for (const newline of ["\n", "\r\n"]) {
  const tail = "tail1 text\ntail2 -diff\n".replaceAll("\n", newline);
  for (const prefix of ["", "before text\n".replaceAll("\n", newline)]) {
    for (const line of [
      '"quoted pattern" text',
      "[abc] text",
      "[attr]macro -diff",
      "*.c name=value",
    ]) {
      test(`gitattributes: truncating ${JSON.stringify(line)} before ${JSON.stringify(newline)} preserves adjacent entries with prefix ${JSON.stringify(prefix)}`, () => {
        const initial = prefix + line + newline + tail;
        const original = parse(initial);
        for (let cut = 0; cut < line.length; cut++) {
          const source = prefix + line.slice(0, cut) + newline + tail;
          const edits = [
            {
              byte: prefix.length + cut,
              deleteBytes: line.length - cut,
              insert: "",
            },
          ];
          const tree = assertIncrementalEqualsFresh(initial, edits, source);
          const boundary = prefix.length + cut + newline.length;
          if (prefix) {
            assert.deepEqual(
              tree
                .filter(
                  (node) => node.parent === 0 && node.start < prefix.length,
                )
                .map(({ kind, start, end }) => [kind, start, end]),
              [["attribute_rule", 0, prefix.length]],
              source,
            );
          }
          assert.deepEqual(
            tree
              .filter((node) => node.parent === 0 && node.start >= boundary)
              .map(({ kind, start, end }) => [
                kind,
                start - boundary,
                end - boundary,
              ]),
            [
              ["attribute_rule", 0, 10 + newline.length],
              ["attribute_rule", 10 + newline.length, tail.length],
            ],
            source,
          );
          for (const node of tree.filter(
            (node) => node.kind === "syntax_issue",
          )) {
            assert.ok(
              node.start >= prefix.length && node.end <= boundary,
              source,
            );
          }
          assert.deepEqual(
            parse(initial, [
              ...edits,
              {
                byte: prefix.length + cut,
                deleteBytes: 0,
                insert: line.slice(cut),
              },
            ]),
            original,
            source,
          );
        }
      });
    }
  }
}
