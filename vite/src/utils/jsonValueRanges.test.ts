import { describe, expect, it } from "bun:test";
import { GeoPoint, Timestamp } from "firebase/firestore";
import { DocRef } from "firestore-serializers";
import { IDocData } from "@/types/ClientDocumentSnapshot";
import {
  addSpecialTag,
  applyContentChangesToTags,
  createTagTrackerState,
  ISpecialFieldRange,
  ITextEditChange,
  parseEditorDocument,
  scanJsonValueRanges,
  serializeDocForEditor,
} from "./jsonValueRanges";

const at = new Timestamp(1700000000, 123456000);
const place = new GeoPoint(-12.5, -0.25);
const ref = new DocRef("users/u1");
const AT_TEXT = '"2023-11-14T22:13:20.123456Z"';
const REF_TEXT = '"users/u1"';
const NEW_TIME = new Timestamp(1704067200, 0);

const doc = (data: Record<string, unknown>) => data as IDocData;

const baseDoc = () =>
  doc({
    at,
    count: 1,
    list: [ref, "x"],
    literal: "__GeoPoint__1###2",
    nested: { "a.b": { place } },
  });

const change = (
  text: string,
  find: string,
  replacement: string
): ITextEditChange => {
  const rangeOffset = text.indexOf(find);
  if (rangeOffset < 0) {
    throw new Error(`${find} not found`);
  }
  return { rangeOffset, rangeLength: find.length, text: replacement };
};

const insertAt = (rangeOffset: number, text: string): ITextEditChange => ({
  rangeOffset,
  rangeLength: 0,
  text,
});

const applyEdits = (text: string, changes: ITextEditChange[]) =>
  [...changes]
    .sort((a, b) => b.rangeOffset - a.rangeOffset)
    .reduce(
      (result, { rangeOffset, rangeLength, text: inserted }) =>
        result.slice(0, rangeOffset) +
        inserted +
        result.slice(rangeOffset + rangeLength),
      text
    );

const openEditor = (data: IDocData) => {
  const loaded = serializeDocForEditor(data);
  let text = loaded.text;
  let state = createTagTrackerState(text, loaded.specialFields);
  return {
    get text() {
      return text;
    },
    get tags() {
      return state.tags;
    },
    edit(...changes: ITextEditChange[]) {
      text = applyEdits(text, changes);
      state = applyContentChangesToTags(state, changes, text);
    },
    addTag(tag: ISpecialFieldRange) {
      state = addSpecialTag(state, text, tag);
    },
    parse() {
      return parseEditorDocument(text, state.tags);
    },
    data(): any {
      const result = parseEditorDocument(text, state.tags);
      if (!result.ok) {
        throw new Error(JSON.stringify(result));
      }
      return result.data;
    },
  };
};

const expectTimestamp = (value: unknown, expected: Timestamp) => {
  expect(value).toBeInstanceOf(Timestamp);
  expect((value as Timestamp).isEqual(expected)).toBe(true);
};

describe("scanJsonValueRanges", () => {
  it("records every value with its path and offsets", () => {
    const text = '{"a": [1, {"b": null}], "k\\u00e9\\"y": true, "c": "x\\ny"}';
    const nodes = scanJsonValueRanges(text);

    expect(
      nodes.map(({ path, start, end }) => [path, text.slice(start, end)])
    ).toEqual([
      [[], text],
      [["a"], '[1, {"b": null}]'],
      [["a", 0], "1"],
      [["a", 1], '{"b": null}'],
      [["a", 1, "b"], "null"],
      [['ké"y'], "true"],
      [["c"], '"x\\ny"'],
    ]);
    expect(nodes[0].value).toEqual(JSON.parse(text));
  });

  it("measures offsets in UTF-16 code units", () => {
    const text = '{"e": "😀", "n": -1.5e3, "f": false}';
    const nodes = scanJsonValueRanges(text);

    expect(nodes.map(({ start, end }) => text.slice(start, end))).toEqual([
      text,
      '"😀"',
      "-1.5e3",
      "false",
    ]);
    expect(nodes[2].value).toBe(-1500);
  });

  it.each([
    ["empty input", ""],
    ["whitespace only", "  \n"],
    ["a trailing token", '{"a": 1} x'],
    ["a trailing comma in an object", '{"a": 1,}'],
    ["a trailing comma in an array", '{"a": [1,]}'],
    ["a line comment", '{"a": 1 // c\n}'],
    ["a block comment", '/* c */ {"a": 1}'],
    ["a leading zero", '{"a": 01}'],
    ["a negative leading zero", '{"a": -01}'],
    ["a hex escape", '{"a": "\\x41"}'],
    ["a short unicode escape", '{"a": "\\u123"}'],
    ["an unknown escape", '{"a": "\\a"}'],
    ["a raw newline in a string", '{"a": "line\nbreak"}'],
    ["a raw tab in a string", '{"a": "tab\there"}'],
    ["an unterminated string", '{"a": "open}'],
    ["an unterminated object", '{"a": 1'],
    ["an unterminated array", '{"a": [1, 2'],
  ])("rejects %s", (_, text) => {
    expect(() => scanJsonValueRanges(text)).toThrow();
    expect(parseEditorDocument(text, [])).toEqual({
      ok: false,
      syntaxError: true,
      errors: [],
      snappedTags: [],
    });
  });
});

