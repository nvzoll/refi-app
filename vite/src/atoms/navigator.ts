import {
  convertFirebaseType,
  getAllColumns,
  getAllColumnsRecursive,
  getCollectionPath,
} from "@/utils/common";
import { produce } from "immer";
import { atom, Getter, SetStateAction } from "jotai";
import { atomWithDefault, RESET } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { isEqual } from "es-toolkit/compat";
import { collectionAtom, projectIdAtom } from "./firestore";
import {
  atomWithBucketStorage,
  familyKey,
  IEntryCodec,
  projectSettingsBucket,
  SHARED_PROJECT_SETTINGS_BUCKET,
} from "./persistence";
import { resolveUpdate } from "./store";
import { Timestamp } from "firebase/firestore";

export const FIELD_TYPES: RefiFS.IFieldType[] = [
  "string",
  "number",
  "boolean",
  "map",
  "array",
  "null",
  "timestamp",
  "geopoint",
  "reference",
];

// TODO: Check if the path exist
export const navigatorPathAtom = atom<string>("/");

export const navigatorCollectionPathAtom = atom<string>((get) => {
  const path = get(navigatorPathAtom);
  return getCollectionPath(path);
});

export type WhereFilterOp =
  | "<"
  | "<="
  | "=="
  | "!="
  | ">="
  | ">"
  | "array-contains"
  | "in"
  | "not-in"
  | "array-contains-any";

type IOperatorValue = string | number | boolean | Timestamp;
export interface INormalOperator {
  type: "<" | "<=" | "==" | "!=" | ">=" | ">" | "array-contains";
  values: IOperatorValue;
}

export interface IArrayOperator {
  type: "in" | "not-in" | "array-contains-any";
  values: IOperatorValue[];
}

interface IQueryEntity {
  id: string;
  field: string;
  operator: INormalOperator | IArrayOperator;
  isActive: boolean;
}

const projectSettingAtomFamily = <T>(
  key: string,
  initialValue: T,
  codec?: IEntryCodec<T>
) => {
  const storedAtom = atomFamily(
    ({ bucket, path }: { bucket: string; path: string }) =>
      atomWithBucketStorage(
        bucket,
        familyKey(key, path),
        initialValue,
        codec,
        SHARED_PROJECT_SETTINGS_BUCKET
      ),
    isEqual
  );
  const projectAtom = (get: Getter, path: string) =>
    storedAtom({ bucket: projectSettingsBucket(get(projectIdAtom)), path });

  return atomFamily((path: string) =>
    atom(
      (get) => get(projectAtom(get, path)),
      (get, set, update: T | typeof RESET | ((prev: T) => T | typeof RESET)) =>
        set(projectAtom(get, path), update)
    )
  );
};

export const querierAtom = projectSettingAtomFamily<IQueryEntity[]>(
  "fs.querier",
  [],
  {
    serialize(input) {
      return JSON.stringify(input, function (this: any, key, value) {
        const raw = this[key];
        // Timestamp.toJSON adds a "type" key; keep the stored layout.
        return raw instanceof Timestamp
          ? { seconds: raw.seconds, nanoseconds: raw.nanoseconds }
          : value;
      });
    },
    deserialize(input) {
      const data = JSON.parse(input);
      if (Array.isArray(data)) {
        const dataWithType = data as IQueryEntity[];
        return dataWithType.map((querier) => {
          // This is not immutable :)
          querier.operator.values = convertFirebaseType(
            querier.operator.values
          );

          return querier;
        });
      }

      return data;
    },
  }
);

export const querierOptionAtom = atomFamily(
  ({ id, path }: { id: string; path: string }) => {
    const anAtom = atom(
      (get) => get(querierAtom(path)).find((query) => query.id === id),
      (get, set, update: SetStateAction<IQueryEntity | undefined>) => {
        const newValue = resolveUpdate(update, get(anAtom));
        const optionIndex = get(querierAtom(path)).findIndex(
          (query) => query.id === id
        );
        if (optionIndex >= 0) {
          set(
            querierAtom(path),
            produce((querier) => {
              querier[optionIndex] = newValue;
            })
          );
        }
      }
    );
    return anAtom;
  },
  isEqual
);

export interface ISorterEntity {
  id: string;
  field: string;
  sort: "asc" | "desc";
}

export const sorterAtom = atomFamily((_path: string) =>
  atom<ISorterEntity[]>([])
);

export interface IQueryVersion {
  queryVersion: number;
  withQuerier: boolean;
  startAfter?: string;
  endBefore?: string;
  startAt?: string;
  endAt?: string;
  collectionPath: string;
}

export const queryHistory: IQueryVersion[] = [];

export const queryVersionAtom = atom(
  {
    collectionPath: "/",
    queryVersion: 0,
    withQuerier: true,
  } as IQueryVersion,
  (get, set, update: SetStateAction<IQueryVersion>) => {
    const queryVersion = resolveUpdate(update, get(queryVersionAtom));
    set(queryVersionAtom, queryVersion);
    queryHistory.push(queryVersion);
  }
);

export interface IQueryResult {
  start?: string;
  end?: string;
  collectionPath: string;
}

export const queryResultAtom = atomFamily((_queryVersion: number) =>
  atomWithDefault<IQueryResult>((get) => ({
    collectionPath: get(navigatorCollectionPathAtom),
  }))
);

export const allColumnsAtom = atom<string[]>((get) => {
  const collectionPath = get(navigatorCollectionPathAtom);
  const collections = get(collectionAtom(collectionPath));

  return getAllColumns(collections);
});

export const allColumnsRecursiveAtom = atom<string[]>((get) => {
  const collectionPath = get(navigatorCollectionPathAtom);
  const collections = get(collectionAtom(collectionPath));

  return getAllColumnsRecursive(collections);
});

export const propertyListCoreAtom = projectSettingAtomFamily<string[] | null>(
  "fs/propertyList",
  null
);

export const propertyListAtom = atomFamily((path: string) => {
  const anAtom = atom(
    (get): string[] => get(propertyListCoreAtom(path)) || [],
    (get, set, update: SetStateAction<string[]>) => {
      set(propertyListCoreAtom(path), resolveUpdate(update, get(anAtom)));
    }
  );
  return anAtom;
});
