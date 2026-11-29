#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Launch an isolated GNOME Shell 51 session with Spin My Screen loaded, or
# trigger real DisplayConfig rotations against the running devkit session.
#
# Usage:
#   scripts/nested-session.sh devkit                 # Visible nested GNOME Shell window + Prefs
#   scripts/nested-session.sh rotate [cw|ccw|180|0..3]  # Really rotate Meta-0 in running devkit
#   scripts/nested-session.sh smoke                  # Headless GPU e2e test (real rotation + preview + prefs)

set -euo pipefail

MODE="${1:-devkit}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UUID="spin-my-screen@codgician.me"
DEVKIT_ENV_FILE="/tmp/spin-my-screen-devkit.env"

apply_devkit_rotation() {
    local target="${1:-cw}"
    local bus="${DBUS_SESSION_BUS_ADDRESS:-}"
    if [[ -z "$bus" ]]; then
        echo "Error: DBUS_SESSION_BUS_ADDRESS not set" >&2
        return 1
    fi

    local state serial mode scale current next
    state="$(DBUS_SESSION_BUS_ADDRESS="$bus" gdbus call --session \
        --dest org.gnome.Mutter.DisplayConfig \
        --object-path /org/gnome/Mutter/DisplayConfig \
        --method org.gnome.Mutter.DisplayConfig.GetCurrentState)"

    serial="$(echo "$state" | sed -E 's/^\(uint32 ([0-9]+),.*/\1/')"
    mode="$(echo "$state" | grep -oE "'[0-9]+x[0-9]+@[^']+'" | head -n 1)"
    # Logical monitor tuple: [(x, y, scale, uint32 transform, primary, ...)]
    scale="$(echo "$state" | sed -E "s/.*\[\([0-9-]+, [0-9-]+, ([0-9.]+), uint32 ([0-9]+),.*/\1/")"
    current="$(echo "$state" | sed -E "s/.*\[\([0-9-]+, [0-9-]+, ([0-9.]+), uint32 ([0-9]+),.*/\2/")"

    case "$target" in
        cw)  next="$(((current + 1) % 4))" ;;
        ccw) next="$(((current + 3) % 4))" ;;
        180) next="$(((current + 2) % 4))" ;;
        0|1|2|3) next="$target" ;;
        *) echo "Unknown rotation target: $target (use cw, ccw, 180, or 0..3)" >&2; return 1 ;;
    esac

    echo "Rotating Meta-0: transform $current -> $next (mode=$mode scale=$scale)"
    DBUS_SESSION_BUS_ADDRESS="$bus" gdbus call --session \
        --dest org.gnome.Mutter.DisplayConfig \
        --object-path /org/gnome/Mutter/DisplayConfig \
        --method org.gnome.Mutter.DisplayConfig.ApplyMonitorsConfig \
        "$serial" 1 "[(0, 0, $scale, $next, true, [('Meta-0', $mode, @a{sv} {})])]" "{}" >/dev/null
}

if [[ "$MODE" == "rotate" ]]; then
    if [[ ! -f "$DEVKIT_ENV_FILE" ]]; then
        echo "Error: no running devkit session found ($DEVKIT_ENV_FILE missing). Run 'make nested' first." >&2
        exit 1
    fi
    # shellcheck disable=SC1090
    source "$DEVKIT_ENV_FILE"
    apply_devkit_rotation "${2:-cw}"
    exit 0
fi

GLIB_COMPILE_SCHEMAS="$(command -v glib-compile-schemas || true)"
if [[ -z "$GLIB_COMPILE_SCHEMAS" ]]; then
    GLIB_COMPILE_SCHEMAS="$(find /nix/store -maxdepth 3 -path '*/bin/glib-compile-schemas' 2>/dev/null | head -n 1 || true)"
fi
if [[ -z "$GLIB_COMPILE_SCHEMAS" ]]; then
    echo "Error: glib-compile-schemas not found in PATH" >&2
    exit 1