describe("serializeDocForEditor and parseEditorDocument", () => {
  it("round trips special values, dotted keys and strings that look like old encodings", () => {
    const data = doc({ ...baseDoc(), old: "__Timestamp__0" });
    const { text, specialFields } = serializeDocForEditor(data);

    expect(
      specialFields.map(({ start, end, type }) => [
        type,
        text.slice(start, end),
      ])
    ).toEqual([
      ["timestamp", AT_TEXT],
      ["reference", REF_TEXT],
      ["geopoint", '"-12.5, -0.25"'],
    ]);
    expect(text).toContain('"literal": "__GeoPoint__1###2"');

    const result = parseEditorDocument(text, specialFields);
    if (!result.ok) {
      throw new Error(JSON.stringify(result));
    }
    const parsed = result.data as any;
    expect(parsed).toEqual(data);
    expectTimestamp(parsed.at, at);
    expect(parsed.list[0]).toBeInstanceOf(DocRef);
    expect(parsed.nested["a.b"].place).toBeInstanceOf(GeoPoint);
    expect(parsed.literal).toBe("__GeoPoint__1###2");
    expect(parsed.old).toBe("__Timestamp__0");
  });

  it("matches a collapsed tag to the value after whitespace only when collapsing is allowed", () => {
    const text = '{"at":   "2024-01-01T00:00:00Z"}';
    const collapsed = { start: 6, end: 6, type: "timestamp" as const };

    const allowed = parseEditorDocument(text, [
      { ...collapsed, allowCollapsed: true },
    ]);
    const notAllowed = parseEditorDocument(text, [
      { ...collapsed, allowCollapsed: false },
    ]);
    const omitted = parseEditorDocument(text, [collapsed]);

    expectTimestamp((allowed as any).data.at, NEW_TIME);
    expect((notAllowed as any).data.at).toBe("2024-01-01T00:00:00Z");
    expect((omitted as any).data.at).toBe("2024-01-01T00:00:00Z");
  });

  it("does not match a collapsed tag to an earlier sibling", () => {
    const text = '{"at": "2024-01-01T00:00:00Z"   }';
    const offset = text.indexOf("Z") + 3;

    const result = parseEditorDocument(text, [
      { start: offset, end: offset, type: "timestamp", allowCollapsed: true },
    ]);

    expect(result).toEqual({
      ok: true,
      data: doc({ at: "2024-01-01T00:00:00Z" }),
      snappedTags: [],
    });
  });

  it("ignores a tag outside the text", () => {
    const result = parseEditorDocument('{"a": "x"}', [
      { start: 100, end: 110, type: "reference" },
    ]);

    expect(result).toEqual({
      ok: true,
      data: doc({ a: "x" }),
      snappedTags: [],
    });
  });

  it("keeps the first of two tags on the same value", () => {
    const text = '{"at": "2024-01-01T00:00:00Z"}';
    const start = text.indexOf('"2024');
    const end = text.length - 1;

    const result = parseEditorDocument(text, [
      { start, end, type: "timestamp" },
      { start: start + 1, end: end - 1, type: "geopoint" },
    ]);

    expect(result.snappedTags).toEqual([{ start, end, type: "timestamp" }]);
    expectTimestamp((result as any).data.at, NEW_TIME);
  });

  it.each([
    ["an array", "[]"],
    ["a string", '"x"'],
  ])("rejects %s at the root", (_, text) => {
    expect(parseEditorDocument(text, [])).toEqual({
      ok: false,
      syntaxError: false,
      errors: [
        {
          start: 0,
          end: text.length,
          message: "Document must be a JSON object",
        },
      ],
      snappedTags: [],
    });
  });
});

