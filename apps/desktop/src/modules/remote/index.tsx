// Remote access: the app in a browser on a phone in the local network. In the desktop app a
// Settings tab turns the daemon's gateway on and pairs devices; in a browser the module asks
// for the pairing link when the page has no token, and can forget it.

import { native } from "../../api/platform";
import { NOT_PAIRED, WebSocketApi } from "../../api/web";
import { store } from "../../state/store";
import type { UiModule } from "../../ui/registry";
import { openSettings } from "../settings";
import { PairDialog } from "./PairDialog";
import { RemoteSettings, ThisDeviceSettings } from "./RemoteSettings";

const REMOTE_SECTION = "remote";

export const remoteModule: UiModule = {
  id: "core.remote",
  activate(ui) {
    if (native) {
      ui.settingsSection({
        id: REMOTE_SECTION,
        order: 60,
        title: "Remote access",
        hint: "Open qcc in a phone's browser in the same network: plain HTTP, for a network you trust.",
        render: RemoteSettings,
      });
      ui.command({ id: "remote.settings", title: "Remote access", run: () => openSettings(REMOTE_SECTION) });
      return;
    }
    const api = store().api;
    if (!(api instanceof WebSocketApi)) return;
    ui.settingsSection({
      id: REMOTE_SECTION,
      order: 60,
      title: "This device",
      hint: "How this browser reaches qcc.",
      render: () => <ThisDeviceSettings api={api} />,
    });
    const showPairing = () => ui.showDialog(({ close }) => <PairDialog api={api} close={close} />);
    ui.command({ id: "remote.pair", title: "Pair this browser", run: showPairing });
    let asked = false;
    const askToPair = () => {
      const { daemon } = store().getState();
      const unpaired = daemon.status === "disconnected" && daemon.error.startsWith(NOT_PAIRED);
      if (unpaired && !asked) showPairing();
      asked = unpaired;
    };
    askToPair();
    return store().subscribe(askToPair);
  },
};
