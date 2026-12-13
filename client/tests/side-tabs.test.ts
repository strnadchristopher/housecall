import { describe, expect, it } from "vitest";
import { readSideOpen, sideTabs } from "../src/ui/shell/nav";

describe("sideTabs", () => {
  it("lists people, pinned and search outside a call", () => expect(sideTabs(false)).toEqual(["people", "pins", "search"]));
  it("puts chat first inside a call", () => expect(sideTabs(true)).toEqual(["chat", "people", "pins", "search"]));
});

describe("readSideOpen", () => {
  it("is open until the person closes it", () => {
    expect(readSideOpen(null)).toBe(true);
    expect(readSideOpen("1")).toBe(true);
    expect(readSideOpen("0")).toBe(false);
    expect(readSideOpen("nonsense")).toBe(true);
  });
});
