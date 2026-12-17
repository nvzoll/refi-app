import { IDocData } from "@/types/ClientDocumentSnapshot";
import { isEqual } from "es-toolkit";
import {
  itemIsDocumentReference,
  itemIsGeoPoint,
  itemIsTimestamp,
} from "firestore-serializers";
import {
  formatGeoPoint,
  formatReference,
  formatTimestamp,
  parseSpecialValue,
  SpecialFieldType,
  SpecialValue,
} from "./specialValues";

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonPath = (string | number)[];

export interface IJsonValueNode {
  path: JsonPath;
  start: number;
  end: number;
  value: JsonValue;
}

export interface ISpecialFieldRange {
  start: number;
  end: number;
  type: SpecialFieldType;
  allowCollapsed?: boolean;
}

export interface ITextEditChange {
  rangeOffset: number;
  rangeLength: number;
  text: string;
}

export interface ITagTrackerState {
  tags: ISpecialFieldRange[];
  lastValidPlain: JsonValue | undefined;
  lastValidPathTypes: Map<string, SpecialFieldType>;
}

export interface IEditorParseError {
  start: number;
  end: number;
  message: string;
}

export type EditorParseResult =
  | { ok: true; data: IDocData; snappedTags: ISpecialFieldRange[] }
  | {
      ok: false;
      syntaxError: boolean;
      errors: IEditorParseError[];
      snappedTags: ISpecialFieldRange[];
    };

const JSON_ESCAPES = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);
const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const HEX_DIGITS = /^[0-9a-fA-F]{4}$/;

const isJsonWhitespace = (char: string | undefined) =>
  char === " " || char === "\t" || char === "\n" || char === "\r";

const leadingWhitespaceLength = (text: string) => {
  let length = 0;
  while (isJsonWhitespace(text[length])) {
    length++;
  }
  return length;
};

const trailingWhitespaceLength = (text: string) => {
  let length = 0;
  while (isJsonWhitespace(text[text.length - 1 - length])) {
    length++;
  }
  return length;
};

const pathKey = (path: JsonPath) => JSON.stringify(path);

export const scanJsonValueRanges = (text: string): IJsonValueNode[] => {
  const nodes: IJsonValueNode[] = [];
  let pos = 0;

  const fail = (): never => {
    throw new SyntaxError(`Invalid JSON at offset ${pos}`);
  };
  const skipWhitespace = () => {
    while (isJsonWhitespace(text[pos])) {
      pos++;
    }
  };
  const consume = (char: string) => {
    if (text[pos] !== char) {
      fail();
    }
    pos++;
  };

  const scanString = (): string => {
    consume('"');
    let result = "";
    for (;;) {
      if (pos >= text.length) {
        fail();
      }
      const char = text[pos];
      if (char === '"') {
        pos++;
        return result;
      }
      if (text.charCodeAt(pos) < 0x20) {
        fail();
      }
      if (char !== "\\") {
        result += char;
        pos++;
        continue;
      }
      const escape = text[pos + 1];
      if (escape === "u") {
        const hex = text.slice(pos + 2, pos + 6);
        if (!HEX_DIGITS.test(hex)) {
          fail();
        }
        result += String.fromCharCode(parseInt(hex, 16));
        pos += 6;
        continue;
      }
      const decoded = JSON_ESCAPES.get(escape);
      if (decoded === undefined) {
        fail();
      }
      result += decoded;
      pos += 2;
    }
  };

  const scanLiteral = <T extends JsonValue>(word: string, value: T): T => {
    if (!text.startsWith(word, pos)) {
      fail();
    }
    pos += word.length;
    return value;
  };

  const scanNumber = (): number => {
    JSON_NUMBER.lastIndex = pos;
    const match = JSON_NUMBER.exec(text);
    if (!match) {
      return fail();
    }
    pos += match[0].length;
    return Number(match[0]);
  };

  const scanObject = (path: JsonPath): JsonValue => {
    consume("{");
    skipWhitespace();
    const entries: [string, JsonValue][] = [];
    if (text[pos] === "}") {
      pos++;
      return {};
    }
    for (;;) {
      skipWhitespace();
      const key = scanString();
      skipWhitespace();
      consume(":");
      entries.push([key, scanValue([...path, key])]);
      skipWhitespace();
      if (text[pos] !== ",") {
        consume("}");
        return Object.fromEntries(entries);
      }
      pos++;
    }
  };

  const scanArray = (path: JsonPath): JsonValue => {
    consume("[");
    skipWhitespace();
    const items: JsonValue[] = [];
    if (text[pos] === "]") {
      pos++;
      return items;
    }
    for (;;) {
      items.push(scanValue([...path, items.length]));
      skipWhitespace();
      if (text[pos] !== ",") {
        consume("]");
        return items;
      }
      pos++;
    }
  };

  const scanValueAt = (path: JsonPath): JsonValue => {
    switch (text[pos]) {
      case "{":
        return scanObject(path);
      case "[":
        return scanArray(path);
      case '"':
        return scanString();
      case "t":
        return scanLiteral("true", true);
      case "f":
        return scanLiteral("false", false);
      case "n":
        return scanLiteral("null", null);
      default:
        return scanNumber();
    }
  };

  const scanValue = (path: JsonPath): JsonValue => {
    skipWhitespace();
    const node: IJsonValueNode = { path, start: pos, end: pos, value: null };
    nodes.push(node);
    node.value = scanValueAt(path);
    node.end = pos;
    return node.value;
  };

  scanValue([]);
  skipWhitespace();
  if (pos !== text.length) {
    fail();
  }
  return nodes;
};

