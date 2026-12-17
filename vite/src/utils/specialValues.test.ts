import { describe, expect, it } from "bun:test";
import { GeoPoint, Timestamp } from "firebase/firestore";
import { DocRef } from "firestore-serializers";
import {
  formatGeoPoint,
  formatReference,
  formatSpecialValuesForExport,
  formatTimestamp,
  parseSpecialValue,
} from "./specialValues";

const parsed = (
  type: Parameters<typeof parseSpecialValue>[0],
  value: unknown
) => {
  const result = parseSpecialValue(type, value);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
};

describe("timestamps", () => {
  it.each([
    [1700000000, 0, "2023-11-14T22:13:20.000Z"],
    [1700000000, 123000000, "2023-11-14T22:13:20.123Z"],
    [1700000000, 123456000, "2023-11-14T22:13:20.123456Z"],
    [1700000000, 123456789, "2023-11-14T22:13:20.123456789Z"],
    [0, 5, "1970-01-01T00:00:00.000000005Z"],
    [-1, 500000000, "1969-12-31T23:59:59.500Z"],
    [-62135596800, 0, "0001-01-01T00:00:00.000Z"],
    [253402300799, 999999999, "9999-12-31T23:59:59.999999999Z"],
  ])("formats %d s %d ns and parses it back", (seconds, nanoseconds, text) => {
    const timestamp = new Timestamp(seconds, nanoseconds);

    expect(formatTimestamp(timestamp)).toBe(text);
    expect((parsed("timestamp", text) as Timestamp).isEqual(timestamp)).toBe(
      true
    );
  });

  it.each([
    "2023-11-15T00:13:20+02:00",
    "2023-11-14T16:43:20-05:30",
    "2023-11-14t22:13:20z",
    "2023-11-14 22:13:20Z",
  ])("parses %s", (text) => {
    expect(
      (parsed("timestamp", text) as Timestamp).isEqual(
        new Timestamp(1700000000, 0)
      )
    ).toBe(true);
  });

  it.each([
    ["a number", 1700000000],
    ["no time zone", "2023-11-14T22:13:20"],
    ["February 30", "2023-02-30T00:00:00Z"],
    ["hour 24", "2023-11-14T24:00:00Z"],
    ["ten fractional digits", "2023-11-14T22:13:20.1234567890Z"],
    ["year 0000", "0000-12-31T23:59:59Z"],
    ["past year 9999", "9999-12-31T23:59:59-01:00"],
    ["an offset hour of 24", "2023-11-14T22:13:20+24:00"],
    ["an offset minute of 60", "2023-11-14T22:13:20+02:60"],
  ])("rejects %s", (_, value) => {
    expect(parseSpecialValue("timestamp", value).ok).toBe(false);
  });
});

describe("GeoPoints", () => {
  it("formats latitude, longitude", () => {
    expect(formatGeoPoint(new GeoPoint(-12.5, -0.25))).toBe("-12.5, -0.25");
  });

  it.each([
    ["-12.5, -0.25", -12.5, -0.25],
    ["0,0", 0, 0],
    [" 90 , -180 ", 90, -180],
    ["-90, 180", -90, 180],
    ["1e-7, 0", 1e-7, 0],
  ])("parses %s", (text, latitude, longitude) => {
    expect(
      (parsed("geopoint", text) as GeoPoint).isEqual(
        new GeoPoint(latitude, longitude)
      )
    ).toBe(true);
  });

  it.each([
    ["latitude 91", "91, 0"],
    ["longitude 181", "0, 181"],
    ["trailing junk", "1, 2x"],
    ["a single number", "1"],
    ["three numbers", "1, 2, 3"],
    ["a number", 12],
  ])("rejects %s", (_, value) => {
    expect(parseSpecialValue("geopoint", value).ok).toBe(false);
  });
});

describe("references", () => {
  it("formats the path", () => {
    expect(formatReference(new DocRef("users/u1"))).toBe("users/u1");
  });

  it.each([
    ["users/u1", "users/u1"],
    ["/users/u1/posts/p1", "users/u1/posts/p1"],
  ])("parses %s", (text, path) => {
    const reference = parsed("reference", text);

    expect(reference).toBeInstanceOf(DocRef);
    expect((reference as DocRef).path).toBe(path);
  });

  it.each([
    ["an empty path", ""],
    ["a collection path", "users"],
    ["a trailing slash", "users/u1/"],
    ["an empty segment", "users//u1"],
    ["two leading slashes", "//users/u1"],
    ["a . segment", "./u1"],
    ["a .. segment", "users/.."],
    ["null", null],
  ])("rejects %s", (_, value) => {
    expect(parseSpecialValue("reference", value).ok).toBe(false);
  });
});

describe("formatSpecialValuesForExport", () => {
  it("writes nested special values as plain strings and keeps other strings", () => {
    const special = { __fsSerializer__: "special" };
    const json = JSON.stringify([
      {
        __id__: "d1",
        nested: {
          list: [
            { ...special, type: "DocumentReference", path: "users/u1" },
            { ...special, type: "GeoPoint", latitude: -12.5, longitude: -0.25 },
            {
              ...special,
              type: "Timestamp",
              seconds: 1609459200,
              nanoseconds: 123456000,
            },
          ],
        },
        literal: "__GeoPoint__1###2",
      },
    ]);

    expect(JSON.parse(formatSpecialValuesForExport(json))).toEqual([
      {
        __id__: "d1",
        nested: {
          list: ["users/u1", "-12.5, -0.25", "2021-01-01T00:00:00.123456Z"],
        },
        literal: "__GeoPoint__1###2",
      },
    ]);
  });
});
