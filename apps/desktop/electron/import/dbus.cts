// As much of D-Bus as talking to the system's keyring takes: calls with answers, and signals. A
// library for it would come with native code or be many times this size.
// https://dbus.freedesktop.org/doc/dbus-specification.html

import { type Socket, connect } from "node:net";
import { join } from "node:path";

/** The first complete type of a signature. */
function firstType(signature: string): string {
  const [kind] = signature;
  if (kind === "a") return `a${firstType(signature.slice(1))}`;
  if (kind !== "(" && kind !== "{") return kind ?? "";
  let depth = 0;
  for (let at = 0; at < signature.length; at++) {
    if ("({".includes(signature[at]!)) depth++;
    else if (")}".includes(signature[at]!) && --depth === 0) return signature.slice(0, at + 1);
  }
  throw new Error("a broken signature");
}

function typesOf(signature: string): string[] {
  const types: string[] = [];
  for (let rest = signature; rest !== ""; rest = rest.slice(types.at(-1)!.length)) types.push(firstType(rest));
  return types;
}

const alignOf = (type: string): number => ({ y: 1, g: 1, v: 1, n: 2, q: 2, x: 8, t: 8, d: 8, "(": 8, "{": 8 })[type[0]!] ?? 4;

/** A variant: the signature of its value, and the value. */
export type Variant = [signature: string, value: unknown];

class Writer {
  private readonly parts: Buffer[] = [];
  length = 0;

  private add(part: Buffer): void {
    this.parts.push(part);
    this.length += part.length;
  }

  pad(to: number): void {
    this.add(Buffer.alloc((to - (this.length % to)) % to));
  }

  private uint(value: number): void {
    this.pad(4);
    const part = Buffer.alloc(4);
    part.writeUInt32LE(value);
    this.add(part);
  }

  write(type: string, value: unknown): void {
    switch (type[0]) {
      case "y":
        return this.add(Buffer.from([value as number]));
      case "b":
        return this.uint(value ? 1 : 0);
      case "u":
        return this.uint(value as number);
      case "s":
      case "o": {
        const text = Buffer.from(value as string);
        this.uint(text.length);
        return this.add(Buffer.concat([text, Buffer.alloc(1)]));
      }
      case "g": {
        const text = Buffer.from(value as string);
        return this.add(Buffer.concat([Buffer.from([text.length]), text, Buffer.alloc(1)]));
      }
      case "v": {
        const [signature, inner] = value as Variant;
        this.write("g", signature);
        return this.write(signature, inner);
      }
      case "(":
      case "{":
        this.pad(8);
        typesOf(type.slice(1, -1)).forEach((each, at) => this.write(each, (value as unknown[])[at]));
        return;
      case "a": {
        const inner = type.slice(1);
        this.uint(0);
        const size = this.parts.at(-1)!;
        this.pad(alignOf(inner));
        const start = this.length;
        for (const each of value as unknown[]) this.write(inner, each);
        size.writeUInt32LE(this.length - start);
        return;
      }
      default:
        throw new Error(`the type ${type} is not written`);
    }
  }

  done(): Buffer {
    return Buffer.concat(this.parts);
  }
}

class Reader {
  constructor(
    private readonly data: Buffer,
    private readonly little: boolean,
    private at = 0,
  ) {}

  pad(to: number): void {
    this.at += (to - (this.at % to)) % to;
  }

  private uint(): number {
    this.pad(4);
    this.at += 4;
    return this.little ? this.data.readUInt32LE(this.at - 4) : this.data.readUInt32BE(this.at - 4);
  }

  private bytes(length: number): Buffer {
    if (this.at + length > this.data.length) throw new Error("a message is cut short");
    this.at += length;
    return this.data.subarray(this.at - length, this.at);
  }

  read(type: string): unknown {
    switch (type[0]) {
      case "y":
        return this.bytes(1)[0];
      case "b":
        return this.uint() !== 0;
      case "u":
      case "i":
      case "h":
        return this.uint();
      case "n":
      case "q":
      case "x":
      case "t":
      case "d":
        this.pad(alignOf(type));
        return this.bytes(alignOf(type));
      case "s":
      case "o":
      case "g": {
        const text = this.bytes(type === "g" ? this.bytes(1)[0]! : this.uint()).toString("utf8");
        this.at++;
        return text;
      }
      case "v": {
        const signature = this.read("g") as string;
        return [signature, this.read(signature)] satisfies Variant;
      }
      case "(":
      case "{":
        this.pad(8);
        return typesOf(type.slice(1, -1)).map((each) => this.read(each));
      case "a": {
        const inner = type.slice(1);
        const length = this.uint();
        this.pad(alignOf(inner));
        if (inner === "y") return Buffer.from(this.bytes(length));
        const end = this.at + length;
        const items: unknown[] = [];
        while (this.at < end) items.push(this.read(inner));
        return items;
      }
      default:
        throw new Error(`the type ${type} is not read`);
    }
  }
}

const CALL = 1;
const ANSWER = 2;
const ERROR = 3;
const SIGNAL = 4;
/** Fields of a message's header. */
const [PATH, INTERFACE, MEMBER, ERROR_NAME, REPLY_TO, DESTINATION, SIGNATURE] = [1, 2, 3, 4, 5, 6, 8] as const;
/** Of the specification; no answer of a keyring comes near it. */
const MAX_MESSAGE = 128 * 1024 * 1024;

export type Call = { to: string; path: string; in: string; name: string; signature?: string; args?: readonly unknown[] };
export type Signal = { path: string; in: string; name: string; args: unknown[] };

type Message = { kind: number; serial: number; fields: Map<number, unknown>; args: unknown[]; size: number };

