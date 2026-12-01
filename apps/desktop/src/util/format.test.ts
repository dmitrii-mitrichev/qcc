import { describe, expect, it } from "vitest";

import { formatSize } from "./format";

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
