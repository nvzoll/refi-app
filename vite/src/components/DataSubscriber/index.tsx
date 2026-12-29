import {
  actionApplyQueryResult,
  actionGetDocs,
  actionSetQueryError,
  actionStoreDocs,
  getDisplayQueryVersion,
} from "@/atoms/firestore.action";
import { queryStatusAtom } from "@/atoms/firestore";
import { store } from "@/atoms/store";
import {
  navigatorCollectionPathAtom,
  navigatorPathAtom,
  querierAtom,
  queryVersionAtom,
  sorterAtom,
} from "@/atoms/navigator";
import { actionSubmitQuery } from "@/atoms/navigator.action";
import { notifyErrorPromise } from "@/atoms/ui.action";
import { ClientDocumentSnapshot } from "@/types/ClientDocumentSnapshot";
import { getCollectionPath, isCollection } from "@/utils/common";
import { deserializeDocumentSnapshotArray } from "firestore-serializers";
import { useEffect, useRef } from "react";
import { useAtomValue } from "jotai";
import { GeoPoint, Timestamp } from "firebase/firestore";
interface ISubscribeResponse {
  addedData: string;
  modifiedData: string;
  removedData: string;
  totalDocs: number;
  queryVersion: number;
  isInitResult: boolean;
}

interface IDataBackgroundResponse {
  docs: string;
  type: "added" | "remove" | "modified";
}

const DataSubscriber = () => {
  const path = useAtomValue(navigatorPathAtom);
  const collectionPath = useAtomValue(navigatorCollectionPathAtom);
  const {
    queryVersion,
    withQuerier,
    startAfter,
    endBefore,
    collectionPath: queryCollectionPath,
  } = useAtomValue(queryVersionAtom);
  const queryOptions = useAtomValue(querierAtom(collectionPath));
  const sortOptions = useAtomValue(sorterAtom(collectionPath));
  const listener = useRef<Function>();
  const subscribeId = useRef<string>("");

  const unsubscribe = () => {
    if (listener && listener.current) {
      listener.current();
    }

    if (subscribeId.current) {
      window.send("fs.unsubscribe", {
        id: subscribeId.current,
      });
    }
  };

  useEffect(() => {
    if (queryCollectionPath === "/") {
      // TODO: Show empty state for choosing collection on the left side
      return;
    }

    let cancelled = false;
    unsubscribe();
    const topicKey = `${queryCollectionPath}.table`;
    listener.current = window.listen(
      topicKey,
      ({
        addedData,
        modifiedData,
        removedData,
        queryVersion: payloadQueryVersion,
        isInitResult,
      }: ISubscribeResponse) => {
        if (cancelled || payloadQueryVersion !== queryVersion) {
          return;
        }

        const addedDocs = ClientDocumentSnapshot.transformFromFirebase(
          deserializeDocumentSnapshotArray(addedData, GeoPoint, Timestamp),
          queryVersion
        );

        const modifiedDocs = ClientDocumentSnapshot.transformFromFirebase(
          deserializeDocumentSnapshotArray(modifiedData, GeoPoint, Timestamp),
          queryVersion
        );

        const removedDocs = ClientDocumentSnapshot.transformFromFirebase(
          deserializeDocumentSnapshotArray(removedData, GeoPoint, Timestamp),
          queryVersion
        );

        actionApplyQueryResult({
          collectionPath: queryCollectionPath,
          queryVersion,
          isInitResult,
          added: addedDocs,
          modified: modifiedDocs,
          removed: removedDocs,
        });
      }
    );

    const unsubscribeError = window.listen(
      "error",
      ({
        error,
        queryVersion: errorVersion,
      }: {
        error: string;
        queryVersion?: number;
      }) => {
        if (!cancelled && errorVersion === queryVersion) {
          actionSetQueryError(queryVersion, error);
        }
      }
    );

    window
      .send("fs.queryCollection.subscribe", {
        topic: topicKey,
        path: queryCollectionPath,
        queryOptions: withQuerier
          ? queryOptions.filter((option) => option.field && option.isActive)
          : [],
        sortOptions,
        queryVersion,
        startAfter,
        endBefore,
      })
      .then(({ id }) => {
        if (cancelled) {
          void window.send("fs.unsubscribe", { id });
          return;
        }
        subscribeId.current = id;
      })
      .catch((error) => {
        if (!cancelled) {
          actionSetQueryError(queryVersion, error.message);
        }
        notifyErrorPromise(error);
      });

    return () => {
      cancelled = true;
      unsubscribeError();
      unsubscribe();
    };
  }, [queryVersion, withQuerier]);

  useEffect(() => {
    // Query document by path
    if (!isCollection(path) && path !== "/") {
      // Wait a little bit before fetch doc data
      requestAnimationFrame(() => {
        actionGetDocs([path]);
      });
    }
  }, [path]);

  useEffect(() => {
    actionSubmitQuery(true, {
      collectionPath,
    });
  }, [collectionPath]);

  useEffect(() => {
    const listener = window.listen(
      "data_background",
      ({ docs, type }: IDataBackgroundResponse) => {
        const hasQueryError =
          store.get(queryStatusAtom(collectionPath)).error !== null;
        const transformDocs = () =>
          ClientDocumentSnapshot.transformFromFirebase(
            deserializeDocumentSnapshotArray(docs, GeoPoint, Timestamp),
            getDisplayQueryVersion(collectionPath)
          ).filter(
            (doc) =>
              hasQueryError ||
              getCollectionPath(doc.ref.path) !== collectionPath
          );
        switch (type) {
          case "added":
            actionStoreDocs({ added: transformDocs() });
            break;
          case "modified":
            actionStoreDocs({ modified: transformDocs() });
            break;
        }
      }
    );

    return () => {
      listener();
    };
  }, [collectionPath]);

  return null;
};

export default DataSubscriber;
