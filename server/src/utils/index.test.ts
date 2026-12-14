import { describe, expect, it } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { convertFirebaseType } from "./index";

describe("convertFirebaseType", () => {
  it.each([
    ["whole seconds", { seconds: 1700000000, nanoseconds: 0 }],
    ["the epoch", { seconds: 0, nanoseconds: 0 }],
    ["nanoseconds", { seconds: 1700000000, nanoseconds: 123456789 }],
  ])("revives a timestamp at %s", (_, value) => {
    const result = convertFirebaseType(value);
    const inArray = convertFirebaseType([value]);

    expect(result).toBeInstanceOf(Timestamp);
    expect(
      result.isEqual(new Timestamp(value.seconds, value.nanoseconds))
    ).toBe(true);
    expect(inArray[0]).toBeInstanceOf(Timestamp);
    expect(inArray[0].isEqual(result)).toBe(true);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a number", 0],
    ["a string", "2023-11-14"],
    ["a map without seconds", { nanoseconds: 0 }],
    ["a map with string seconds", { seconds: "1", nanoseconds: 0 }],
  ])("passes %s through", (_, value) => {
    expect(convertFirebaseType(value)).toBe(value);
    expect(convertFirebaseType([value])).toEqual([value]);
  });
});
