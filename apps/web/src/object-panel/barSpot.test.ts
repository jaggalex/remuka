import { describe, expect, it } from "vitest";
import { areaAt } from "../selection-ui/placement";
import { clearOfObject } from "./barSpot";

const object = areaAt(150, 300, 100, 64);
const corners = [areaAt(128, 278, 44, 44), areaAt(228, 342, 44, 44)];

describe("a bar that lies on its own object (ADR-365 §7)", () => {
  it("stays where it is while the object is in sight", () => {
    expect(clearOfObject(areaAt(8, 200, 370, 94), { object, controls: [] }, 790)).toBeNull();
    // Beside it is as good as above it.
    expect(clearOfObject(areaAt(260, 290, 100, 94), { object, controls: [] }, 790)).toBeNull();
  });

  it("goes above by the height it has, clear of the corners", () => {
    const one = clearOfObject(areaAt(8, 260, 370, 52), { object, controls: corners }, 790);
    const two = clearOfObject(areaAt(8, 260, 370, 94), { object, controls: corners }, 790);
    expect([one, two]).toEqual([278 - 12 - 52, 278 - 12 - 94]);
  });

  it("goes under an object at the top", () => {
    const top = areaAt(150, 6, 100, 64);
    expect(clearOfObject(areaAt(74, 14, 264, 104), { object: top, controls: [] }, 790)).toBe(82);
  });

  it("leaves the object alone in sight when the corners do not fit too", () => {
    const low = areaAt(150, 110, 100, 64);
    expect(clearOfObject(areaAt(8, 60, 370, 86), { object: low, controls: [areaAt(128, 88, 44, 108)] }, 220)).toBe(12);
  });

  it("keeps its place when there is no room on either side", () => {
    expect(clearOfObject(areaAt(8, 14, 370, 94), { object: areaAt(80, 20, 300, 740), controls: [] }, 790)).toBeNull();
  });
});
