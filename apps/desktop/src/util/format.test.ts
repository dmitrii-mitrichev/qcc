import { describe, expect, it } from "vitest";

import { baseName, clock, exactNumber, formatSize, percent } from "./format";

describe("formatSize", () => {
  it("counts bytes by 1024 and keeps a decimal only for small numbers", () => {
    expect(formatSize(12)).toBe("12 B");
    expect(formatSize(1023)).toBe("1023 B");
    expect(formatSize(3.4 * 1024)).toBe("3.4 KB");
    expect(formatSize(340 * 1024)).toBe("340 KB");
    expect(formatSize(1_234_567)).toBe("1.2 MB");
    expect(formatSize(50 * 1024 * 1024)).toBe("50 MB");
    expect(formatSize(3 * 1024 ** 4)).toBe("3072 GB");
  });
});

describe("baseName", () => {
  it("names a path by its last part", () => {
    expect(baseName("/home/me/projects/qcc")).toBe("qcc");
    expect(baseName("/home/me/projects/qcc/")).toBe("qcc");
    expect(baseName("src/main.rs")).toBe("main.rs");
    expect(baseName("qcc")).toBe("qcc");
    expect(baseName("/")).toBe("/");
  });
});

describe("numbers", () => {
  it("writes counts in full and shares as percentages", () => {
    expect(exactNumber(1234567)).toBe("1,234,567");
    expect(percent(0.426)).toBe("43%");
    expect(percent(0)).toBe("0%");
    expect(percent(null)).toBe("—");
  });
});

describe("clock", () => {
  it("pads minutes and seconds and adds hours when there are some", () => {
    expect(clock(549_000)).toBe("09m 09s");
    expect(clock(0)).toBe("00m 00s");
    expect(clock(3_909_000)).toBe("1h 05m 09s");
  });
});
