import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { BROWSERS } from "./browsers.cjs";
import { passwordKey, textFile } from "./fakes";
import { Declined, type Run, keysFor } from "./keys.cjs";

const browser = BROWSERS.find(({ id }) => id === "edge")!;
const about = { env: {}, browser, root: "/none" };
const marks = (...all: string[]) => new Set(all);

it("asks the Linux keyring only for what needs it", async () => {
  const secrets = vi.fn(() => Promise.resolve(["ring"]));
  const linux = { ...about, platform: "linux" as const, secrets };
  const plain = await keysFor(marks("v10"), linux);
  expect(plain.get("v10")![0]!.key).toEqual(passwordKey("peanuts"));
  expect(secrets).not.toHaveBeenCalled();
  const both = await keysFor(marks("v10", "v11", "v20"), linux);
  expect(secrets).toHaveBeenCalledExactlyOnceWith(["msedge", "chromium"], {});
  expect(both.get("v11")![0]!.key).toEqual(passwordKey("ring"));
  expect(both.has("v20")).toBe(false);
});

it("tells a keyring without the password from a user who said no", async () => {
  const linux = { ...about, platform: "linux" as const };
  expect((await keysFor(marks("v11"), { ...linux, secrets: () => Promise.resolve([]) })).size).toBe(0);
  await expect(keysFor(marks("v11"), { ...linux, secrets: () => Promise.resolve("declined") })).rejects.toBeInstanceOf(Declined);
});

it("asks the macOS keychain", async () => {
  const answers = (code: number, out = ""): Run => vi.fn(() => Promise.resolve({ code, out }));
  const run = answers(0, "from the keychain\n");
  const mac = { ...about, platform: "darwin" as const };
  const keys = await keysFor(marks("v10"), { ...mac, run });
  expect(run).toHaveBeenCalledWith("/usr/bin/security", ["find-generic-password", "-w", "-s", "Microsoft Edge Safe Storage", "-a", "Microsoft Edge"]);
  expect(keys.get("v10")![0]!.key).toEqual(passwordKey("from the keychain", 1003));
  expect((await keysFor(marks("v10"), { ...mac, run: answers(44) })).size).toBe(0);
  await expect(keysFor(marks("v10"), { ...mac, run: answers(128) })).rejects.toBeInstanceOf(Declined);
});

it("has Windows unseal the key of `Local State`, which is no argument of a program", async () => {
  const root = mkdtempSync(join(tmpdir(), "qcc-keys-"));
  const [sealed, key] = [randomBytes(50), randomBytes(32)];
  const run = vi.fn<Run>(() => Promise.resolve({ code: 0, out: key.toString("base64") }));
  const windows = { ...about, platform: "win32" as const, root, run };
  expect((await keysFor(marks("v10"), windows)).size).toBe(0);
  textFile(join(root, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from("DPAPI"), sealed]).toString("base64") } }));
  expect((await keysFor(marks("v10"), windows)).get("v10")).toEqual([{ cipher: "gcm", key }]);
  const [, args, input] = run.mock.calls[0]!;
  expect(input).toBe(sealed.toString("base64"));
  expect(args.join(" ")).not.toContain(input);
  run.mockResolvedValue({ code: 1, out: "" });
  expect((await keysFor(marks("v10"), windows)).size).toBe(0);
  rmSync(root, { recursive: true, force: true });
});
