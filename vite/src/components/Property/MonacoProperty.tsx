import { actionUpdateDoc } from "@/atoms/firestore.action";
import { store } from "@/atoms/store";
import { monacoDataErrorAtom } from "@/atoms/ui";
import { appThemeAtom } from "@/atoms/ui.action";
import { registerSpecialSnippetHandler } from "@/config";
import { ClientDocumentSnapshot } from "@/types/ClientDocumentSnapshot";
import {
  addSpecialTag,
  applyContentChangesToTags,
  createTagTrackerState,
  ISpecialFieldRange,
  ITagTrackerState,
  parseEditorDocument,
  serializeDocForEditor,
} from "@/utils/jsonValueRanges";
import Editor, { OnMount, OnValidate } from "@monaco-editor/react";
import { diff } from "deep-diff";
import { debounce } from "es-toolkit/compat";
import { useAtomValue } from "jotai";
import * as monaco from "monaco-editor/editor";
import React, { useEffect, useMemo, useRef } from "react";
import "./monaco.css";

interface IMonacoPropertyProps {
  doc: ClientDocumentSnapshot;
}

const SPECIAL_MARKER_OWNER = "firestore-special";
const COMMIT_DELAY_MS = 300;
const MAX_UNDO_SNAPSHOTS = 200;

const monacoOption = {
  lineNumbersMinChars: 3,
  // lineNumbers: "off",
  minimap: {
    enabled: false,
  },
  folding: true,
  tabSize: 2,
  formatOnPaste: true,
  autoIndent: "full",
  scrollbar: {
    horizontalScrollbarSize: 5,
    verticalScrollbarSize: 5,
  },
  wordWrap: "bounded",
};

const setDocError = (path: string, error: string) => {
  store.set(monacoDataErrorAtom(path), error);
};

const toModelRange = (
  model: monaco.editor.ITextModel,
  start: number,
  end: number
) =>
  monaco.Range.fromPositions(
    model.getPositionAt(start),
    model.getPositionAt(end)
  );

const renderTagDecorations = (
  model: monaco.editor.ITextModel,
  decorations: monaco.editor.IEditorDecorationsCollection,
  tags: ReadonlyArray<ISpecialFieldRange>
) => {
  decorations.set(
    tags.map((tag) => ({
      range: toModelRange(model, tag.start, tag.end),
      options: {
        stickiness:
          monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        showIfCollapsed: Boolean(tag.allowCollapsed),
        before: {
          content: tag.type,
          inlineClassName: "fs-special-tag",
          inlineClassNameAffectsLetterSpacing: true,
          cursorStops: monaco.editor.InjectedTextCursorStops.None,
        },
      },
    }))
  );
};

const describeMarkers = (markers: monaco.editor.IMarker[]) => {
  const marker =
    markers.find(({ severity }) => severity === monaco.MarkerSeverity.Error) ??
    markers[0];
  return marker ? `Line ${marker.startLineNumber}: ${marker.message}` : "";
};

const describeModelMarkers = (model: monaco.editor.ITextModel) =>
  describeMarkers(monaco.editor.getModelMarkers({ resource: model.uri }));

