import { describe, expect, it } from "vitest";
import { AXIS_MAX, buttonName, keyName, pointerAt } from "../src/ui/chords/browser/browserInput";

describe("keyName", () => {
  it("maps letters, digits and the named keys the server accepts", () => {
    expect(keyName("a")).toBe("a");
    expect(keyName("A")).toBe("a");
    expect(keyName("7")).toBe("7");
    expect(keyName(" ")).toBe("spc");
    expect(keyName("Enter")).toBe("ret");
    expect(keyName("PageDown")).toBe("pgdn");
    expect(keyName("/")).toBe("slash");
  });
  it("drops keys the shared browser has no name for", () => {
    for (const key of ["Shift", "Control", "F5", "é", "?", "Unidentified"]) expect(keyName(key)).toBeUndefined();
  });
});

describe("pointerAt", () => {
  const box = { left: 100, top: 50, width: 800, height: 600 };
  it("scales across the letterboxed picture", () => {
    // A 16:9 picture in a 4:3 box is 800 x 450, with 75 px bars above and below.
    expect(pointerAt(box, 1920, 1080, 100, 125)).toEqual({ x: 0, y: 0 });
    expect(pointerAt(box, 1920, 1080, 900, 575)).toEqual({ x: AXIS_MAX, y: AXIS_MAX });
    expect(pointerAt(box, 1920, 1080, 500, 350)).toEqual({ x: Math.round(AXIS_MAX / 2), y: Math.round(AXIS_MAX / 2) });
  });
  it("is nowhere on the bars or before the picture has a size", () => {
    expect(pointerAt(box, 1920, 1080, 500, 60)).toBeUndefined();
    expect(pointerAt(box, 0, 0, 500, 350)).toBeUndefined();
  });
});

describe("buttonName", () => {
  it("names the three mouse buttons", () => {
    expect([0, 1, 2, 3].map(buttonName)).toEqual(["left", "middle", "right", undefined]);
  });
});
