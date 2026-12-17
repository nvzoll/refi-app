import { GeoPoint, Timestamp } from "firebase/firestore";
import { DocRef, serialItemIsSpecial } from "firestore-serializers";

export type SpecialFieldType = "timestamp" | "geopoint" | "reference";

export type SpecialValue = Timestamp | GeoPoint | DocRef;

export type SpecialValueParseResult =
  { ok: true; value: SpecialValue } | { ok: false; error: string };

const MIN_TIMESTAMP_SECONDS = -62135596800;
const MAX_TIMESTAMP_SECONDS = 253402300799;

const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const GEOPOINT_PATTERN =
  /^\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*,\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/;

export const formatTimestamp = ({
  seconds,
  nanoseconds,
}: {
  seconds: number;
  nanoseconds: number;
}): string => {
  const dateTime = new Date(seconds * 1000).toISOString().slice(0, -5);
  if (nanoseconds % 1_000_000 === 0) {
    return `${dateTime}.${String(nanoseconds / 1_000_000).padStart(3, "0")}Z`;
  }
  if (nanoseconds % 1_000 === 0) {
    return `${dateTime}.${String(nanoseconds / 1_000).padStart(6, "0")}Z`;
  }
  return `${dateTime}.${String(nanoseconds).padStart(9, "0")}Z`;
};

export const formatGeoPoint = ({
  latitude,
  longitude,
}: {
  latitude: number;
  longitude: number;
}): string => `${latitude}, ${longitude}`;

export const formatReference = ({ path }: { path: string }): string => path;

const failure = (error: string): SpecialValueParseResult => ({
  ok: false,
  error,
});

const parseTimestamp = (value: string): SpecialValueParseResult => {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) {
    return failure(
      'A timestamp must look like "2024-01-31T12:00:00.000Z", with a time zone'
    );
  }
  const [, , , , , , , fraction, offsetSign] = match;
  const [year, month, day, hour, minute, second] = match
    .slice(1, 7)
    .map(Number);
  const [offsetHour, offsetMinute] = offsetSign
    ? match.slice(9, 11).map(Number)
    : [0, 0];

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  const isRealDate =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  if (
    !isRealDate ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return failure(`"${value}" is not a valid date and time`);
  }

  const offsetSeconds =
    (offsetSign === "-" ? -1 : 1) * (offsetHour * 3600 + offsetMinute * 60);
  const seconds = date.getTime() / 1000 - offsetSeconds;
  if (seconds < MIN_TIMESTAMP_SECONDS || seconds > MAX_TIMESTAMP_SECONDS) {
    return failure("A timestamp must be between the years 0001 and 9999");
  }
  const nanoseconds = fraction ? Number(fraction.padEnd(9, "0")) : 0;
  return { ok: true, value: new Timestamp(seconds, nanoseconds) };
};

const parseGeoPoint = (value: string): SpecialValueParseResult => {
  const match = GEOPOINT_PATTERN.exec(value);
  if (!match) {
    return failure('A GeoPoint must look like "latitude, longitude"');
  }
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (!(Math.abs(latitude) <= 90)) {
    return failure("Latitude must be between -90 and 90");
  }
  if (!(Math.abs(longitude) <= 180)) {
    return failure("Longitude must be between -180 and 180");
  }
  return { ok: true, value: new GeoPoint(latitude, longitude) };
};

const parseReference = (value: string): SpecialValueParseResult => {
  const path = value.startsWith("/") ? value.slice(1) : value;
  const segments = path.split("/");
  if (
    segments.length % 2 !== 0 ||
    segments.some((segment) => ["", ".", ".."].includes(segment))
  ) {
    return failure(
      'A reference must be a document path like "users/docId", with an even number of segments'
    );
  }
  return { ok: true, value: new DocRef(path) };
};

const SPECIAL_VALUE_PARSERS: Record<
  SpecialFieldType,
  (value: string) => SpecialValueParseResult
> = {
  timestamp: parseTimestamp,
  geopoint: parseGeoPoint,
  reference: parseReference,
};

export const parseSpecialValue = (
  type: SpecialFieldType,
  value: unknown
): SpecialValueParseResult => {
  if (typeof value !== "string") {
    return failure(`A ${type} value must be a string`);
  }
  return SPECIAL_VALUE_PARSERS[type](value);
};

const formatSerializedSpecialValue = (item: any): unknown => {
  switch (item.type) {
    case "DocumentReference":
      return formatReference(item);
    case "GeoPoint":
      return formatGeoPoint(item);
    case "Timestamp":
      return formatTimestamp(item);
    default:
      return item;
  }
};

const formatNestedSpecialValues = (value: unknown): unknown => {
  if (serialItemIsSpecial(value)) {
    return formatSerializedSpecialValue(value);
  }
  if (Array.isArray(value)) {
    return value.map(formatNestedSpecialValues);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        formatNestedSpecialValues(item),
      ])
    );
  }
  return value;
};

export const formatSpecialValuesForExport = (json: string): string =>
  JSON.stringify(formatNestedSpecialValues(JSON.parse(json)));