describe("tag tracking across edits", () => {
  it("keeps the type when a value is edited to something invalid", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, 'Z"', 'Zx"'));

    const result = editor.parse();
    const valueStart = editor.text.indexOf('"2023');
    const valueEnd = editor.text.indexOf('Zx"') + 3;
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors).toEqual([
      {
        start: valueStart,
        end: valueEnd,
        message: expect.stringContaining("timestamp"),
      },
    ]);
  });

  it.each([
    ["a number", "1"],
    ["null", "null"],
    ["a map", "{}"],
    ["an array", "[1]"],
  ])("reports a timestamp replaced by %s", (_, replacement) => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, AT_TEXT, replacement));

    const result = editor.parse();
    const start = editor.text.indexOf(`"at": ${replacement}`) + 6;
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors).toEqual([
      {
        start,
        end: start + replacement.length,
        message: "A timestamp value must be a string",
      },
    ]);
  });

  it("keeps the type when its key is renamed", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, '"at"', '"when"'));

    const data = editor.data();
    expectTimestamp(data.when, at);
    expect(data.at).toBeUndefined();
  });

  it("moves the tag with its element when an array element is inserted or removed before it", () => {
    const editor = openEditor(doc({ list: ["x", ref] }));
    editor.edit(change(editor.text, '"x"', '"y",\n    "x"'));

    const inserted = editor.data();
    expect(inserted.list.slice(0, 2)).toEqual(["y", "x"]);
    expect(inserted.list[2]).toBeInstanceOf(DocRef);

    editor.edit(change(editor.text, '"y",\n    "x",\n    ', ""));

    const removed = editor.data();
    expect(removed.list).toHaveLength(1);
    expect(removed.list[0]).toBeInstanceOf(DocRef);
  });

  it("keeps the tag when the whitespace before the value is deleted", () => {
    const editor = openEditor(baseDoc());
    const spaceOffset = editor.text.indexOf(AT_TEXT) - 1;
    editor.edit({ rangeOffset: spaceOffset, rangeLength: 1, text: "" });

    expectTimestamp(editor.data().at, at);
  });

  it("keeps the tag when the comma after the value is deleted and typed again", () => {
    const editor = openEditor(baseDoc());
    const commaOffset = editor.text.indexOf(AT_TEXT) + AT_TEXT.length;
    editor.edit({ rangeOffset: commaOffset, rangeLength: 1, text: "" });
    expect(editor.parse()).toMatchObject({ ok: false, syntaxError: true });

    editor.edit(insertAt(commaOffset, ","));

    expectTimestamp(editor.data().at, at);
  });

  it.each([
    ["from the end to the start", (changes: ITextEditChange[]) => changes],
    [
      "from the start to the end",
      (changes: ITextEditChange[]) => [...changes].reverse(),
    ],
  ])("applies a batch of changes listed %s", (_, order) => {
    const editor = openEditor(baseDoc());
    const newField = '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": 0,\n  ';
    const batch = [
      change(editor.text, '"count"', '"amount"'),
      insertAt(editor.text.indexOf('"at"'), newField),
    ];
    editor.edit(...order(batch));

    const data = editor.data();
    expectTimestamp(data.at, at);
    expect(data.amount).toBe(1);
    expect(data.list[0]).toBeInstanceOf(DocRef);
    expect(data.nested["a.b"].place).toBeInstanceOf(GeoPoint);
  });

  it("keeps the tag when the whole value is replaced with whitespace around it", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, AT_TEXT, '  "2024-01-01T00:00:00Z"\n  '));

    expectTimestamp(editor.data().at, NEW_TIME);
  });

  it("keeps the tag when the value is deleted and retyped after whitespace", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, AT_TEXT, ""));
    editor.edit(insertAt(editor.tags[0].start, " "));
    editor.edit(insertAt(editor.tags[0].start, "\n  "));
    const quoteOffset = editor.tags[0].start;
    expect(editor.tags[0]).toEqual({
      start: quoteOffset,
      end: quoteOffset,
      type: "timestamp",
      allowCollapsed: true,
    });

    editor.edit(insertAt(quoteOffset, '""'));
    editor.edit(insertAt(quoteOffset + 1, "2024-01-01T00:00:00Z"));

    expectTimestamp(editor.data().at, NEW_TIME);
  });

  it("keeps the tag when a deleted value is pasted back with whitespace around it", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, AT_TEXT, ""));
    editor.edit(insertAt(editor.tags[0].start, ' "2024-01-01T00:00:00Z" '));

    expectTimestamp(editor.data().at, NEW_TIME);
  });

  it("drops the tag when its property line is deleted", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, `  "at": ${AT_TEXT},\n`, ""));

    const data = editor.data();
    expect(data.at).toBeUndefined();
    expect(data.count).toBe(1);
    expect(data.list[0]).toBeInstanceOf(DocRef);
  });

  it("drops the tag when its array element is deleted", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, `${REF_TEXT},\n    `, ""));

    expect(editor.data().list).toEqual(["x"]);
  });

  it("drops the tag when the comma after an emptied array slot is deleted", () => {
    const editor = openEditor(doc({ list: [ref, "x"] }));
    editor.edit(change(editor.text, REF_TEXT, ""));
    editor.edit({
      rangeOffset: editor.tags[0].start,
      rangeLength: 1,
      text: "",
    });

    expect(editor.data().list).toEqual(["x"]);
  });

  it("does not move the tag onto the array when its only element is deleted", () => {
    const editor = openEditor(doc({ refs: [ref] }));
    editor.edit(change(editor.text, REF_TEXT, ""));

    expect(editor.data().refs).toEqual([]);
  });

  it("keeps tags when the document is reformatted right after a key rename", () => {
    const editor = openEditor(baseDoc());
    editor.edit(change(editor.text, '"at"', '"when"'));
    const formatted = JSON.stringify(JSON.parse(editor.text), null, 4);
    editor.edit({
      rangeOffset: 0,
      rangeLength: editor.text.length,
      text: formatted,
    });

    const data = editor.data();
    expectTimestamp(data.when, at);
    expect(data.list[0]).toBeInstanceOf(DocRef);
    expect(data.nested["a.b"].place).toBeInstanceOf(GeoPoint);
  });

  it("drops tags when another document is pasted over the text", () => {
    const editor = openEditor(baseDoc());
    editor.edit({
      rangeOffset: 0,
      rangeLength: editor.text.length,
      text: `{"at": ${AT_TEXT}}`,
    });

    expect(editor.data()).toEqual({ at: "2023-11-14T22:13:20.123456Z" });
  });

  it("tags a value inserted by a snippet", () => {
    const editor = openEditor(doc({ count: 1 }));
    const offset = editor.text.indexOf('"count"');
    const inserted = '"2024-01-01T00:00:00.000Z"';
    editor.edit(insertAt(offset, `"when": ${inserted},\n  `));
    const start = offset + '"when": '.length;
    editor.addTag({ start, end: start + inserted.length, type: "timestamp" });

    expectTimestamp(editor.data().when, NEW_TIME);
  });

  it("replaces the type when a snippet is accepted over a tagged value", () => {
    const editor = openEditor(baseDoc());
    const start = editor.text.indexOf(AT_TEXT);
    editor.edit(change(editor.text, AT_TEXT, '"0, 0"'));
    editor.addTag({ start, end: start + 6, type: "geopoint" });

    const data = editor.data();
    expect(data.at).toBeInstanceOf(GeoPoint);
    expect(data.list[0]).toBeInstanceOf(DocRef);
    expect(data.nested["a.b"].place).toBeInstanceOf(GeoPoint);
  });

  it("replaces the type of a deleted value when a snippet is accepted in its place", () => {
    const editor = openEditor(baseDoc());
    const start = editor.text.indexOf(AT_TEXT);
    editor.edit(change(editor.text, AT_TEXT, ""));
    editor.edit(insertAt(start, '"0, 0"'));
    editor.addTag({ start, end: start + 6, type: "geopoint" });

    expect(editor.data().at).toBeInstanceOf(GeoPoint);
  });

  it("leaves one tag on a value replaced by a snippet while the JSON is invalid elsewhere", () => {
    const editor = openEditor(doc({ at, count: 1 }));
    editor.edit(change(editor.text, '"count": 1', '"count": '));
    const start = editor.text.indexOf(AT_TEXT);
    editor.edit(change(editor.text, AT_TEXT, '"0, 0"'));
    const tag = { start, end: start + 6, type: "geopoint" as const };
    editor.addTag(tag);

    expect(editor.tags).toEqual([tag]);

    editor.edit(change(editor.text, '"count": ', '"count": 1'));

    expect(editor.data().at).toBeInstanceOf(GeoPoint);
  });
});
