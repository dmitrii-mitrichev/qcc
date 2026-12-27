// The keys Chrome and its relatives encrypt their cookies with. Asked for only when the user has
// said "Import": the system may put a question of its own.

import { execFile } from "node:child_process";
import { pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Browser } from "./browsers.cjs";
import type { Key, Keys } from "./chromium.cjs";
import { secretsOf } from "./keyring.cjs";

/** The user has said no to the system's question: nothing is imported without a word. */
export class Declined extends Error {}

/** `input` goes to the program's standard input. Resolves to what it printed and how it ended. */
export type Run = (program: string, args: readonly string[], input?: string) => Promise<{ code: number; out: string }>;

const run: Run = (program, args, input) =>
  new Promise((done) => {
    const child = execFile(program, [...args], { windowsHide: true, maxBuffer: 1 << 20 }, (error, out) => {
      done({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, out });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });

const derived = (password: string, rounds: number): Key => ({
  cipher: "cbc",
  key: pbkdf2Sync(password, "saltysalt", rounds, 16, "sha1"),
});

export type KeySource = {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  browser: Browser;
  /** Where the browser keeps its profiles, and beside them the key on Windows. */
  root: string;
  run?: Run;
  secrets?: typeof secretsOf;
};

/** `marks`: of the values to be opened. A key that is not to be had is left out. */
export async function keysFor(marks: ReadonlySet<string>, source: KeySource): Promise<Keys> {
  const keys = new Map<string, readonly Key[]>();
  if (source.platform === "darwin") {
    if (marks.has("v10")) keys.set("v10", await macKeys(source));
  } else if (source.platform === "win32") {
    if (marks.has("v10")) keys.set("v10", await windowsKeys(source));
  } else {
    // Without a keyring every browser uses this one password.
    if (marks.has("v10")) keys.set("v10", [derived("peanuts", 1), derived("", 1)]);
    if (marks.has("v11")) keys.set("v11", await linuxKeys(source));
  }
  for (const [mark, found] of keys) if (found.length === 0) keys.delete(mark);
  return keys;
}

async function linuxKeys({ browser, env, secrets = secretsOf }: KeySource): Promise<Key[]> {
  const passwords = await secrets(browser.keyring, env);
  if (passwords === "declined") throw new Declined();
  // Some builds have encrypted with an empty password (crbug.com/40055416).
  return passwords.length > 0 ? [...passwords, ""].map((password) => derived(password, 1)) : [];
}

/** `security` ends with this when there is no such entry. */
const NO_SUCH_ITEM = 44;

async function macKeys({ browser, run: start = run }: KeySource): Promise<Key[]> {
  const { service, account } = browser.keychain;
  const { code, out } = await start("/usr/bin/security", ["find-generic-password", "-w", "-s", service, "-a", account]);
  if (code === 0) return [derived(out.replace(/\r?\n$/, ""), 1003)];
  if (code === NO_SUCH_ITEM) return [];
  throw new Declined();
}

/** Reads base64 and prints base64: the key is never an argument others could see. */
const UNPROTECT = [
  "Add-Type -AssemblyName System.Security",
  "$sealed = [Convert]::FromBase64String([Console]::In.ReadToEnd())",
  "$key = [Security.Cryptography.ProtectedData]::Unprotect($sealed, $null, 'CurrentUser')",
  "[Console]::Out.Write([Convert]::ToBase64String($key))",
].join("; ");

async function windowsKeys({ root, env, run: start = run }: KeySource): Promise<Key[]> {
  let sealed: Buffer;
  try {
    const state = JSON.parse(readFileSync(join(root, "Local State"), "utf8")) as { os_crypt?: { encrypted_key?: unknown } };
    sealed = Buffer.from(String(state.os_crypt?.encrypted_key ?? ""), "base64");
  } catch {
    return [];
  }
  if (sealed.subarray(0, 5).toString("latin1") !== "DPAPI") return [];
  const powershell = env.SystemRoot ? join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe";
  const { code, out } = await start(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", UNPROTECT], sealed.subarray(5).toString("base64"));
  const key = Buffer.from(out.trim(), "base64");
  return code === 0 && key.length === 32 ? [{ cipher: "gcm", key }] : [];
}
