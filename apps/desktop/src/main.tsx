import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { tauriApi } from "./api/api";
import { builtinModules } from "./modules";
import { App } from "./shell/App";
import { AppStore, provideStore } from "./state/store";
import { ui } from "./ui/registry";
import "./styles.css";

const store = new AppStore(tauriApi);
provideStore(store);
store.start();
for (const module of builtinModules) ui.activate(module);
// Open tabs of a kind no module draws any more (one that went away) are let go.
store.dropUnknownTabKinds(ui.hasTabKind);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