/** The first message of what has come, or null while it is not whole. */
export function parseMessage(data: Buffer): Message | null {
  if (data.length < 16) return null;
  const little = data[0] === 0x6c;
  const uint = (at: number) => (little ? data.readUInt32LE(at) : data.readUInt32BE(at));
  const body = Math.ceil((16 + uint(12)) / 8) * 8;
  const size = body + uint(4);
  if (size > MAX_MESSAGE) throw new Error("a message is too long");
  if (data.length < size) return null;
  const fields = new Map((new Reader(data.subarray(0, body), little, 12).read("a(yv)") as [number, Variant][]).map(([key, [, value]]) => [key, value]));
  const reader = new Reader(data.subarray(body, size), little);
  const args = typesOf((fields.get(SIGNATURE) as string | undefined) ?? "").map((type) => reader.read(type));
  return { kind: data[1]!, serial: uint(8), fields, args, size };
}

export function writeMessage(kind: number, serial: number, fields: readonly [number, Variant][], signature: string, args: readonly unknown[]): Buffer {
  const body = new Writer();
  typesOf(signature).forEach((type, at) => body.write(type, args[at]));
  const head = new Writer();
  for (const byte of [0x6c, kind, 0, 1]) head.write("y", byte);
  head.write("u", body.length);
  head.write("u", serial);
  head.write("a(yv)", signature === "" ? fields : [...fields, [SIGNATURE, ["g", signature]]]);
  head.pad(8);
  return Buffer.concat([head.done(), body.done()]);
}

function writeCall(serial: number, { to, path, in: owner, name, signature = "", args = [] }: Call): Buffer {
  const fields: [number, Variant][] = [
    [PATH, ["o", path]],
    [INTERFACE, ["s", owner]],
    [MEMBER, ["s", name]],
    [DESTINATION, ["s", to]],
  ];
  return writeMessage(CALL, serial, fields, signature, args);
}

/** Where the user's bus listens, as `net.connect` takes it. */
export function busPaths(env: NodeJS.ProcessEnv): string[] {
  const address = env.DBUS_SESSION_BUS_ADDRESS || (env.XDG_RUNTIME_DIR ? `unix:path=${join(env.XDG_RUNTIME_DIR, "bus")}` : "");
  return address.split(";").flatMap((each) => {
    const [, kind, path] = /^unix:(?:.*,)?(path|abstract)=([^,]+)/.exec(each) ?? [];
    if (!path) return [];
    const plain = decodeURIComponent(path);
    return [kind === "abstract" ? `\0${plain}` : plain];
  });
}

export class BusError extends Error {
  constructor(readonly errorName: string) {
    super(errorName);
  }
}

export class Bus {
  private serial = 0;
  private data = Buffer.alloc(0);
  private readonly waiting = new Map<number, { done: (args: unknown[]) => void; fail: (error: Error) => void }>();
  private readonly listeners = new Set<(signal: Signal) => void>();

  private constructor(private readonly socket: Socket) {
    socket.on("data", (data: Buffer) => this.came(data));
    socket.on("error", () => this.ended());
    socket.on("close", () => this.ended());
  }

  static async open(path: string): Promise<Bus> {
    const socket = connect({ path });
    await new Promise<void>((done, fail) => {
      const user = Buffer.from(String(process.getuid?.() ?? "")).toString("hex");
      let said = "";
      socket.once("error", fail);
      socket.once("close", () => fail(new Error("the bus hung up")));
      socket.once("connect", () => socket.write(`\0AUTH EXTERNAL ${user}\r\n`));
      const hear = (data: Buffer) => {
        said += data.toString("latin1");
        if (!said.includes("\r\n")) return;
        socket.off("data", hear);
        if (!said.startsWith("OK ")) return fail(new Error("the bus refused"));
        socket.write("BEGIN\r\n");
        done();
      };
      socket.on("data", hear);
    }).catch((error: unknown) => {
      socket.destroy();
      throw error;
    });
    const bus = new Bus(socket);
    await bus.call({ to: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", in: "org.freedesktop.DBus", name: "Hello" });
    return bus;
  }

  close(): void {
    this.socket.destroy();
  }

  call(call: Call): Promise<unknown[]> {
    const serial = ++this.serial;
    return new Promise((done, fail) => {
      if (this.socket.destroyed) return fail(new Error("the bus hung up"));
      this.waiting.set(serial, { done, fail });
      this.socket.write(writeCall(serial, call));
    });
  }

  onSignal(listener: (signal: Signal) => void): void {
    this.listeners.add(listener);
  }

  private ended(): void {
    for (const { fail } of this.waiting.values()) fail(new Error("the bus hung up"));
    this.waiting.clear();
  }

  private came(data: Buffer): void {
    this.data = Buffer.concat([this.data, data]);
    try {
      for (let message = parseMessage(this.data); message; message = parseMessage(this.data)) {
        this.data = this.data.subarray(message.size);
        this.take(message);
      }
    } catch {
      // Whatever follows cannot be told apart any more.
      this.socket.destroy();
    }
  }

  private take({ kind, fields, args }: Message): void {
    if (kind === SIGNAL) {
      const signal = { path: String(fields.get(PATH)), in: String(fields.get(INTERFACE)), name: String(fields.get(MEMBER)), args };
      for (const listener of this.listeners) listener(signal);
      return;
    }
    const waiting = this.waiting.get(fields.get(REPLY_TO) as number);
    if (!waiting || (kind !== ANSWER && kind !== ERROR)) return;
    this.waiting.delete(fields.get(REPLY_TO) as number);
    if (kind === ANSWER) waiting.done(args);
    else waiting.fail(new BusError(String(fields.get(ERROR_NAME))));
  }
}
