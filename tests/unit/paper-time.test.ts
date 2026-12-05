import { describe, expect, it } from "vitest";
import { factoryLocalIso } from "@/lib/format";

describe("factoryLocalIso", () => {
  it("turns a factory-local date and time into the right instant", () => {
    expect(factoryLocalIso("2026-10-01", "18:00", "Asia/Kolkata")).toBe("2026-10-01T12:30:00.000Z");
    expect(factoryLocalIso("2026-01-05", "00:15", "Asia/Kolkata")).toBe("2026-01-04T18:45:00.000Z");
    expect(factoryLocalIso("2026-07-01", "09:00", "Europe/Berlin")).toBe("2026-07-01T07:00:00.000Z");
  });
});
