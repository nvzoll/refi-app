import {
  ClientDocumentSnapshot,
  IFieldValue,
} from "@/types/ClientDocumentSnapshot";
import { getParentPath } from "@/utils/common";
import { getFirestoreType } from "@/utils/simplifr";
import { difference, isObject, uniq } from "es-toolkit/compat";
import * as immutable from "object-path-immutable";
import { atom, SetStateAction, Setter } from "jotai";
import { atomFamily } from "jotai-family";
import { IQueryVersion, queryVersionAtom } from "./navigator";
import { resolveUpdate } from "./store";

type IFirestorePath = string;
interface IPathDetail {
  path: string;
  field: string;
}

export const buildFSUrl = ({ path, field }: IPathDetail): IFirestorePath => {
  return `${path}:${field}`;
};

export const parseFSUrl = (url: string): IPathDetail => {
  // Path convention: {path}:{fieldName}
  const [path, field] = url.split(":");
  return {
    path,
    field,
  };
};

export const projectIdAtom = atom<string>("");

export const deletedDocsAtom = atom<ClientDocumentSnapshot[]>([]);

// TODO: Clean up function for this library
export const docsLibraryAtom = atom<IFirestorePath[]>([]);

export const docAtom = atomFamily((_path: IFirestorePath) => {
  const anAtom = atom(
    null as ClientDocumentSnapshot | null,
    (get, set, update: SetStateAction<ClientDocumentSnapshot | null>) => {
      const newDoc = resolveUpdate(update, get(anAtom));
      set(anAtom, newDoc);
      // TODO: Sync the case doc is deleted
      if (newDoc instanceof ClientDocumentSnapshot) {
        set(docsLibraryAtom, (docsLibrary) =>
          docsLibrary.includes(newDoc.ref.path)
            ? docsLibrary
            : [...docsLibrary, newDoc.ref.path]
        );
      }
    }
  );
  return anAtom;
});

// NOTICE: This atom is impact your performance
export const collectionAtom = atomFamily((path: IFirestorePath) =>
  atom<ClientDocumentSnapshot[]>((get) => {
    const docsLibrary = get(docsLibraryAtom);
    return docsLibrary
      .filter((docPath) => getParentPath(docPath) === path)
      .map((docPath) => get(docAtom(docPath)))
      .filter(
        (docValue): docValue is ClientDocumentSnapshot => docValue !== null
      );
  })
);

export const queryDocOrder = atomFamily((_queryVersion: number) =>
  atom<string[]>([])
);

export interface ISettledQuery {
  collectionPath: string;
  queryVersion: number;
}

export interface IQueryError {
  queryVersion: number;
  message: string;
}

export interface IQueryStatus {
  isLoading: boolean;
  hasResult: boolean;
  error: string | null;
}

export interface IStoreDocsUpdate {
  added: ClientDocumentSnapshot[];
  modified: ClientDocumentSnapshot[];
  removed: ClientDocumentSnapshot[];
  override: boolean;
}

export interface IApplyQueryResult {
  collectionPath: string;
  queryVersion: number;
  isInitResult: boolean;
  added: ClientDocumentSnapshot[];
  modified: ClientDocumentSnapshot[];
  removed: ClientDocumentSnapshot[];
}

export const settledQueryAtom = atom<ISettledQuery | null>(null);

export const queryErrorAtom = atom<IQueryError | null>(null);

const isQuerySettled = (
  current: IQueryVersion,
  settled: ISettledQuery | null,
  path: string
): boolean =>
  current.collectionPath === path &&
  settled?.collectionPath === path &&
  settled.queryVersion === current.queryVersion;

export const displayQueryVersionAtom = atomFamily((path: IFirestorePath) =>
  atom<number | null>((get) => {
    const current = get(queryVersionAtom);
    const settled = get(settledQueryAtom);
    if (isQuerySettled(current, settled, path)) {
      return current.queryVersion;
    }
    if (settled?.collectionPath === path) {
      return settled.queryVersion;
    }
    return null;
  })
);

export const queryStatusAtom = atomFamily((path: IFirestorePath) =>
  atom<IQueryStatus>((get) => {
    if (path === "/") {
      return { isLoading: false, hasResult: false, error: null };
    }
    const current = get(queryVersionAtom);
    const settled = get(settledQueryAtom);
    if (isQuerySettled(current, settled, path)) {
      return { isLoading: false, hasResult: true, error: null };
    }
    const hasResult = get(displayQueryVersionAtom(path)) !== null;
    const failed = get(queryErrorAtom);
    if (
      current.collectionPath === path &&
      failed?.queryVersion === current.queryVersion
    ) {
      return { isLoading: false, hasResult, error: failed.message };
    }
    return { isLoading: true, hasResult, error: null };
  })
);

export const applyDocUpdates = (
  set: Setter,
  { added, modified, removed, override }: IStoreDocsUpdate
): void => {
  added.forEach((doc) => {
    if (override) {
      set(docAtom(doc.ref.path), doc);
    } else {
      set(docAtom(doc.ref.path), (curDoc) => {
        if (curDoc?.isChanged()) {
          return curDoc;
        }

        return doc;
      });
    }
  });

  modified.forEach((doc) => {
    set(docAtom(doc.ref.path), doc);
  });

  removed.forEach((doc) => {
    set(docAtom(doc.ref.path), null);
  });
};

