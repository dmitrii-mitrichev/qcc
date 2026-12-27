// Passwords browsers keep in the keyring of a Linux desktop (GNOME Keyring, KDE's, KeePassXC):
// https://specifications.freedesktop.org/secret-service

import { Bus, type Variant, busPaths } from "./dbus.cjs";

const SERVICE = "org.freedesktop.secrets";
const ROOT = "/org/freedesktop/secrets";
/** An object that is not there. */
const NONE = "/";
/** For the user to find and type the keyring's password. */
const ANSWER_MS = 180_000;

/** Bytes, as the service hands a password out: its session, parameters, value and content type. */
type Secret = [string, Buffer, Buffer, string];

/**
 * The passwords kept for `applications`, the first of them that has any. Empty when there are none
 * or no keyring; `declined` when the user would not unlock it.
 */
export async function secretsOf(applications: readonly string[], env: NodeJS.ProcessEnv): Promise<string[] | "declined"> {
  for (const path of busPaths(env)) {
    let bus: Bus;
    try {
      bus = await Bus.open(path);
    } catch {
      continue;
    }
    try {
      return await search(bus, applications);
    } catch {
      return [];
    } finally {
      bus.close();
    }
  }
  return [];
}

async function search(bus: Bus, applications: readonly string[]): Promise<string[] | "declined"> {
  const service = (name: string, signature: string, args: unknown[]) =>
    bus.call({ to: SERVICE, path: ROOT, in: "org.freedesktop.Secret.Service", name, signature, args });
  // Nothing but this user's programs is on the socket, so the password needs no other cover.
  const [, session] = (await service("OpenSession", "sv", ["plain", ["s", ""] satisfies Variant])) as [Variant, string];
  for (const application of applications) {
    const [open, locked] = (await service("SearchItems", "a{ss}", [[["application", application]]])) as [string[], string[]];
    let items = open;
    if (items.length === 0 && locked.length > 0) {
      const [unlocked, prompt] = (await service("Unlock", "ao", [locked])) as [string[], string];
      if (prompt !== NONE && !(await answered(bus, prompt))) return "declined";
      items = prompt === NONE ? unlocked : locked;
    }
    if (items.length === 0) continue;
    const secrets = await Promise.all(
      items.map((path) => bus.call({ to: SERVICE, path, in: "org.freedesktop.Secret.Item", name: "GetSecret", signature: "o", args: [session] })),
    );
    return secrets.map(([secret]) => (secret as Secret)[2].toString("utf8"));
  }
  return [];
}

/** The service asks the user; whether they agreed. */
async function answered(bus: Bus, prompt: string): Promise<boolean> {
  const asked = { path: prompt, in: "org.freedesktop.Secret.Prompt" };
  await bus.call({
    to: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    in: "org.freedesktop.DBus",
    name: "AddMatch",
    signature: "s",
    args: [`type='signal',interface='${asked.in}',path='${prompt}'`],
  });
  let late: NodeJS.Timeout | undefined;
  const answer = new Promise<boolean>((done) => {
    late = setTimeout(() => done(false), ANSWER_MS);
    bus.onSignal(({ path, name, args: [dismissed] }) => {
      if (path === prompt && name === "Completed") done(dismissed === false);
    });
  });
  try {
    await bus.call({ to: SERVICE, ...asked, name: "Prompt", signature: "s", args: [""] });
    return await answer;
  } finally {
    clearTimeout(late);
  }
}