fi

TMPDIR="$(mktemp -d /tmp/spin-my-screen-session.XXXXXX)"
cleanup_tmpdir() {
    if [[ "$MODE" == "devkit" ]]; then
        rm -f "$DEVKIT_ENV_FILE" 2>/dev/null || true
    fi
    fusermount3 -u "$TMPDIR/runtime/doc" 2>/dev/null || true
    fusermount3 -u "$TMPDIR/runtime/gvfs" 2>/dev/null || true
    rm -rf "$TMPDIR" 2>/dev/null || true
}
trap cleanup_tmpdir EXIT

EXT_DIR="$TMPDIR/data/gnome-shell/extensions/$UUID"
mkdir -p "$EXT_DIR/schemas" "$TMPDIR/config"
cp "$REPO_ROOT/metadata.json" "$EXT_DIR/"
cp -r "$REPO_ROOT/src/." "$EXT_DIR/"
cp "$REPO_ROOT/schemas/"*.gschema.xml "$EXT_DIR/schemas/"
"$GLIB_COMPILE_SCHEMAS" --strict "$EXT_DIR/schemas"

printf 'user-db:user\n' > "$TMPDIR/dconf-profile"

if [[ "$MODE" == "smoke" ]]; then
    mkdir -p "$TMPDIR/runtime"
    chmod 700 "$TMPDIR/runtime"

    timeout 50 env \
        XDG_DATA_HOME="$TMPDIR/data" \
        XDG_CONFIG_HOME="$TMPDIR/config" \
        XDG_RUNTIME_DIR="$TMPDIR/runtime" \
        DCONF_PROFILE="$TMPDIR/dconf-profile" \
        dbus-run-session -- bash -s "$TMPDIR" "$UUID" << 'SMOKE_EOF'
set -euo pipefail
TMPDIR="$1"
UUID="$2"

rotate_meta0() {
    local next="$1"
    local state serial mode scale
    state="$(gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
        --object-path /org/gnome/Mutter/DisplayConfig \
        --method org.gnome.Mutter.DisplayConfig.GetCurrentState)"
    serial="$(echo "$state" | sed -E 's/^\(uint32 ([0-9]+),.*/\1/')"
    mode="$(echo "$state" | grep -oE "'[0-9]+x[0-9]+@[^']+'" | head -n 1)"
    scale="$(echo "$state" | sed -E 's/.*\[\([0-9-]+, [0-9-]+, ([0-9.]+), uint32 [0-9]+,.*/\1/')"
    gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
        --object-path /org/gnome/Mutter/DisplayConfig \
        --method org.gnome.Mutter.DisplayConfig.ApplyMonitorsConfig \
        "$serial" 1 "[(0, 0, $scale, $next, true, [('Meta-0', $mode, @a{sv} {})])]" "{}" >/dev/null
}

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$UUID']"
gsettings set org.gnome.desktop.interface enable-animations true

gnome-shell --headless --virtual-monitor 1200x800 --no-x11 --wayland >"$TMPDIR/shell.log" 2>&1 &
SHELL_PID=$!
trap 'kill "$SHELL_PID" 2>/dev/null || true; wait "$SHELL_PID" 2>/dev/null || true' EXIT

for _ in $(seq 1 80); do
    grep -q "GNOME Shell started" "$TMPDIR/shell.log" 2>/dev/null && break
    sleep 0.2
done
sleep 0.4

INFO="$(gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Extensions.GetExtensionInfo "$UUID")"
echo "$INFO" | grep -q "'state': <1.0>" || {
    echo "FAIL: extension not ACTIVE: $INFO" >&2
    cat "$TMPDIR/shell.log" >&2
    exit 1
}

