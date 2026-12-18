import { prettifyPath, removeFirebaseSerializeMetaData } from "@/utils/common";
import { FILTER_PREFIX } from "@/utils/contant";
import { formatSpecialValuesForExport } from "@/utils/specialValues";
import exportFromJSON from "export-from-json";
import {
  serializeDocumentSnapshot,
  serializeQuerySnapshot,
} from "firestore-serializers";
import { uniq, uniqueId } from "es-toolkit/compat";
import {
  collectionWithQueryAtom,
  docAtom,
  queryDocOrder,
  queryStatusAtom,
} from "./firestore";
import { actionAddPathExpander } from "./firestore.action";
import {
  IQueryResult,
  navigatorCollectionPathAtom,
  navigatorPathAtom,
  propertyListAtom,
  querierAtom,
  queryHistory,
  queryResultAtom,
  queryVersionAtom,
  sorterAtom,
  WhereFilterOp,
} from "./navigator";
import { store } from "./store";
import { notifyErrorPromise } from "./ui.action";

export const actionGoTo = (path: string): void => {
  store.set(navigatorPathAtom, prettifyPath(path));
};

export const actionRemoveProperty = (
  collectionPath: string,
  property: string
): void => {
  store.set(propertyListAtom(collectionPath), (propertyList) =>
    propertyList.filter((item) => item !== property)
  );
};

export const actionAddProperty = (
  collectionPath: string,
  property: string
): void => {
  store.set(propertyListAtom(collectionPath), (propertyList) =>
    uniq([property, ...propertyList].filter(Boolean))
  );
};

export const actionSetProperty = (
  collectionPath: string,
  properties: string[]
): void => {
  store.set(propertyListAtom(collectionPath), properties);
};

export const actionSubmitQuery = async (
  withQuerier = true,
  option?: {
    startAfter?: string;
    endBefore?: string;
    startAt?: string;
    endAt?: string;
    collectionPath?: string;
  }
): Promise<boolean> => {
  store.set(queryVersionAtom, ({ queryVersion, collectionPath }) => ({
    collectionPath,
    ...option,
    queryVersion: queryVersion + 1,
    withQuerier,
  }));

  if (!withQuerier) {
    const collectionPath = store.get(navigatorCollectionPathAtom);

    store.set(querierAtom(collectionPath), (querierOptions) =>
      querierOptions.map((option) => ({ ...option, isActive: false }))
    );
  }

  return true;
};

export const actionQueryPage = async (isNext = true): Promise<boolean> => {
  const collectionPath = store.get(navigatorCollectionPathAtom);
  if (store.get(queryStatusAtom(collectionPath)).isLoading) {
    return false;
  }
  const lastQuery = queryHistory[queryHistory.length - 2];
  const currentQuery = queryHistory[queryHistory.length - 1];

  const docs = store.get(queryDocOrder(currentQuery.queryVersion));

  if (
    docs.length === 0 &&
    lastQuery &&
    collectionPath === lastQuery.collectionPath
  ) {
    actionSubmitQuery(true, lastQuery);
    return true;
  }

  if (docs.length > 0) {
    if (isNext) {
      actionSubmitQuery(true, {
        startAfter: docs[docs.length - 1],
      });
      return true;
    } else {
      actionSubmitQuery(true, {
        endBefore: docs[0],
      });
      return true;
    }
  }

  return false;
};

export const actionRemoveSorter = (
  collectionPath: string,
  sorterId: string
): void => {
  store.set(sorterAtom(collectionPath), (sorterList) =>
    sorterList.filter((item) => item.id !== sorterId)
  );
};

export const actionAddSorter = (
  collectionPath: string,
  value: { field: string; sort: "asc" | "desc" }
): void => {
  const newSorter = {
    ...value,
    id: uniqueId("fs.sorter"),
  };
  store.set(sorterAtom(collectionPath), (sorterList) => [
    newSorter,
    ...sorterList.filter((sorter) => sorter.field !== newSorter.field),
  ]);
};

const saveExport = (
  serializedDocs: string,
  fileName: string,
  exportType: "json" | "csv"
): boolean => {
  try {
    const data = JSON.parse(
      removeFirebaseSerializeMetaData(
        formatSpecialValuesForExport(serializedDocs),
        ["__path__"]
      )
    );
    exportFromJSON({
      data: exportType === "csv" && !Array.isArray(data) ? [data] : data,
      fileName,
      exportType,
    });
    return true;
  } catch (error) {
    notifyErrorPromise(error as Error);
    return false;
  }
};

const toExportFileName = (collectionPath: string) =>
  collectionPath.replaceAll("/", "_");

export const actionExportCollectionJSON = async (collectionPath: string) => {
  return window
    .send("fs.exportCollection", {
      path: collectionPath,
    })
    .then(({ docs }: { docs: string }) =>
      saveExport(docs, toExportFileName(collectionPath), "json")
    )
    .catch(notifyErrorPromise);
};

export const actionExportCollectionCSV = async (collectionPath: string) => {
  return window
    .send("fs.exportCollection", {
      path: collectionPath,
    })
    .then(({ docs }: { docs: string }) =>
      saveExport(docs, toExportFileName(collectionPath), "csv")
    )
    .catch(notifyErrorPromise);
};

export const actionExportViewJSON = async (): Promise<boolean> => {
  const collectionPath = store.get(navigatorCollectionPathAtom);
  const docs = store.get(collectionWithQueryAtom(collectionPath));

  return saveExport(
    serializeQuerySnapshot({ docs }),
    toExportFileName(collectionPath),
    "json"
  );
};

export const actionExportViewCSV = async (): Promise<boolean> => {
  const collectionPath = store.get(navigatorCollectionPathAtom);
  const docs = store.get(collectionWithQueryAtom(collectionPath));

  return saveExport(
    serializeQuerySnapshot({ docs }),
    toExportFileName(collectionPath),
    "csv"
  );
};

export const actionExportDocJSON = async (
  docPath: string
): Promise<boolean> => {
  const doc = store.get(docAtom(docPath));

  if (!doc) {
    // TODO: Get doc local memory not found
    // TODO: Throw error not found

    return false;
  }

  return saveExport(serializeDocumentSnapshot(doc), doc.id, "json");
};

export const actionExportDocCSV = async (docPath: string): Promise<boolean> => {
  const doc = store.get(docAtom(docPath));

  if (!doc) {
    // TODO: Throw error not found

    return false;
  }

  return saveExport(serializeDocumentSnapshot(doc), doc.id, "csv");
};

export const actionAddFilter = (
  field: string,
  type: WhereFilterOp,
  collectionPath: string
): void => {
  store.set(querierAtom(collectionPath), (filters) => [
    ...filters,
    {
      id: uniqueId(FILTER_PREFIX),
      field,
      operator: {
        type: type,
        values: ["in", "not-in", "array-contains-any"].includes(type)
          ? [""]
          : ("" as any),
      },
      isActive: true,
    },
  ]);
};

export const actionPathExpand = (path: string) => {
  window
    .send("fs.pathExpander", { path: prettifyPath(path) })
    .then((response: string[]) => {
      actionAddPathExpander(response);
    })
    .catch(notifyErrorPromise);
};

export const actionSaveQueryResult = (
  queryVersion: number,
  result: IQueryResult
): void => {
  store.set(queryResultAtom(queryVersion), result);
};
