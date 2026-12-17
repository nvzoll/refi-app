import { configure } from "react-hotkeys";
import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor";
import "monaco-editor/features/register.all";
import "monaco-editor/languages/features/json/register";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/languages/features/json/json.worker?worker";
import { Timestamp } from "firebase/firestore";
import { formatTimestamp, SpecialFieldType } from "@/utils/specialValues";

/**
 * Config react-hotkeys
 */
configure({
  // logLevel: "debug",
  ignoreTags: ["select"],
});

/**
 * Config monaco-editor
 */
self.MonacoEnvironment = {
  getWorker: (_, label) =>
    label === "json" ? new JsonWorker() : new EditorWorker(),
};

loader.config({ monaco });

type SpecialSnippetHandler = (
  type: SpecialFieldType,
  range: monaco.IRange
) => void;

const INSERT_SPECIAL_FIELD_COMMAND = "refi.insertSpecialField";
const specialSnippetHandlers = new Map<string, SpecialSnippetHandler>();

export const registerSpecialSnippetHandler = (
  modelUri: string,
  handler: SpecialSnippetHandler
): (() => void) => {
  specialSnippetHandlers.set(modelUri, handler);
  return () => {
    if (specialSnippetHandlers.get(modelUri) === handler) {
      specialSnippetHandlers.delete(modelUri);
    }
  };
};

monaco.editor.registerCommand(
  INSERT_SPECIAL_FIELD_COMMAND,
  (
    _accessor: unknown,
    modelUri: string,
    type: SpecialFieldType,
    range: monaco.IRange
  ) => {
    specialSnippetHandlers.get(modelUri)?.(type, range);
  }
);

interface ISnippet {
  label: string;
  detail: string;
  insertText: string;
  special?: { type: SpecialFieldType; insertedLength: number };
}

const quotedSnippet = (
  label: string,
  detail: string,
  type: SpecialFieldType,
  snippet: string,
  inserted: string
): ISnippet => ({
  label,
  detail,
  insertText: `"${snippet}"`,
  special: { type, insertedLength: inserted.length + 2 },
});

const createSnippets = (): ISnippet[] => {
  const now = formatTimestamp(Timestamp.now());
  return [
    quotedSnippet(
      "/geopoint",
      "Insert GeoPoint value",
      "geopoint",
      "${1:0}, ${2:0}",
      "0, 0"
    ),
    quotedSnippet(
      "/reference",
      "Insert Reference value",
      "reference",
      "${1:users/docId}",
      "users/docId"
    ),
    quotedSnippet(
      "/timestamp",
      "Insert Timestamp value",
      "timestamp",
      `\${1:${now}}`,
      now
    ),
    {
      label: "/array",
      detail: "Insert Array value",
      insertText: "[${1}\n]",
    },
    {
      label: "/map",
      detail: "Insert Map/Object value",
      insertText: "[${1}\n]",
    },
    {
      label: "/object",
      detail: "Insert Map/Object value",
      insertText: "{${1}\n}",
    },
  ];
};

monaco.languages.registerCompletionItemProvider("json", {
  provideCompletionItems: function (model, position) {
    const word = model.getWordUntilPosition(position);
    const line = model.getLineContent(position.lineNumber);
    const opensQuote = line[word.startColumn - 2] === '"';
    const closesQuote = opensQuote && line[word.endColumn - 1] === '"';
    const startColumn = word.startColumn - (opensQuote ? 1 : 0);
    const range = {
      startLineNumber: position.lineNumber,
      endLineNumber: position.lineNumber,
      startColumn,
      endColumn: word.endColumn + (closesQuote ? 1 : 0),
    };

    return {
      suggestions: createSnippets().map(
        ({ label, detail, insertText, special }) => ({
          label,
          filterText: opensQuote ? `"${label}` : label,
          kind: monaco.languages.CompletionItemKind.Value,
          detail,
          insertText,
          insertTextRules:
            monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
          command: special && {
            id: INSERT_SPECIAL_FIELD_COMMAND,
            title: detail,
            arguments: [
              model.uri.toString(),
              special.type,
              {
                startLineNumber: position.lineNumber,
                startColumn,
                endLineNumber: position.lineNumber,
                endColumn: startColumn + special.insertedLength,
              },
            ],
          },
        })
      ),
    };
  },
});

export default {};