SCHEMA_DIR="$TMPDIR/data/gnome-shell/extensions/$UUID/schemas"
NEXT_T=1
for fx in floating-card short-arc android-corotate optical-refocus; do
    echo "  Real DisplayConfig rotation (1200x800 <-> 800x1200): $fx -> transform=$NEXT_T"
    gsettings --schemadir "$SCHEMA_DIR" set org.gnome.shell.extensions.spin-my-screen effect "$fx"
    rotate_meta0 "$NEXT_T"
    sleep 0.9
    NEXT_T="$(((NEXT_T + 1) % 4))"
done

echo "  Opening prefs.js (with embedded Cairo animated preview)"
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Extensions.OpenExtensionPrefs "$UUID" "" "{}" >/dev/null
sleep 1.8

gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Extensions.DisableExtension "$UUID" >/dev/null
sleep 0.3

if grep -iE "spin-my-screen|js error|syntaxerror|typeerror|referenceerror|shader|cogl|clutter|glsl|markup|exception|cairo" "$TMPDIR/shell.log"; then
    echo "FAIL: warnings/errors found in shell.log" >&2
    exit 1
fi
echo "PASS: headless GNOME 51 GPU smoke test (real DisplayConfig rotations + embedded prefs preview) succeeded cleanly."
SMOKE_EOF
elif [[ "$MODE" == "devkit" ]]; then
    # Keep host WAYLAND_DISPLAY + XDG_RUNTIME_DIR so mutter-devkit can open a
    # window on the current desktop, while isolating dconf & extensions cleanly.
    env \
        XDG_DATA_HOME="$TMPDIR/data" \
        XDG_CONFIG_HOME="$TMPDIR/config" \
        DCONF_PROFILE="$TMPDIR/dconf-profile" \
        dbus-run-session -- bash -c '
            set -euo pipefail
            TMPDIR="$1"
            UUID="$2"
            ENV_FILE="$3"

            printf "DBUS_SESSION_BUS_ADDRESS=%q\n" "$DBUS_SESSION_BUS_ADDRESS" > "$ENV_FILE"

            gsettings set org.gnome.shell disable-user-extensions false
            gsettings set org.gnome.shell enabled-extensions "['"'"'$UUID'"'"']"
            gsettings set org.gnome.desktop.interface enable-animations true
            gsettings set org.gnome.desktop.interface color-scheme "prefer-dark"

            gnome-shell --devkit --devkit-args="-s 1200x800" --no-x11 --wayland >"$TMPDIR/shell.log" 2>&1 &
            SHELL_PID=$!
            trap "rm -f \"$ENV_FILE\"; kill $SHELL_PID 2>/dev/null || true; wait $SHELL_PID 2>/dev/null || true" EXIT

            for _ in $(seq 1 100); do
                grep -q "GNOME Shell started" "$TMPDIR/shell.log" 2>/dev/null && break
                sleep 0.2
            done
            sleep 0.6

            NESTED_WL="$(grep -oE "Using Wayland display name '\''[^'\'']+'\''" "$TMPDIR/shell.log" | tail -n 1 | sed -E "s/.*'\''([^'\'']+)'\''/\1/" || true)"
            if [[ -n "$NESTED_WL" ]] && command -v kgx >/dev/null 2>&1; then
                WAYLAND_DISPLAY="$NESTED_WL" kgx >/dev/null 2>&1 &
                sleep 0.4
            fi

            gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
                --method org.gnome.Shell.Extensions.OpenExtensionPrefs "$UUID" "" "{}" >/dev/null 2>&1 || true

            echo "Nested GNOME Shell 51 devkit running (display: ${NESTED_WL:-unknown})."
            echo "Trigger real DisplayConfig rotation with: make rotate-cw | make rotate-ccw | make rotate-180"
            wait "$SHELL_PID"
        ' _ "$TMPDIR" "$UUID" "$DEVKIT_ENV_FILE"
else
    echo "Unknown mode: $MODE (use 'devkit', 'rotate', or 'smoke')" >&2
    exit 1
fi
