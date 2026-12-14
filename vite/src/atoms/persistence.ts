import { atomWithStorage } from "jotai/utils";

export const USER_SETTINGS_BUCKET = "user-settings";
// Every project's settings were written under this key before each project got its own bucket.
export const SHARED_PROJECT_SETTINGS_BUCKET = "undefined";

export const projectSettingsBucket = (projectId: string): string =>
  `project-settings/${projectId.split("_connect_")[1] ?? projectId}`;

export interface IEntryCodec<T> {
  serialize: (value: T) => unknown;
  deserialize: (stored: any) => T;
}

const readBucket = (bucket: string): Record<string, unknown> => {
  const stored = localStorage.getItem(bucket);
  if (stored === null) {
    return {};
  }

  try {
    const entries = JSON.parse(stored);
    return entries !== null && typeof entries === "object" ? entries : {};
  } catch (error) {
    console.error(error);
    return {};
  }
};

const writeBucket = (bucket: string, entries: Record<string, unknown>) => {
  try {
    localStorage.setItem(bucket, JSON.stringify(entries));
  } catch (error) {
    console.error(error);
  }
};

const readEntries = (
  key: string,
  bucket: string,
  fallbackBucket?: string
): Record<string, unknown> => {
  const entries = readBucket(bucket);
  if (Object.hasOwn(entries, key) || fallbackBucket === undefined) {
    return entries;
  }

  return readBucket(fallbackBucket);
};

const bucketStorage = <T>(
  bucket: string,
  codec?: IEntryCodec<T>,
  fallbackBucket?: string
) => ({
  getItem: (key: string, initialValue: T): T => {
    const entries = readEntries(key, bucket, fallbackBucket);
    if (!Object.hasOwn(entries, key)) {
      return initialValue;
    }

    return codec ? codec.deserialize(entries[key]) : (entries[key] as T);
  },
  setItem: (key: string, value: T) => {
    const entries = readBucket(bucket);
    entries[key] = codec ? codec.serialize(value) : value;
    writeBucket(bucket, entries);
  },
  removeItem: (key: string) => {
    const entries = readBucket(bucket);
    delete entries[key];
    writeBucket(bucket, entries);
  },
});

// The stored entries use this `<key>__<JSON param>` format.
export const familyKey = (key: string, param: string): string =>
  `${key}__${JSON.stringify(param)}`;

export const atomWithBucketStorage = <T>(
  bucket: string,
  key: string,
  initialValue: T,
  codec?: IEntryCodec<T>,
  fallbackBucket?: string
) =>
  atomWithStorage(
    key,
    initialValue,
    bucketStorage(bucket, codec, fallbackBucket),
    {
      getOnInit: true,
    }
  );
