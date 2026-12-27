// The browsers of this computer whose cookies can be imported, and their profiles.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

import type { ImportSource } from "../bridge.cjs";

export type Browser = {
  id: string;
  name: string;
  engine: "firefox" | "chromium";
  /** The `application` its password is kept under in a Linux keyring; more than one where versions differ. */
  keyring: readonly string[];
  keychain: { service: string; account: string };
  /** Below the folder where programs keep their settings: `Application Support`, `.config` and so on. */
  mac: string;
  windows: { in: "local" | "roaming"; path: string } | null;
  linux: readonly string[];
  /** Below the home directory. */
  linuxHome?: readonly string[];
  flatpak?: { id: string; in: string };
  snap?: string;
};

const chromium = (
  id: string,
  name: string,
  own: Pick<Browser, "mac" | "linux" | "windows"> & Partial<Pick<Browser, "keyring" | "flatpak" | "snap">>,
): Browser => ({ id, name, engine: "chromium", keyring: [id], keychain: { service: `${name} Safe Storage`, account: name }, ...own });

const NO_KEYS = { keyring: [], keychain: { service: "", account: "" } };

export const BROWSERS: readonly Browser[] = [
  {
    id: "firefox",
    name: "Firefox",
    engine: "firefox",
    ...NO_KEYS,
    mac: "Firefox",
    windows: { in: "roaming", path: "Mozilla/Firefox" },
    // Since Firefox 147, unless the old folder is there.
    linux: ["mozilla/firefox"],
    linuxHome: [".mozilla/firefox"],
    flatpak: { id: "org.mozilla.firefox", in: ".mozilla/firefox" },
    snap: "firefox/common/.mozilla/firefox",
  },
  {
    id: "zen",
    name: "Zen",
    engine: "firefox",
    ...NO_KEYS,
    mac: "zen",
    windows: { in: "roaming", path: "zen" },
    linux: ["zen"],
    linuxHome: [".zen", ".var/app/app.zen_browser.zen/zen"],
    flatpak: { id: "app.zen_browser.zen", in: ".zen" },
  },
  chromium("chrome", "Chrome", {
    mac: "Google/Chrome",
    windows: { in: "local", path: "Google/Chrome/User Data" },
    linux: ["google-chrome"],
    flatpak: { id: "com.google.Chrome", in: "config/google-chrome" },
  }),
  chromium("brave", "Brave", {
    mac: "BraveSoftware/Brave-Browser",
    windows: { in: "local", path: "BraveSoftware/Brave-Browser/User Data" },
    linux: ["BraveSoftware/Brave-Browser"],
    flatpak: { id: "com.brave.Browser", in: "config/BraveSoftware/Brave-Browser" },
    snap: "brave/current/.config/BraveSoftware/Brave-Browser",
  }),
  chromium("chromium", "Chromium", {
    mac: "Chromium",
    windows: { in: "local", path: "Chromium/User Data" },
    linux: ["chromium"],
    flatpak: { id: "org.chromium.Chromium", in: "config/chromium" },
    snap: "chromium/common/chromium",
  }),
  {
    ...chromium("edge", "Edge", {
      mac: "Microsoft Edge",
      windows: { in: "local", path: "Microsoft/Edge/User Data" },
      linux: ["microsoft-edge"],
      keyring: ["msedge", "chromium"],
      flatpak: { id: "com.microsoft.Edge", in: "config/microsoft-edge" },
    }),
    keychain: { service: "Microsoft Edge Safe Storage", account: "Microsoft Edge" },
  },
  chromium("vivaldi", "Vivaldi", {
    mac: "Vivaldi",
    windows: { in: "local", path: "Vivaldi/User Data" },
    linux: ["vivaldi"],
    // It has kept Chrome's name there.
    keyring: ["vivaldi", "chrome"],
    flatpak: { id: "com.vivaldi.Vivaldi", in: "config/vivaldi" },
  }),
  chromium("opera", "Opera", {
    mac: "com.operasoftware.Opera",
    windows: { in: "roaming", path: "Opera Software/Opera Stable" },
    linux: ["opera"],
    keyring: ["opera", "chromium"],
    flatpak: { id: "com.opera.Opera", in: "config/opera" },
    snap: "opera/current/.config/opera",
  }),
];

