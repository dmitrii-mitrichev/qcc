# The CLI (`qcc`) and the daemon (`qccd`): what install.sh puts in ~/.local/bin.
{
  lib,
  rustPlatform,
  src,
  version,
}:
rustPlatform.buildRustPackage {
  pname = "qcc";
  inherit version src;

  cargoLock.lockFile = ../Cargo.lock;
  cargoBuildFlags = [
    "-p"
    "qcc-cli"
    "-p"
    "qcc-daemon"
  ];

  # The tests run in CI and in scripts/check.sh. Many of them start daemons,
  # agents' fixtures and git repositories, which the build sandbox is not for.
  doCheck = false;

  meta = {
    description = "Control center for coding agents: the CLI and the daemon";
    homepage = "https://github.com/quantk/qcc";
    license = lib.licenses.mit;
    mainProgram = "qcc";
    platforms = lib.platforms.linux;
  };
}