const toEditorJson = (
  value: unknown,
  path: JsonPath,
  specialPaths: Map<string, SpecialFieldType>
): JsonValue => {
  if (itemIsTimestamp(value)) {
    specialPaths.set(pathKey(path), "timestamp");
    return formatTimestamp(value);
  }
  if (itemIsGeoPoint(value)) {
    specialPaths.set(pathKey(path), "geopoint");
    return formatGeoPoint(value);
  }
  if (itemIsDocumentReference(value)) {
    specialPaths.set(pathKey(path), "reference");
    return formatReference(value);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      toEditorJson(item, [...path, index], specialPaths)
    );
  }
  if (value !== null && typeof value === "object") {
    const map = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(map)
        .sort()
        .map((key) => [
          key,
          toEditorJson(map[key], [...path, key], specialPaths),
        ])
    );
  }
  return value as JsonValue;
};

export const serializeDocForEditor = (
  data: IDocData
): { text: string; specialFields: ISpecialFieldRange[] } => {
  const specialPaths = new Map<string, SpecialFieldType>();
  const text = JSON.stringify(toEditorJson(data, [], specialPaths), null, 2);
  const specialFields = scanJsonValueRanges(text).flatMap((node) => {
    const type = specialPaths.get(pathKey(node.path));
    return type ? [{ start: node.start, end: node.end, type }] : [];
  });
  return { text, specialFields };
};

type TaggedNode = { node: IJsonValueNode; type: SpecialFieldType };

const findTaggedNode = (
  text: string,
  nodes: IJsonValueNode[],
  tag: ISpecialFieldRange
): IJsonValueNode | undefined => {
  const valueNodes = nodes.slice(1);
  const isCollapsed = tag.start === tag.end;
  const containing = valueNodes.filter(
    (node) =>
      node.start <= tag.start &&
      tag.end <= node.end &&
      (!isCollapsed || node.start === tag.start)
  );
  if (containing.length > 0) {
    return containing.reduce((inner, node) =>
      node.end - node.start < inner.end - inner.start ? node : inner
    );
  }
  if (!tag.allowCollapsed) {
    return undefined;
  }
  return valueNodes.find(
    (node) =>
      node.start >= tag.end &&
      leadingWhitespaceLength(text.slice(tag.start, node.start)) ===
        node.start - tag.start
  );
};

