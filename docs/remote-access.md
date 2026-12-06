# Remote access

Open qcc on a phone or a tablet in the same network: the daemon serves the app to a browser and
its API over a WebSocket, so you can see what the agents do and answer the one that waits for you
without walking to the computer. It is off until you turn it on, and only devices you paired get
in.

```sh
qcc remote enable          # listen on this computer's address in the local network, port 7470
qcc remote pair            # print a QR code: scan it with the phone's camera
qcc remote devices         # the paired devices, when and from where each last connected
qcc remote revoke <id>     # take a device's access away
qcc remote disable         # stop serving the network; devices stay paired
```

## Security: read this first

This first version speaks **plain HTTP**. Nothing between the phone and the computer is
encrypted:

- Anyone who can see the network's traffic — on the same Wi-Fi, or on a router or access point
  between you — can read what the app shows (threads, timelines, files the agents touched) and the
  device's token, and with the token act as that device: send messages to agents, approve their
  commands, start new agents. The API is as powerful as your shell.
- So turn it on **only in a network you trust**, such as your home network, and never in a café, a
  hotel, an office or any other network you share with strangers. Turn it off (`qcc remote
  disable`) when you take the computer elsewhere: it stays on across restarts.
- Revoke a device you lost or no longer use (`qcc remote revoke`), and any device whose link you
  may have shown to someone: the link holds its token.

HTTPS (a certificate of qcc's own, or a reverse proxy in front of the gateway) is planned; until
then, if you need to reach qcc from outside your home, use a VPN to your network rather than
exposing the port.

What the gateway does to keep others out:

- Each device has its own token: 256 random bits. The daemon keeps only a SHA-256 hash of it (in
  `remote.json` in the data directory, readable by you alone), compares in constant time, and
  shows the token once, when the device is paired.
- Everything except the app's own files needs the token: the WebSocket opens, but its first
  message must carry the token, or it is closed. Programs can send it as `Authorization: Bearer`
  on the upgrade instead. There are no cookies, so a page of another site cannot borrow the
  browser's access.
- After 10 wrong tokens from one address in five minutes (50 from all addresses together),
  further attempts are refused until the five minutes are over, even with a right token.
- Every request must name the gateway in its `Host`: an IP address, `localhost`, or a name you
  allowed with `--host`. That stops DNS rebinding, where a page of an attacker's domain made to
  resolve to your computer talks to the gateway from your own browser. A browser's request with an
  `Origin` must come from a page of the gateway itself, which stops other sites from opening a
  WebSocket to it.
- A device may not manage remote access (pair others, revoke, turn it off) and may not read
  secret values (`secret.reveal`), which would cross the network in the clear.

## Turning it on

```sh
qcc remote enable
qcc remote enable --listen 192.168.1.10:7470
qcc remote enable --listen 192.168.1.10 --host desktop.lan
```

Without `--listen` the daemon listens on the address this computer uses in its local network (the
one its default route goes out from), port 7470, and looks it up again every time it starts; it
refuses if that address is not in a private range (`10.x`, `172.16–31.x`, `192.168.x`, link-local).
`--listen` takes an address and a port, or an address alone for port 7470. It is remembered, as is
the gateway being on. `0.0.0.0` listens on every interface, VPNs and container bridges included;
only give it if you mean that.

Give the computer a fixed address so that paired links keep working: most routers can reserve an
address for a device (a "DHCP reservation" or "static lease" for the computer's MAC address). If
the address changes anyway, the devices stay paired; open the app at the new address, or pair
again.

`--host` adds a name the app may be opened by besides IP addresses, such as the name your router
gives the computer (`desktop.lan`) or an mDNS name (`desktop.local`); repeat it for several, and
give the full list each time, as it replaces the one before. A name that is not on the list is
refused (HTTP 421), so an attacker's domain cannot be pointed at your computer.

If the daemon starts before the network is up, the gateway tries again every 30 seconds;
`qcc remote status` shows why it does not listen meanwhile.

## Pairing a phone

1. On the computer, `qcc remote enable` (once), then `qcc remote pair`, optionally with
   `--name "My phone"`. It prints a QR code and the link it encodes,
   `http://<address>:7470/#pair=<token>`.
2. Scan the code with the phone's camera and open the link. The app stores the token in the
   browser's local storage and takes it out of the address bar at once, so it is not left in the
   history of the page or in a bookmark.
3. Bookmark the page or add it to the home screen.

In the desktop app, Settings → Remote access does the same: turn it on, **Pair a device** shows
the QR code and the link, and the list of devices has **Revoke** on each.

A browser without a token (or whose token was revoked) asks for the pairing link: paste it, or
the bare token. On iOS, a page added to the home screen keeps its own storage apart from Safari's,
so pair it again from the home screen app by pasting the link. Settings → This device in the
browser forgets the pairing; that does not revoke it on the computer.

`qcc remote pair --json` prints the device, the token and the link for scripts.

## The app in a browser

It is the same app as the desktop window. On a narrow screen it shows one column: the thread list,
and what you open from it with a **Threads** button back to the list; a thread's side panel opens
over it. A thread that waits for you shows its question or approval in the timeline, answered as
in the window; the composer sends messages, and attaches files picked or pasted on the phone.

What needs the desktop app's backend is left out in a browser:

- opening a thread or a file in your editor or another program;
- system notifications (a page over plain HTTP may not show them);
- the update check and the About tab;
- Browse… buttons for folders and programs: type the path instead;
- dropping files from the computer's file manager onto the composer;
- plugin views drawn from a plugin's own web page (views made of qcc's UI nodes work).

The zoom, the timeline text size and the panel widths are the device's own, kept by the daemon
apart from the computer's and from other devices' (`qcc desktop set zoom 90% --device phone`); the
layout, the editor and the rest are shared. See
[Settings kept by the daemon](desktop.md#settings-kept-by-the-daemon).

The browser keeps the connection open and reconnects by itself, at once when the page comes back
to the foreground: phones suspend pages in the background, so there are no notifications from a
page that is not open.

## Where the app's files come from

The daemon serves the desktop app's built frontend from a folder: `--web-dir` (or `QCC_WEB_DIR`)
of `qccd`, else `web` beside the `qccd` binary, else `../share/qcc/web` from it. `./dev app`
copies the frontend to `~/.local/lib/qcc/web`, and the Nix package `desktop` (the default one)
keeps it in `share/qcc/web` and points its `qccd` there. The dev daemon of `./dev` uses
`apps/desktop/dist`, made by `pnpm build` in `apps/desktop`. The release bundles (`.deb`,
AppImage) and the `qcc` package (CLI and daemon only) do not have it yet: there `qcc remote
status` says the browser app is not found, and only the WebSocket API is served.

## Protocol

The methods behind the commands are `remote.status`, `remote.enable` (`listen`, `hosts`),
`remote.disable`, `remote.pair` (`name`; returns the device, the token and the link) and
`remote.revoke` (`device`: an id, or a name only one device has). A device's WebSocket at `/ws`
carries the same line-delimited JSON-RPC as the unix socket, one message per frame, after the
first frame `{"auth": "<token>"}` is answered with `{"auth": "ok", "device": "<id>"}`. The gateway
closes it with code 4401 for a wrong or revoked token, 4429 while too many wrong tokens were
tried, and 1001 when remote access is turned off. On a device's connection, `desktop.get` and
`desktop.set` without a `device` mean that device's settings, and `desktop.updated` about its
screen settings reaches only its own connections.