export const applyQueryResultAtom = atom(
  null,
  (
    get,
    set,
    {
      collectionPath,
      queryVersion,
      isInitResult,
      added,
      modified,
      removed,
    }: IApplyQueryResult
  ) => {
    const addedPaths = added.map((doc) => doc.ref.path);
    if (isInitResult) {
      set(queryDocOrder(queryVersion), addedPaths);
    } else {
      set(queryDocOrder(queryVersion), (paths) =>
        uniq([...paths, ...addedPaths])
      );
    }

    applyDocUpdates(set, { added, modified, removed, override: false });

    const settled = get(settledQueryAtom);
    if (
      settled?.collectionPath !== collectionPath ||
      settled.queryVersion !== queryVersion
    ) {
      set(settledQueryAtom, { collectionPath, queryVersion });
    }

    const failed = get(queryErrorAtom);
    if (failed?.queryVersion === queryVersion) {
      set(queryErrorAtom, null);
    }
  }
);

// NOTICE: This atom is impact your performance
export const collectionWithQueryAtom = atomFamily((path: IFirestorePath) =>
  atom<ClientDocumentSnapshot[]>((get) => {
    const queryVersion = get(displayQueryVersionAtom(path));
    if (queryVersion === null) {
      return [];
    }
    const docsOrder = get(queryDocOrder(queryVersion));

    const docsLibrary = get(docsLibraryAtom);
    return docsLibrary
      .filter((docPath) => getParentPath(docPath) === path)
      .map((docPath) => get(docAtom(docPath)))
      .filter(
        (docValue): docValue is ClientDocumentSnapshot => docValue !== null
      )
      .filter((docValue) => docValue.queryVersion === queryVersion)
      .sort((a, b) => {
        return (
          docsOrder.findIndex((orderPath) => orderPath === a.ref.path) -
          docsOrder.findIndex((orderPath) => orderPath === b.ref.path)
        );
      });
  })
);

// NOTICE: This atom is impact your performance
export const totalDocsWithQueryAtom = atomFamily((path: IFirestorePath) =>
  atom<number>((get) => {
    const docs = get(collectionWithQueryAtom(path));
    return docs.length;
  })
);

// NOTICE: This atom is impact your performance
export const allDocsAtom = atom<ClientDocumentSnapshot[]>((get) => {
  const docsLibrary = get(docsLibraryAtom);
  return docsLibrary
    .map((docPath) => get(docAtom(docPath)))
    .filter(
      (docValue): docValue is ClientDocumentSnapshot => docValue !== null
    );
});

export const fieldAtom = atomFamily((url: string) => {
  const anAtom = atom(
    (get) => {
      const { path, field } = parseFSUrl(url);
      const doc = get(docAtom(path));

      if (doc) {
        return immutable.get(doc.data(), field) as unknown as IFieldValue;
      }

      return undefined;
    },
    (get, set, update: SetStateAction<IFieldValue | undefined>) => {
      const newValue = resolveUpdate(update, get(anAtom));
      if (newValue === undefined) {
        return;
      }

      const { path, field } = parseFSUrl(url);
      const doc = get(docAtom(path));
      if (doc) {
        const newDoc = doc.clone().setField(field, newValue);
        const oldValue = immutable.get(doc.data(), field);
        if (
          isObject(newValue) &&
          ["map", "array"].includes(getFirestoreType(newValue)) &&
          isObject(oldValue)
        ) {
          // TODO: Use immer to store field patch
          newDoc.addChange(
            difference(Object.keys(newValue), Object.keys(oldValue)).map(
              (key) => `${field}.${key}`
            )
          );
        }
        set(docAtom(path), newDoc);
      }
    }
  );
  return anAtom;
});

export const fieldChangedAtom = atomFamily((url: string) =>
  atom<boolean>((get) => {
    const { path, field } = parseFSUrl(url);
    const doc = get(docAtom(path));

    if (doc) {
      return doc.changedFields().includes(field);
    }

    return false;
  })
);

// NOTICE: This atom is impact your performance
export const changedDocAtom = atom<ClientDocumentSnapshot[]>((get) => {
  const docs = get(docsLibraryAtom);

  return docs
    .map((docPath) => get(docAtom(docPath)))
    .filter((docValue): docValue is ClientDocumentSnapshot => docValue !== null)
    .filter((doc) => doc.isChanged());
});

export const newDocsAtom = atom<ClientDocumentSnapshot[]>((get) => {
  const docs = get(docsLibraryAtom);

  return docs
    .map((docPath) => get(docAtom(docPath)))
    .filter((docValue): docValue is ClientDocumentSnapshot => docValue !== null)
    .filter((doc) => doc.isNew);
});

export const hasNewDocAtom = atomFamily((path: string) =>
  atom<boolean>((get) => {
    const newDocs = get(newDocsAtom);

    for (let i = 0; i < newDocs.length; i++) {
      const doc = newDocs[i];
      if (doc.ref.path.startsWith(path)) {
        return true;
      }
    }

    return false;
  })
);

// NOTICE: This atom is impact your performance
export const hasModifiedDocAtom = atomFamily((path: string) =>
  atom<boolean>((get) => {
    const docsChange = get(changedDocAtom);

    return docsChange.some((doc) => doc.ref.path.startsWith(path));
  })
);

export const collectionHasBeenDeleteAtom = atom<string[]>([]);

export const pathExpanderPureAtom = atom<string[]>([]);

export const pathExpanderAtom = atom<string[]>((get) => {
  const deletedCollections = get(collectionHasBeenDeleteAtom);

  return get(pathExpanderPureAtom).filter(
    (path) =>
      !deletedCollections.find((collection) => path.startsWith(collection))
  );
});