const matchTagsToNodes = (
  text: string,
  nodes: IJsonValueNode[],
  tags: ReadonlyArray<ISpecialFieldRange>
): TaggedNode[] => {
  const matchedNodes = new Set<IJsonValueNode>();
  return tags.flatMap((tag) => {
    const node = findTaggedNode(text, nodes, tag);
    if (!node || matchedNodes.has(node)) {
      return [];
    }
    matchedNodes.add(node);
    return [{ node, type: tag.type }];
  });
};

const tryScan = (text: string): IJsonValueNode[] | undefined => {
  try {
    return scanJsonValueRanges(text);
  } catch {
    return undefined;
  }
};

const toSnappedTags = (tagged: TaggedNode[]): ISpecialFieldRange[] =>
  tagged.map(({ node, type }) => ({ start: node.start, end: node.end, type }));

const trackerStateFromNodes = (
  nodes: IJsonValueNode[],
  tagged: TaggedNode[]
): ITagTrackerState => ({
  tags: toSnappedTags(tagged),
  lastValidPlain: nodes[0].value,
  lastValidPathTypes: new Map(
    tagged.map(({ node, type }) => [pathKey(node.path), type])
  ),
});

const reattachPathTypes = (
  nodes: IJsonValueNode[],
  pathTypes: Map<string, SpecialFieldType>
): ITagTrackerState => {
  const nodesByPath = new Map(nodes.map((node) => [pathKey(node.path), node]));
  return trackerStateFromNodes(
    nodes,
    [...pathTypes].flatMap(([key, type]) => {
      const node = nodesByPath.get(key);
      return node ? [{ node, type }] : [];
    })
  );
};

const refreshTrackerState = (
  prevState: ITagTrackerState,
  text: string,
  tags: ISpecialFieldRange[],
  hadOuterDrop: boolean
): ITagTrackerState => {
  if (prevState.tags.length === 0 && tags.length === 0) {
    return { ...prevState, tags };
  }
  const nodes = tryScan(text);
  if (!nodes) {
    return { ...prevState, tags };
  }
  if (
    hadOuterDrop &&
    prevState.lastValidPlain !== undefined &&
    isEqual(nodes[0].value, prevState.lastValidPlain)
  ) {
    return reattachPathTypes(nodes, prevState.lastValidPathTypes);
  }
  return trackerStateFromNodes(nodes, matchTagsToNodes(text, nodes, tags));
};

export const createTagTrackerState = (
  text: string,
  initialTags: ReadonlyArray<ISpecialFieldRange>
): ITagTrackerState =>
  refreshTrackerState(
    { tags: [], lastValidPlain: undefined, lastValidPathTypes: new Map() },
    text,
    [...initialTags],
    false
  );

const fitTagToText = (
  tag: ISpecialFieldRange,
  start: number,
  text: string
): ISpecialFieldRange => {
  const leading = leadingWhitespaceLength(text);
  if (leading === text.length) {
    const collapsedAt = start + text.length;
    return {
      ...tag,
      start: collapsedAt,
      end: collapsedAt,
      allowCollapsed: true,
    };
  }
  return {
    ...tag,
    start: start + leading,
    end: start + text.length - trailingWhitespaceLength(text),
    allowCollapsed: false,
  };
};

