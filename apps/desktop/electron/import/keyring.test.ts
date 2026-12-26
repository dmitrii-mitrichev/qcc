import { mkdtempSync, rmSync } from "node:fs";
import { type Server, type Socket, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { type Variant, busPaths, parseMessage, writeMessage } from "./dbus.cjs";
import { secretsOf } from "./keyring.cjs";

const [ANSWER, ERROR, SIGNAL] = [2, 3, 4];

type Item = { application: string; password: string; locked: boolean };

/** A bus with nothing but a keyring on it. */
class FakeBus {
  items: Item[] = [];
  /** What the user says when asked to unlock it; null when nobody is asked. */
  unlocks: boolean | null = null;
  readonly calls: string[] = [];
  private readonly server: Server;

  constructor(readonly path: string) {
    this.server = createServer((socket) => this.serve(socket)).listen(path);
  }
  close = () => this.server.close();

  private serve(socket: Socket): void {
    let data = Buffer.alloc(0);
    let begun = false;
    socket.on("data", (came: Buffer) => {
      data = Buffer.concat([data, came]);
      if (!begun) {
        const text = data.toString("latin1");
        if (text.startsWith("\0AUTH") && !text.includes("BEGIN")) return void socket.write("OK 0123\r\n");
        const end = text.indexOf("BEGIN\r\n") + 7;
        begun = true;
        data = data.subarray(end);
      }
      for (let message = parseMessage(data); message; message = parseMessage(data)) {
        data = data.subarray(message.size);
        const { serial, fields, args } = message;
        const [signature, ...values] = this.answer(String(fields.get(3)), String(fields.get(1)), args, socket);
        const reply: [number, Variant][] = [[5, ["u", serial]]];
        // In two pieces, as a socket may give them.
        const bytes = signature === "error" ? writeMessage(ERROR, 1, [...reply, [4, ["s", "org.x.Error"]]], "", []) : writeMessage(ANSWER, 1, reply, signature, values);
        socket.write(bytes.subarray(0, 20));
        socket.write(bytes.subarray(20));
      }
    });
    socket.on("error", () => {});
  }

  private answer(name: string, path: string, args: unknown[], socket: Socket): [string, ...unknown[]] {
    this.calls.push(name);
    const at = (item: Item) => `/item/${this.items.indexOf(item)}`;
    switch (name) {
      case "Hello":
        return ["s", ":1.1"];
      case "AddMatch":
        return [""];
      case "OpenSession":
        return ["vo", ["s", ""], "/session"];
      case "SearchItems": {
        const [[, application]] = args[0] as [[string, string]];
        const found = this.items.filter((item) => item.application === application);
        return ["aoao", found.filter(({ locked }) => !locked).map(at), found.filter(({ locked }) => locked).map(at)];
      }
      case "Unlock":
        return this.unlocks === null ? ["aoo", args[0], "/"] : ["aoo", [], "/prompt"];
      case "Prompt":
        socket.write(writeMessage(SIGNAL, 2, [[1, ["o", "/prompt"]], [2, ["s", "org.freedesktop.Secret.Prompt"]], [3, ["s", "Completed"]]], "bv", [!this.unlocks, ["s", ""]]));
        return [""];
      case "GetSecret":
        return ["(oayays)", [args[0], [], [...Buffer.from(this.items[Number(path.split("/").at(-1))]!.password)], "text/plain"]];
      default:
        return ["error"];
    }
  }
}

let dir: string;
let bus: FakeBus;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qcc-bus-"));
  bus = new FakeBus(join(dir, "bus"));
  env = { DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus.path},guid=1` };
});
afterEach(() => {
  bus.close();
  rmSync(dir, { recursive: true, force: true });
});

it("finds a browser's password", async () => {
  bus.items = [
    { application: "chrome", password: "pässword", locked: false },
    { application: "brave", password: "other", locked: false },
  ];
  expect(await secretsOf(["chrome"], env)).toEqual(["pässword"]);
  expect(await secretsOf(["vivaldi", "chrome"], env)).toEqual(["pässword"]);
  expect(await secretsOf(["edge"], env)).toEqual([]);
  expect(bus.calls).not.toContain("Unlock");
});

it("has the user unlock the keyring, and takes a no", async () => {
  bus.items = [{ application: "chrome", password: "p", locked: true }];
  expect(await secretsOf(["chrome"], env)).toEqual(["p"]);
  bus.unlocks = true;
  expect(await secretsOf(["chrome"], env)).toEqual(["p"]);
  bus.unlocks = false;
  expect(await secretsOf(["chrome"], env)).toBe("declined");
});

it("does without a bus or a keyring", async () => {
  expect(await secretsOf(["chrome"], {})).toEqual([]);
  expect(await secretsOf(["chrome"], { DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(dir, "none")}` })).toEqual([]);
});

it("knows where the bus listens", () => {
  expect(busPaths({ DBUS_SESSION_BUS_ADDRESS: "tcp:host=x;unix:abstract=/tmp/a%20b,guid=1;unix:guid=1,path=/run/bus" })).toEqual(["\0/tmp/a b", "/run/bus"]);
  expect(busPaths({ XDG_RUNTIME_DIR: "/run/user/1" })).toEqual(["/run/user/1/bus"]);
});