export type Place = { platform: NodeJS.Platform; env: NodeJS.ProcessEnv };

/** A browser's profile with cookies. Paths stay in this process; the window knows it by `id`. */
export type Profile = { id: string; name: string; browser: Browser; root: string; database: string; used: number };

export function rootsOf(browser: Browser, { platform, env }: Place): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === "darwin") return [join(home, "Library", "Application Support", browser.mac)];
  if (platform === "win32") {
    const base = browser.windows && (browser.windows.in === "local" ? env.LOCALAPPDATA : env.APPDATA);
    return browser.windows && base ? [join(base, browser.windows.path)] : [];
  }
  const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config");
  return [
    ...(browser.linuxHome ?? []).map((path) => join(home, path)),
    ...browser.linux.map((path) => join(config, path)),
    ...(browser.flatpak ? [join(home, ".var/app", browser.flatpak.id, browser.flatpak.in)] : []),
    ...(browser.snap ? [join(home, "snap", browser.snap)] : []),
  ];
}

const text = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** The `[ProfileN]` sections of Firefox's `profiles.ini`; the others say which one opens by default. */
export function firefoxProfiles(ini: string, root: string): { name: string; dir: string }[] {
  return ini
    .split(/^\s*(?=\[)/m)
    .filter((section) => /^\[Profile\d+\]/i.test(section))
    .flatMap((section) => {
      const value = (key: string) => new RegExp(`^\\s*${key}\\s*=(.*)$`, "im").exec(section)?.[1]?.trim();
      const path = value("Path");
      if (!path) return [];
      return [{ name: value("Name") || basename(path), dir: value("IsRelative") === "0" ? path : join(root, path) }];
    });
}

function chromiumProfiles(root: string): { name: string; dir: string }[] {
  let names: Record<string, { name?: unknown }> = {};
  try {
    names = (JSON.parse(text(join(root, "Local State"))) as { profile?: { info_cache?: typeof names } }).profile?.info_cache ?? {};
  } catch {
    // The folders say enough.
  }
  let folders: string[] = [];
  try {
    folders = readdirSync(root).filter((name) => name === "Default" || /^Profile \d+$/.test(name) || Object.hasOwn(names, name));
  } catch {
    return [];
  }
  const known = folders.map((folder) => ({ folder, name: names[folder]?.name }));
  return [
    // Opera has long kept its one profile in the root itself.
    { name: "Default", dir: root },
    ...known.map(({ folder, name }) => ({ name: known.length > 1 && typeof name === "string" && name ? name : folder, dir: join(root, folder) })),
  ];
}

/** The newer place first: the old file is left behind when Chromium moves it. */
const DATABASES = { firefox: ["cookies.sqlite"], chromium: ["Network/Cookies", "Cookies"] };

/** When a file was last written, its log included; null for none. */
function writtenAt(path: string): number | null {
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file?.isFile()) return null;
  return Math.max(file.mtimeMs, statSync(`${path}-wal`, { throwIfNoEntry: false })?.mtimeMs ?? 0);
}

/** Every profile with cookies, by browser and the last used first. Only looks at which files there are. */
export function findProfiles(place: Place): Profile[] {
  return BROWSERS.flatMap((browser) => {
    const seen = new Set<string>();
    const found: Profile[] = [];
    for (const root of rootsOf(browser, place)) {
      for (const { name, dir } of browser.engine === "firefox" ? firefoxProfiles(text(join(root, "profiles.ini")), root) : chromiumProfiles(root)) {
        try {
          const database = DATABASES[browser.engine].map((file) => join(dir, file)).find((file) => writtenAt(file) !== null);
          if (!database || seen.has(realpathSync(database))) continue;
          seen.add(realpathSync(database));
          const id = createHash("sha256").update(dir).digest("hex").slice(0, 16);
          found.push({ id, name, browser, root, database, used: writtenAt(database)! });
        } catch {
          // Not ours to read, so not offered.
        }
      }
    }
    return found.sort((a, b) => b.used - a.used);
  });
}

export const sourceOf = ({ id, name, browser }: Profile): ImportSource => ({
  browser: browser.id,
  browserName: browser.name,
  profile: id,
  profileName: name,
});
