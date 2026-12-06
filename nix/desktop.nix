# The desktop app. Its bin/ also links `qcc` and `qccd`: the app starts the
# qccd next to its own binary, and qccd hands agents the qcc next to itself.
# The frontend is also kept in share/qcc/web for remote access, which this
# package's qccd serves to browsers.
{
  lib,
  rustPlatform,
  cargo-tauri-hook,
  fetchPnpmDeps,
  pnpmConfigHook,
  pnpm,
  nodejs,
  pkg-config,
  wrapGAppsHook3,
  makeShellWrapper,
  webkitgtk_4_1,
  gtk3,
  libsoup_3,
  glib-networking,
  librsvg,
  openssl,
  qcc,
  src,
  version,
}:
rustPlatform.buildRustPackage (finalAttrs: {
  pname = "qcc-desktop";
  inherit version src;

  cargoLock.lockFile = ../Cargo.lock;
  buildAndTestSubdir = "apps/desktop/src-tauri";

  pnpmRoot = "apps/desktop";
  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version;
    inherit pnpm;
    # Only what the dependencies are resolved from, so that the hash changes
    # with the lockfile and nothing else.
    src = lib.fileset.toSource {
      root = ../apps/desktop;
      fileset = lib.fileset.unions [
        ../apps/desktop/package.json
        ../apps/desktop/pnpm-lock.yaml
        ../apps/desktop/pnpm-workspace.yaml
      ];
    };
    fetcherVersion = 4;
    # Changes with apps/desktop/pnpm-lock.yaml; see "Nix packages" in docs/development.md.
    hash = "sha256-ly/XKZf+sdYAsxlPfoVljTzQmfANNPFUPFIj8Y34Li0=";
  };

  nativeBuildInputs = [
    cargo-tauri-hook
    nodejs
    pnpm
    pnpmConfigHook
    pkg-config
    wrapGAppsHook3
    makeShellWrapper
  ];

  buildInputs = [
    webkitgtk_4_1
    gtk3
    libsoup_3
    glib-networking
    librsvg
    openssl
  ];

  doCheck = false;

  postInstall = ''
    ln -s ${qcc}/bin/qcc $out/bin/
    makeShellWrapper ${qcc}/bin/qccd $out/bin/qccd --set-default QCC_WEB_DIR $out/share/qcc/web
    mkdir -p $out/share/qcc
    cp -r "$NIX_BUILD_TOP/$sourceRoot/apps/desktop/dist" $out/share/qcc/web
    desktop=$out/share/applications/qcc.desktop
    substituteInPlace $desktop --replace-fail "Exec=qcc-desktop" "Exec=$out/bin/qcc-desktop"
    grep -q '^StartupWMClass=' $desktop || echo 'StartupWMClass=qcc-desktop' >> $desktop
  '';

  # The DMA-BUF renderer leaves the window blank with some drivers (NVIDIA in
  # particular), so it is off unless asked for. WebKit takes any value of the
  # variable as "disabled", so `0` has to unset it: that takes a shell wrapper,
  # while the hooks would make a binary one.
  dontWrapGApps = true;
  postFixup = ''
    wrapProgramShell $out/bin/qcc-desktop "''${gappsWrapperArgs[@]}" \
      --run 'if [ "''${WEBKIT_DISABLE_DMABUF_RENDERER-}" = 0 ]; then unset WEBKIT_DISABLE_DMABUF_RENDERER; else export WEBKIT_DISABLE_DMABUF_RENDERER="''${WEBKIT_DISABLE_DMABUF_RENDERER-1}"; fi'
  '';

  meta = {
    description = "Control center for coding agents: the desktop app";
    homepage = "https://github.com/quantk/qcc";
    license = lib.licenses.mit;
    mainProgram = "qcc-desktop";
    platforms = lib.platforms.linux;
  };
})
