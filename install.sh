#!/bin/sh
# Installs the qcc CLI (`qcc`) and daemon (`qccd`) from a GitHub release.
#
#   curl -LsSf https://raw.githubusercontent.com/quantk/qcc/main/install.sh | sh
#
# It runs the two shell installers that dist publishes with every release, one after the other,
# so that both binaries land in the same directory ($XDG_BIN_HOME, or ~/.local/bin): qccd hands
# agents the qcc next to it. Their options pass through the environment, e.g. QCC_CLI_INSTALL_DIR
# and QCC_DAEMON_INSTALL_DIR, or QCC_CLI_NO_MODIFY_PATH=1 and QCC_DAEMON_NO_MODIFY_PATH=1.
#
# QCC_VERSION=vX.Y.Z installs that tag instead of the latest release (pre-releases included).

set -eu

repo="https://github.com/quantk/qcc"

say() {
    printf 'qcc: %s\n' "$1"
}

fail() {
    printf 'qcc: error: %s\n' "$1" >&2
    exit 1
}

case "$(uname -s)" in
    Linux | Darwin) ;;
    MINGW* | MSYS* | CYGWIN* | Windows_NT)
        fail "Windows is not supported: qccd listens on a unix socket. Use Linux, macOS or WSL."
        ;;
    *)
        fail "unsupported OS '$(uname -s)': releases are built for Linux and macOS only."
        ;;
esac

if [ -n "${QCC_VERSION:-}" ]; then
    case "$QCC_VERSION" in
        v*) tag="$QCC_VERSION" ;;
        *) tag="v$QCC_VERSION" ;;
    esac
    base="$repo/releases/download/$tag"
    what="qcc $tag"
else
    base="$repo/releases/latest/download"
    what="the latest qcc release"
fi

# Prints the body of a URL to stdout, failing on HTTP errors.
if command -v curl >/dev/null 2>&1; then
    fetch() {
        curl --proto '=https' --tlsv1.2 -LsSf "$1"
    }
elif command -v wget >/dev/null 2>&1; then
    fetch() {
        wget --https-only -qO- "$1"
    }
else
    fail "neither curl nor wget is installed; install one of them and run this again."
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "installing $what"

for part in cli daemon; do
    installer="$tmp/qcc-$part-installer.sh"
    url="$base/qcc-$part-installer.sh"
    fetch "$url" >"$installer" ||
        fail "could not download $url (is there such a release? see $repo/releases)"
    sh "$installer" || fail "the installer of qcc-$part failed"
done

say "done: qcc and qccd are installed. Start with 'qcc thread list'; see $repo#getting-started"
