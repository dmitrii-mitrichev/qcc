import { CopyIcon, SmartphoneIcon, TriangleAlertIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { RemotePairResult, RemoteStatusResult } from "../../api/protocol.gen";
import { qrSvg } from "../../api/qr";
import type { WebSocketApi } from "../../api/web";
import { store, useApp } from "../../state/store";
import { copyText } from "../../util/clipboard";
import { errorMessage, relativeTime } from "../../util/format";
import { useNow } from "../../util/useNow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";

/** The daemon's gateway, from the desktop app. */
export function RemoteSettings() {
  const connected = useApp((state) => state.daemon.status === "connected");
  const [status, setStatus] = useState<RemoteStatusResult | null>(null);
  const [listen, setListen] = useState("");
  const [busy, setBusy] = useState(false);
  const [paired, setPaired] = useState<RemotePairResult | null>(null);
  const now = useNow(60_000);

  const run = useCallback(async (step: () => Promise<RemoteStatusResult | void>) => {
    setBusy(true);
    try {
      const next = await step();
      setStatus(next ?? (await store().api.call("remote.status", {})));
    } catch (error) {
      store().showError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (connected) void run(async () => undefined);
  }, [connected, run]);

  if (!connected || !status) return <p className="text-[13px] text-muted-foreground">Not connected to the daemon.</p>;
  const api = store().api;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3 rounded-md border border-(--yellow) px-3 py-2 text-[13px]">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-(--yellow)" />
        <p>
          Plain HTTP: whoever can see the network's traffic can read it and act as a paired device. Turn it on only in
          a network you trust, such as your home Wi-Fi, never in a café or an office.
        </p>
      </div>
      <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-60 flex-1 text-[13px]">
          <div className="flex items-center gap-2">
            <span className="font-medium">Remote access</span>
            <Badge variant={status.address ? "secondary" : "outline"}>
              {status.address ? `on, ${status.address}` : status.enabled ? "on, not listening" : "off"}
            </Badge>
          </div>
          {status.error && <p className="text-destructive">{status.error}</p>}
          {status.url && (
            <p className="text-muted-foreground">
              The app is at <code>{status.url}</code>
            </p>
          )}
          {status.enabled && !status.web_dir && (
            <p className="text-muted-foreground">
              The browser app is not installed beside qccd, so only the API is served. Start qccd with{" "}
              <code>--web-dir</code>.
            </p>
          )}
        </div>
        {status.enabled ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(() => api.call("remote.disable", {}))}>
            Turn off
          </Button>
        ) : (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => api.call("remote.enable", { listen: listen.trim() || null }));
            }}
          >
            <Input
              aria-label="Address to listen on"
              className="w-56 font-mono text-xs"
              placeholder={status.listen ?? "this computer's LAN address"}
              value={listen}
              spellCheck={false}
              onChange={(event) => setListen(event.target.value)}
            />
            <Button size="sm" type="submit" disabled={busy}>
              Turn on
            </Button>
          </form>
        )}
      </section>
      {paired ? (
        <Pairing paired={paired} done={() => setPaired(null)} />
      ) : (
        status.address && (
          <div>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setPaired(await api.call("remote.pair", {}));
                })
              }
            >
              <SmartphoneIcon /> Pair a device
            </Button>
          </div>
        )
      )}
      <section className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold">Devices</h3>
        {status.devices.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">No devices are paired.</p>
        ) : (
          <ItemGroup className="gap-1.5">
            {status.devices.map((device) => (
              <Item key={device.id} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle>{device.name}</ItemTitle>
                  <ItemDescription>
                    {lastSeen(device.last_seen_at ?? null, device.last_address ?? null, now)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(() => api.call("remote.revoke", { device: device.id }))}
                  >
                    Revoke
                  </Button>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
    </div>
  );
}

function lastSeen(at: number | null, address: string | null, now: number): string {
  if (at === null) return "Never connected";
  const age = relativeTime(at, now);
  const from = address ? ` from ${address}` : "";
  return `Last seen ${age === "now" ? "just now" : `${age} ago`}${from}`;
}

function Pairing({ paired, done }: { paired: RemotePairResult; done: () => void }) {
  const [svg, setSvg] = useState<string | null>(null);
  const url = paired.url ?? paired.token;
  useEffect(() => {
    let live = true;
    qrSvg(url).then(
      (drawn) => live && setSvg(drawn),
      (error: unknown) => console.warn("cannot draw the QR code", error),
    );
    return () => {
      live = false;
    };
  }, [url]);
  return (
    <section className="flex flex-wrap items-start gap-4 rounded-md border px-3 py-3 text-[13px]">
      {svg && (
        <img
          alt="QR code of the pairing link"
          className="size-48 shrink-0 rounded bg-white"
          src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
        />
      )}
      <div className="flex min-w-60 flex-1 flex-col gap-2">
        <p>
          <span className="font-medium">{paired.device.name}</span> is paired. Scan the code with the phone's camera, or
          open the link on it:
        </p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate" title={url}>
            {url}
          </code>
          <Button variant="ghost" size="icon-sm" aria-label="Copy the link" onClick={() => void copyText(url)}>
            <CopyIcon />
          </Button>
        </div>
        <p className="text-muted-foreground">
          The link holds the device's token and is shown only now. Do not share it; revoke the device below if it leaks.
        </p>
        <div>
          <Button size="sm" variant="outline" onClick={done}>
            Done
          </Button>
        </div>
      </div>
    </section>
  );
}

/** In a browser: forget the token, to pair again or hand the device on. */
export function ThisDeviceSettings({ api }: { api: WebSocketApi }) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2">
      <p className="min-w-60 flex-1 text-[13px] text-muted-foreground">
        {api.paired
          ? "This browser is paired with qcc over plain HTTP. Forgetting the pairing does not revoke it on the computer: do that with qcc remote revoke."
          : "This browser is not paired."}
      </p>
      {api.paired && (
        <Button variant="outline" size="sm" onClick={() => api.forget()}>
          Forget the pairing
        </Button>
      )}
    </section>
  );
}
