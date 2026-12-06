import { describe, expect, it } from "vitest";

import { tokenFrom } from "./web";

describe("tokenFrom", () => {
  const token = "rO5PX8tnYkQjCyePG8UwljKfDv8HEWWKzLKVhW-F2Vc";

  it("reads the token of a pairing link", () => {
    expect(tokenFrom(`http://192.168.1.10:7470/#pair=${token}`)).toBe(token);
    expect(tokenFrom(`#pair=${token}`)).toBe(token);
  });

  it("takes a bare token, trimmed", () => {
    expect(tokenFrom(`  ${token}\n`)).toBe(token);
  });

  it("refuses what is not a token", () => {
    expect(tokenFrom("")).toBeNull();
    expect(tokenFrom("http://192.168.1.10:7470/")).toBeNull();
    expect(tokenFrom("#pair=short")).toBeNull();
    expect(tokenFrom(`#pair=${token}&x=<script>`)).toBeNull();
  });
});
