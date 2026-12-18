import { describe, expect, it } from "bun:test";
import { createStore } from "jotai";
import { GeoPoint } from "firebase/firestore";
import { ClientDocumentSnapshot } from "@/types/ClientDocumentSnapshot";
import {
  applyDocUpdates,
  applyQueryResultAtom,
  collectionWithQueryAtom,
  displayQueryVersionAtom,
  docAtom,
  fieldAtom,
  queryErrorAtom,
  queryStatusAtom,
} from "./firestore";
import { queryVersionAtom } from "./navigator";

const makeStore = () => {
  const store = createStore();
  store.set(
    docAtom("/c/d"),
    new ClientDocumentSnapshot({ m: { a: 1 } }, "d", "/c/d")
  );
  return store;
};

describe("fieldAtom changed fields", () => {
  it("records only the field itself when a map becomes a string", () => {
    const store = makeStore();

    store.set(fieldAtom("/c/d:m"), "hello");

    expect(store.get(docAtom("/c/d"))!.changedFields()).toEqual(["m"]);
  });

  it("records only the field itself when a map becomes a geopoint", () => {
    const store = makeStore();

    store.set(fieldAtom("/c/d:m"), new GeoPoint(1, 2));

    expect(store.get(docAtom("/c/d"))!.changedFields()).toEqual(["m"]);
  });

  it("records the new child when a key is added to a map", () => {
    const store = makeStore();

    store.set(fieldAtom("/c/d:m"), (current: any) => ({
      ...current,
      b: 2,
    }));

    expect(store.get(docAtom("/c/d"))!.changedFields()).toEqual(["m", "m.b"]);
  });
});

const makeDoc = (collectionPath: string, id: string, queryVersion: number) =>
  new ClientDocumentSnapshot(
    { name: id },
    id,
    `${collectionPath}/${id}`,
    queryVersion
  );

const setQueryVersion = (
  store: ReturnType<typeof createStore>,
  collectionPath: string,
  queryVersion: number
) => {
  store.set(queryVersionAtom, {
    collectionPath,
    queryVersion,
    withQuerier: true,
  });
};

describe("query transition state", () => {
  it("reports loading and empty rows when opening a collection", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: true,
      hasResult: false,
      error: null,
    });
    expect(store.get(collectionWithQueryAtom("/users"))).toEqual([]);
  });

  it("reports loading during the transient frame before queryVersionAtom switches collection", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [makeDoc("/users", "a", 1)],
      modified: [],
      removed: [],
    });

    expect(store.get(queryStatusAtom("/orders"))).toEqual({
      isLoading: true,
      hasResult: false,
      error: null,
    });
    expect(store.get(collectionWithQueryAtom("/orders"))).toEqual([]);
  });

  it("marks an empty initial result as settled with no error", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [],
      modified: [],
      removed: [],
    });

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: false,
      hasResult: true,
      error: null,
    });
    expect(store.get(collectionWithQueryAtom("/users"))).toEqual([]);
  });

  it("keeps previous rows in order while re-querying the same collection", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [makeDoc("/users", "b", 1), makeDoc("/users", "a", 1)],
      modified: [],
      removed: [],
    });

    setQueryVersion(store, "/users", 2);

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: true,
      hasResult: true,
      error: null,
    });
    expect(
      store.get(collectionWithQueryAtom("/users")).map((doc) => doc.id)
    ).toEqual(["b", "a"]);
  });

  it("swaps retained rows to the new result without emitting an empty frame", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [makeDoc("/users", "b", 1), makeDoc("/users", "a", 1)],
      modified: [],
      removed: [],
    });

    const snapshots: string[][] = [];
    const unsubscribe = store.sub(collectionWithQueryAtom("/users"), () => {
      snapshots.push(
        store.get(collectionWithQueryAtom("/users")).map((doc) => doc.id)
      );
    });

    setQueryVersion(store, "/users", 2);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 2,
      isInitResult: true,
      added: [makeDoc("/users", "a", 2), makeDoc("/users", "b", 2)],
      modified: [],
      removed: [],
    });
    unsubscribe();

    expect(snapshots).toEqual([["a", "b"]]);
    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: false,
      hasResult: true,
      error: null,
    });
  });

  it("does not leak rows when switching from a settled collection to another collection", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [makeDoc("/users", "a", 1)],
      modified: [],
      removed: [],
    });

    setQueryVersion(store, "/orders", 2);

    expect(store.get(collectionWithQueryAtom("/orders"))).toEqual([]);
    expect(store.get(queryStatusAtom("/orders"))).toEqual({
      isLoading: true,
      hasResult: false,
      error: null,
    });
  });

  it("stops loading and exposes the error on an initial query failure", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(queryErrorAtom, { queryVersion: 1, message: "Missing index" });

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: false,
      hasResult: false,
      error: "Missing index",
    });
  });

  it("keeps previous rows on a failed re-query and clears the error on the next query", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [makeDoc("/users", "a", 1)],
      modified: [],
      removed: [],
    });

    setQueryVersion(store, "/users", 2);
    store.set(queryErrorAtom, { queryVersion: 2, message: "Invalid field" });

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: false,
      hasResult: true,
      error: "Invalid field",
    });
    expect(
      store.get(collectionWithQueryAtom("/users")).map((doc) => doc.id)
    ).toEqual(["a"]);

    setQueryVersion(store, "/users", 3);

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: true,
      hasResult: true,
      error: null,
    });
  });

  it("ignores errors from an older queryVersion", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 2);
    store.set(queryErrorAtom, { queryVersion: 1, message: "Stale error" });

    expect(store.get(queryStatusAtom("/users"))).toEqual({
      isLoading: true,
      hasResult: false,
      error: null,
    });
  });

  it("keeps a document stamped with displayQueryVersionAtom visible after a failed re-query", () => {
    const store = createStore();
    setQueryVersion(store, "/users", 1);
    store.set(applyQueryResultAtom, {
      collectionPath: "/users",
      queryVersion: 1,
      isInitResult: true,
      added: [makeDoc("/users", "a", 1)],
      modified: [],
      removed: [],
    });

    setQueryVersion(store, "/users", 2);
    store.set(queryErrorAtom, { queryVersion: 2, message: "Failed" });

    const shownVersion = store.get(displayQueryVersionAtom("/users"));
    expect(shownVersion).toBe(1);

    applyDocUpdates(
      (anAtom: any, ...args: any[]) => store.set(anAtom, ...args),
      {
        added: [makeDoc("/users", "a", shownVersion!)],
        modified: [],
        removed: [],
        override: false,
      }
    );

    expect(
      store.get(collectionWithQueryAtom("/users")).map((doc) => doc.id)
    ).toEqual(["a"]);
  });
});