const MonacoProperty = ({ doc }: IMonacoPropertyProps) => {
  const appTheme = useAtomValue(appThemeAtom);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorationsRef =
    useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const docRef = useRef(doc);
  const loadedDocPathRef = useRef<string | undefined>(undefined);
  const isLoadingDocRef = useRef(false);
  const trackerStateRef = useRef<ITagTrackerState>(
    createTagTrackerState("", [])
  );
  const undoSnapshotsRef = useRef(new Map<number, ITagTrackerState>());
  const disposablesRef = useRef<monaco.IDisposable[]>([]);

  const commitChange = useMemo(
    () =>
      debounce(() => {
        const model = editorRef.current?.getModel();
        if (!model || model.isDisposed()) {
          return;
        }
        const currentDoc = docRef.current;
        const path = currentDoc.ref.path;
        const result = parseEditorDocument(
          model.getValue(),
          trackerStateRef.current.tags
        );

        if (!result.ok && result.syntaxError) {
          monaco.editor.setModelMarkers(model, SPECIAL_MARKER_OWNER, []);
          store.set(
            monacoDataErrorAtom(path),
            (current) => current || "Can not parse data from JSON"
          );
          return;
        }

        if (!result.ok) {
          const markers = result.errors.map(({ start, end, message }) => {
            const { startLineNumber, startColumn, endLineNumber, endColumn } =
              toModelRange(model, start, end);
            return {
              startLineNumber,
              startColumn,
              endLineNumber,
              endColumn,
              severity: monaco.MarkerSeverity.Error,
              message,
            };
          });
          monaco.editor.setModelMarkers(model, SPECIAL_MARKER_OWNER, markers);
          setDocError(path, describeModelMarkers(model));
          return;
        }

        monaco.editor.setModelMarkers(model, SPECIAL_MARKER_OWNER, []);
        setDocError(path, describeModelMarkers(model));
        const changes = diff(currentDoc.data(), result.data) || [];
        if (changes.length > 0) {
          const newDoc = currentDoc.clone(result.data);
          newDoc.addChange(
            changes
              .map((change) => change.path?.join("."))
              .filter((field): field is string => Boolean(field))
          );
          docRef.current = newDoc;
          actionUpdateDoc(newDoc);
        }
      }, COMMIT_DELAY_MS),
    []
  );

  const showTags = (model: monaco.editor.ITextModel) => {
    if (decorationsRef.current) {
      renderTagDecorations(
        model,
        decorationsRef.current,
        trackerStateRef.current.tags
      );
    }
  };

  const rememberTags = (model: monaco.editor.ITextModel) => {
    const snapshots = undoSnapshotsRef.current;
    snapshots.set(model.getAlternativeVersionId(), trackerStateRef.current);
    const [oldest] = snapshots.keys();
    if (snapshots.size > MAX_UNDO_SNAPSHOTS && oldest !== undefined) {
      snapshots.delete(oldest);
    }
  };

  const loadDocIntoEditor = (
    editor: monaco.editor.IStandaloneCodeEditor,
    nextDoc: ClientDocumentSnapshot
  ) => {
    const model = editor.getModel();
    if (!model) {
      return;
    }
    const pathChanged = nextDoc.ref.path !== loadedDocPathRef.current;
    const { text, specialFields } = serializeDocForEditor(nextDoc.data());
    const replacesText = pathChanged || text !== model.getValue();
    isLoadingDocRef.current = true;
    try {
      if (replacesText) {
        model.setValue(text);
        undoSnapshotsRef.current = new Map();
      }
      monaco.editor.setModelMarkers(model, SPECIAL_MARKER_OWNER, []);
      setDocError(nextDoc.ref.path, "");
      trackerStateRef.current = createTagTrackerState(text, specialFields);
      rememberTags(model);
      showTags(model);
      docRef.current = nextDoc;
      loadedDocPathRef.current = nextDoc.ref.path;
      if (pathChanged) {
        editor.setScrollTop(0);
      }
    } finally {
      isLoadingDocRef.current = false;
    }
  };

  const handleMount: OnMount = (editor) => {
    const model = editor.getModel();
    if (!model) {
      return;
    }
    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection();
    loadDocIntoEditor(editor, docRef.current);

    disposablesRef.current = [
      editor.onDidChangeModelContent((event) => {
        if (isLoadingDocRef.current) {
          return;
        }
        const snapshot =
          event.isUndoing || event.isRedoing
            ? undoSnapshotsRef.current.get(model.getAlternativeVersionId())
            : undefined;
        trackerStateRef.current =
          snapshot ??
          applyContentChangesToTags(
            trackerStateRef.current,
            event.changes,
            model.getValue()
          );
        rememberTags(model);
        showTags(model);
        commitChange();
      }),
      editor.onDidBlurEditorText(() => commitChange.flush()),
      editor.onKeyUp(({ browserEvent }) => {
        if (browserEvent.key === "/") {
          editor.trigger("keyboard", "editor.action.triggerSuggest", {
            auto: true,
          });
        }
      }),
      {
        dispose: registerSpecialSnippetHandler(
          model.uri.toString(),
          (type, range) => {
            const start = model.getOffsetAt({
              lineNumber: range.startLineNumber,
              column: range.startColumn,
            });
            const end = model.getOffsetAt({
              lineNumber: range.endLineNumber,
              column: range.endColumn,
            });
            trackerStateRef.current = addSpecialTag(
              trackerStateRef.current,
              model.getValue(),
              { start, end, type }
            );
            rememberTags(model);
            showTags(model);
            commitChange();
          }
        ),
      },
    ];
  };

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) {
      docRef.current = doc;
      return;
    }
    if (doc.ref.path !== loadedDocPathRef.current) {
      commitChange.flush();
      loadDocIntoEditor(editor, doc);
    } else if (!editor.hasTextFocus()) {
      commitChange.cancel();
      loadDocIntoEditor(editor, doc);
    } else {
      docRef.current = doc;
    }
  }, [doc, commitChange]);

  useEffect(
    () => () => {
      commitChange.flush();
      disposablesRef.current.forEach((disposable) => disposable.dispose());
    },
    [commitChange]
  );

  const handleEditorValidation: OnValidate = (markers) => {
    setDocError(docRef.current.ref.path, describeMarkers(markers));
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <Editor
        defaultLanguage="json"
        height="100%"
        theme={appTheme ? "vs" : "vs-dark"}
        wrapperProps={{
          className: "border border-gray-300 dark:border-gray-700 pt-2 pb-2",
        }}
        onMount={handleMount}
        onValidate={handleEditorValidation}
        options={monacoOption as any}
        line={1}
      />
      <MonacoPropertyError path={doc.ref.path} />
    </div>
  );
};

export const MonacoPropertyError = ({ path }: { path: string }) => {
  const error = useAtomValue(monacoDataErrorAtom(path));

  return (
    <div
      className="p-1 text-xs text-red-700 truncate border-b border-l border-r border-gray-300 dark:border-gray-700"
      style={{ minHeight: "1.5rem" }}
    >
      {error}
    </div>
  );
};

export default MonacoProperty;