const applyChangeToTag = (
  tag: ISpecialFieldRange,
  { rangeOffset, rangeLength, text }: ITextEditChange
): ISpecialFieldRange | undefined => {
  const changeEnd = rangeOffset + rangeLength;
  const delta = text.length - rangeLength;
  const shifted = { ...tag, start: tag.start + delta, end: tag.end + delta };

  if (tag.allowCollapsed && tag.start === tag.end) {
    if (rangeOffset === tag.start && rangeLength === 0) {
      return fitTagToText(tag, tag.start, text);
    }
    if (changeEnd <= tag.start) {
      return shifted;
    }
    if (rangeOffset > tag.start) {
      return tag;
    }
    return undefined;
  }

  if (changeEnd <= tag.start) {
    return shifted;
  }
  if (rangeOffset >= tag.end) {
    return tag;
  }
  if (rangeOffset === tag.start && changeEnd === tag.end) {
    return fitTagToText(tag, tag.start, text);
  }
  if (rangeOffset >= tag.start && changeEnd <= tag.end) {
    return { ...tag, end: tag.end + delta, allowCollapsed: false };
  }
  return undefined;
};

export const applyContentChangesToTags = (
  prevState: ITagTrackerState,
  changes: ReadonlyArray<ITextEditChange>,
  newText: string
): ITagTrackerState => {
  let hadOuterDrop = false;
  let tags = prevState.tags;
  const fromEndToStart = [...changes].sort(
    (a, b) => b.rangeOffset - a.rangeOffset
  );
  for (const change of fromEndToStart) {
    tags = tags.flatMap((tag) => {
      const next = applyChangeToTag(tag, change);
      if (!next) {
        hadOuterDrop = true;
        return [];
      }
      return [next];
    });
  }
  return refreshTrackerState(prevState, newText, tags, hadOuterDrop);
};

const isReplacedBy = (
  existing: ISpecialFieldRange,
  tag: ISpecialFieldRange
): boolean =>
  existing.start === existing.end
    ? existing.start >= tag.start && existing.start <= tag.end
    : existing.start < tag.end && tag.start < existing.end;

export const addSpecialTag = (
  prevState: ITagTrackerState,
  newText: string,
  tag: ISpecialFieldRange
): ITagTrackerState =>
  refreshTrackerState(
    prevState,
    newText,
    [tag, ...prevState.tags.filter((existing) => !isReplacedBy(existing, tag))],
    false
  );

const isJsonObject = (
  value: JsonValue
): value is { [key: string]: JsonValue } =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toDocValue = (
  value: JsonValue,
  path: JsonPath,
  specialValues: Map<string, SpecialValue>
): unknown => {
  const special = specialValues.get(pathKey(path));
  if (special) {
    return special;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      toDocValue(item, [...path, index], specialValues)
    );
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        toDocValue(item, [...path, key], specialValues),
      ])
    );
  }
  return value;
};

export const parseEditorDocument = (
  text: string,
  trackedTags: ReadonlyArray<ISpecialFieldRange>
): EditorParseResult => {
  const nodes = tryScan(text);
  if (!nodes) {
    return { ok: false, syntaxError: true, errors: [], snappedTags: [] };
  }

  const tagged = matchTagsToNodes(text, nodes, trackedTags);
  const snappedTags = toSnappedTags(tagged);
  const [root] = nodes;
  if (!isJsonObject(root.value)) {
    return {
      ok: false,
      syntaxError: false,
      errors: [
        {
          start: root.start,
          end: root.end,
          message: "Document must be a JSON object",
        },
      ],
      snappedTags,
    };
  }

  const errors: IEditorParseError[] = [];
  const specialByNode = new Map<IJsonValueNode, SpecialValue>();
  for (const { node, type } of tagged) {
    const result = parseSpecialValue(type, node.value);
    if (result.ok) {
      specialByNode.set(node, result.value);
    } else {
      errors.push({ start: node.start, end: node.end, message: result.error });
    }
  }
  if (errors.length > 0) {
    return { ok: false, syntaxError: false, errors, snappedTags };
  }

  const specialValues = new Map<string, SpecialValue>();
  for (const node of nodes) {
    const special = specialByNode.get(node);
    if (special) {
      specialValues.set(pathKey(node.path), special);
    } else {
      specialValues.delete(pathKey(node.path));
    }
  }
  return {
    ok: true,
    data: toDocValue(root.value, [], specialValues) as IDocData,
    snappedTags,
  };
};
