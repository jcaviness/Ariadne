#!/usr/bin/env bash
# Installs Ariadne for one user, in test mode, without touching anything already on the machine.
#   check     look only, change nothing (default)
#   install   add what is missing, then start the timer in test mode on a local folder
#   trial     slice the test spinning top with the real slicer and print nothing
#   connect   type the printer, camera, Home Assistant or Drive logins on this machine
#   adopt     fill empty settings from an older Ariadne's settings, given on stdin; shows names, never values
#   find      listen for the printer on this network and fill in its serial number and address; sends it nothing
#   swap      take the plate swap moves out of the plate changer maker's own self-test G-code and check them
#   watch     add the free detector that watches a running print for loose strands (about 500 MB, no account, no outside service)
#   remove    take out what install added; programs, settings and job files stay
set -euo pipefail
umask 077

ORCA_VERSION=v2.5.5
ORCA_FILE=OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.5.5.AppImage
ORCA_SHA256=9b54233d2d9bea7f670a5a80db4b4c27c8368e9f07950832caf476ea811586d6
ORCA_COMMIT=3c88cf761ea11187b6b7fb48b2e0dd85ddf8a49a

WATCH_MODEL=https://github.com/TheSpaghettiDetective/obico-server/releases/download/ml-models-2026-11-23/model-weights-5a6b1be1fa.onnx
WATCH_SHA256=0a6ebd8e30dbf6a450c50f9c0a5406f04ba7eb1c99fd5996e888c78bb383b9aa

SRC=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
CONF=${XDG_CONFIG_HOME:-$HOME/.config}/ariadne
ENVF=$CONF/ariadne.env
UNITS=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
ORCA_DIR=$HOME/.local/opt/ariadne-orca-$ORCA_VERSION
ORCA_BIN=$ORCA_DIR/orca
PROFILES=$ORCA_DIR/source/resources/profiles/BBL
TOOLS=$HOME/.local/opt/ariadne-tools
export PATH="$PATH:$TOOLS/bin"
JOBS=$HOME/ariadne-jobs
PACKAGES=(ffmpeg openscad rclone)

say() { printf '%s\n' "$*"; }
die() { say "STOP  $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
missing_packages() { local p; for p in "${PACKAGES[@]}"; do have "$p" || printf '%s ' "$p"; done; }
user_systemd() { systemctl --user show-environment >/dev/null 2>&1; }

set_env() { # KEY, with the value on stdin so it never shows in the process list
  node -e '
    const fs = require("fs"), [f, k] = process.argv.slice(1), v = fs.readFileSync(0, "utf8").replace(/\n$/, "");
    if (/[\r\n]/.test(v)) throw new Error("value has a line break");
    const t = fs.readFileSync(f, "utf8"), re = new RegExp(`^${k}=.*$`, "m"), line = `${k}=${v}`;
    fs.writeFileSync(f + ".new", re.test(t) ? t.replace(re, () => line) : `${t.replace(/\n?$/, "\n")}${line}\n`, { mode: 0o600 });
    fs.renameSync(f + ".new", f);' "$ENVF" "$1"
}

missing_libs() { # shared libraries the slicer still needs on this machine
  LD_LIBRARY_PATH="$ORCA_DIR/app/lib/orca-runtime:$ORCA_DIR/app/bin:$(private_libs)" ldd "$ORCA_DIR/app/bin/orca-slicer" 2>/dev/null | awk '/not found/{print $1}' | sort -u
}

check() {
  local bad=0 m
  . /etc/os-release; say "system   $PRETTY_NAME, $(uname -m), glibc $(ldd --version | awk 'NR==1{print $NF}')"
  say "space    $(df -Ph "$HOME" | awk 'NR==2{print $4}') free in the home folder"
  if have node && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; then say "ok       node $(node -v)"; else say "needs    Node 20 or newer"; bad=1; fi
  for m in "${PACKAGES[@]}"; do if have "$m"; then say "ok       $m"; else say "needs    $m"; fi; done
  if [ -x "$ORCA_BIN" ]; then m=$(missing_libs | tr '\n' ' '); if [ -z "$m" ]; then say "ok       OrcaSlicer $ORCA_VERSION"; else say "needs    libraries for OrcaSlicer: $m"; fi; else say "needs    OrcaSlicer $ORCA_VERSION"; fi
  if user_systemd; then say "ok       user timers"; else say "needs    a normal login for this user, so its timers can run"; bad=1; fi
  if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" = yes ]; then say "ok       timers run while logged out"; else say "needs    timers allowed while logged out"; fi
  if [ -f "$ENVF" ]; then say "found    $ENVF, mode $(sed -n 's/^ARIADNE_MODE=//p' "$ENVF")"; fi
  if systemctl --user cat ariadne-watcher.timer >/dev/null 2>&1; then say "found    ariadne timer: $(systemctl --user is-active ariadne-watcher.timer || true)"; fi
  m=$( (systemctl list-units --all --no-legend --plain; systemctl --user list-units --all --no-legend --plain | grep -v ariadne-watcher) 2>/dev/null | awk '{print $1}' | grep -iE '^(ariadne|bambu|orca|octoprint|klipper|moonraker)' | tr '\n' ' ' || true)
  say "found    other printing services: ${m:-none}"
  return $bad
}

# Programs and libraries that are not on this machine come from its own distribution, checked by apt, and are
# unpacked into a private folder. No root, nothing installed or updated for anyone else, no service restarted.
private_add() {
  have apt-get && have dpkg-deb || die "please add these first: $*"
  local tmp o plan; tmp=$(mktemp -d); mkdir -p "$tmp/lists/partial" "$tmp/cache/archives/partial" "$tmp/debs" "$TOOLS"
  o=(-qq -o "Dir::State::lists=$tmp/lists" -o "Dir::Cache=$tmp/cache" -o Debug::NoLocking=1 -o APT::Sandbox::User=)
  apt-get "${o[@]}" update || die "apt could not read its package lists"
  plan=$(apt-get "${o[@]}" -s install --no-install-recommends "$@" | awk '$1=="Inst"{print $2}') || die "apt cannot find: $*"
  if grep -qxE 'libc6|libc6:.*' <<<"$plan"; then die "this system is behind on updates; update it first"; fi
  (cd "$tmp/debs" && apt-get "${o[@]}" download $plan)
  local d; for d in "$tmp"/debs/*.deb; do dpkg-deb -x "$d" "$TOOLS"; done
  say "added    $(find "$tmp/debs" -name '*.deb' | wc -l) packages, unpacked in $TOOLS only"
}

private_libs() { # every private folder that holds shared libraries
  [ ! -d "$TOOLS" ] || find "$TOOLS" -name '*.so*' \( -type f -o -type l \) -path '*/lib/*' -printf '%h\n' | sort -u | grep -E '/lib(/[a-z0-9_]+-linux-gnu)?(/(blas|lapack|pulseaudio))?$' | paste -sd: - || true
}

wrap() { # NAME, for a program that only exists in the private folder
  local bin=$TOOLS/usr/bin/$1; [ -x "$bin" ] || die "$1 did not unpack"
  mkdir -p "$TOOLS/bin"; printf '#!/bin/sh\nexport LD_LIBRARY_PATH="%s"\nexec "%s" "$@"\n' "$(private_libs)" "$bin" > "$TOOLS/bin/$1"; chmod 700 "$TOOLS/bin/$1"
}

install_orca() {
  [ -d "$ORCA_DIR/app" ] && return 0
  [ "$(uname -m)" = x86_64 ] || die "this OrcaSlicer build is for x86_64"
  local tmp; tmp=$(mktemp -d "$HOME/.ariadne-orca.XXXXXX")
  curl -fsSL --retry 3 -o "$tmp/orca.AppImage" "https://github.com/OrcaSlicer/OrcaSlicer/releases/download/$ORCA_VERSION/$ORCA_FILE"
  echo "$ORCA_SHA256  $tmp/orca.AppImage" | sha256sum -c --quiet || die "the OrcaSlicer download is not the expected file; it was not run ($tmp)"
  chmod +x "$tmp/orca.AppImage"; (cd "$tmp" && ./orca.AppImage --appimage-extract >/dev/null)
  mkdir -p "$ORCA_DIR"; mv "$tmp/squashfs-root" "$ORCA_DIR/app"; unlink "$tmp/orca.AppImage"; rmdir "$tmp"
}

# The app ships its printer settings packed in its own format; the same release's source has them as plain files.
install_profiles() {
  [ -d "$PROFILES/machine" ] && return 0
  have git || die "git is needed first"
  local tmp; tmp=$(mktemp -d "$ORCA_DIR/source.XXXXXX")
  git -c advice.detachedHead=false clone -q --depth 1 --filter=blob:none --sparse -b "$ORCA_VERSION" https://github.com/OrcaSlicer/OrcaSlicer "$tmp"
  [ "$(git -C "$tmp" rev-parse HEAD)" = "$ORCA_COMMIT" ] || die "the OrcaSlicer source is not the expected release ($tmp)"
  git -C "$tmp" sparse-checkout set resources/profiles/BBL; mv -T "$tmp" "$ORCA_DIR/source"
}

wrap_orca() { # its own settings folder, so an OrcaSlicer someone already uses here keeps its settings
  cat > "$ORCA_BIN" <<W
#!/bin/sh
export HOME="$ORCA_DIR/home" XDG_CONFIG_HOME="$ORCA_DIR/home/.config" XDG_CACHE_HOME="$ORCA_DIR/home/.cache" LC_ALL=C
export LD_LIBRARY_PATH="$ORCA_DIR/app/lib/orca-runtime:$ORCA_DIR/app/bin:$(private_libs)"
exec "$ORCA_DIR/app/bin/orca-slicer" "\$@"
W
  chmod 700 "$ORCA_BIN"; mkdir -p "$ORCA_DIR/home/.config"
}

lib_packages() { # names the packages that hold what the slicer is missing
  local libs want=() l p; libs=$(missing_libs)
  for l in $libs; do
    case $l in
      libwebkit2gtk-4.1.so*) p=libwebkit2gtk-4.1-0 ;; libjavascriptcoregtk-4.1.so*) p=libjavascriptcoregtk-4.1-0 ;;
      libGL.so*) p=libgl1 ;; libOpenGL.so*) p=libopengl0 ;; libGLU.so*) p=libglu1-mesa ;; libEGL.so*) p=libegl1 ;;
      libgtk-3.so*|libgdk-3.so*) p=libgtk-3-0t64 ;; libsoup-3.0.so*) p=libsoup-3.0-0 ;; libsecret-1.so*) p=libsecret-1-0 ;;
      libgstreamer-1.0.so*|libgstbase-1.0.so*) p=libgstreamer1.0-0 ;; libgst*) p=libgstreamer-plugins-base1.0-0 ;;
      libwayland-server.so*) p=libwayland-server0 ;; libmspack.so*) p=libmspack0t64 ;; libSM.so*) p=libsm6 ;; libICE.so*) p=libice6 ;;
      libGLX.so*) p=libglx0 ;; libatk-1.0.so*) p=libatk1.0-0t64 ;; libcairo.so*) p=libcairo2 ;; libcairo-gobject.so*) p=libcairo-gobject2 ;;
      libdbus-1.so*) p=libdbus-1-3 ;; libdrm.so*) p=libdrm2 ;; libfontconfig.so*) p=libfontconfig1 ;; libgdk_pixbuf-2.0.so*) p=libgdk-pixbuf-2.0-0 ;;
      libglib-2.0.so*|libgio-2.0.so*|libgobject-2.0.so*|libgmodule-2.0.so*) p=libglib2.0-0t64 ;; libharfbuzz.so*) p=libharfbuzz0b ;;
      libpango-1.0.so*) p=libpango-1.0-0 ;; libpangocairo-1.0.so*) p=libpangocairo-1.0-0 ;; libpangoft2-1.0.so*) p=libpangoft2-1.0-0 ;;
      libwayland-client.so*) p=libwayland-client0 ;; libwayland-egl.so*) p=libwayland-egl1 ;; libxkbcommon.so*) p=libxkbcommon0 ;;
      *) die "OrcaSlicer needs $l and this script does not know which package has it" ;;
    esac
    apt-cache show "$p" >/dev/null 2>&1 || p=${p%t64}
    [[ " ${want[*]-} " == *" $p "* ]] || want+=("$p")
  done
  [ ${#want[@]} = 0 ] || printf '%s ' "${want[@]}"
}

install_all() {
  have node && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || die "Node 20 or newer is needed first"
  local m l p; install_orca; install_profiles
  m=$(missing_packages); l=$(lib_packages); [ -z "$m$l" ] || private_add $m $l
  for p in $m; do wrap "$p"; done
  l=$(missing_libs | tr '\n' ' '); [ -z "$l" ] || die "OrcaSlicer still needs: $l"
  wrap_orca
  mkdir -p "$CONF" "$UNITS" "$JOBS"
  if [ ! -f "$ENVF" ]; then
    install -m 600 "$SRC/config/ariadne.env.example" "$ENVF"
    echo local | set_env ARIADNE_STORAGE; echo "$JOBS" | set_env ARIADNE_LOCAL_DIR
  fi
  echo "$ORCA_BIN" | set_env ARIADNE_SLICER_BIN; echo "$PROFILES" | set_env ARIADNE_SLICER_PROFILES
  local f u; for f in service timer; do
    u=$UNITS/ariadne-watcher.$f
    if [ -f "$u" ] && ! grep -q '^# from deploy/setup.sh' "$u"; then cp -n "$u" "$u.before"; say "note     replaced an older ariadne-watcher.$f; the old one is kept as $u.before"; fi
    sed "1s|^|# from deploy/setup.sh\n|; s#%h/ariadne#$SRC#g; s#/usr/bin/env node#$(command -v node)#; s#^\[Service\]#[Service]\nEnvironment=PATH=/usr/local/bin:/usr/bin:/bin:$TOOLS/bin#" "$SRC/deploy/systemd/ariadne-watcher.$f" > "$UNITS/ariadne-watcher.$f"
  done
  if user_systemd; then
    systemctl --user daemon-reload; systemctl --user enable --now ariadne-watcher.timer
    loginctl enable-linger "$USER" 2>/dev/null || say "note     timers stop when $USER logs out. To change that, run there: sudo loginctl enable-linger $USER"
  else say "note     no user timers in this login, so the timer was not started"; fi
  say "done     Ariadne is installed in $(sed -n 's/^ARIADNE_MODE=//p' "$ENVF") mode"
}

trial() { # its own folders, and no printer, camera or broker address reaches it
  local t; t=$(mktemp -d); mkdir -p "$t/jobs/Inbox"
  if [ -n "${1:-}" ]; then cp "$1"/*.json "$1"/*.scad "$t/jobs/Inbox/"; else
  cp "$SRC/tests/fixtures/spinning_top.scad" "$t/jobs/Inbox/"
  cat > "$t/jobs/Inbox/ZZ-TEST-TOP_job.json" <<'J'
{ "job_id": "ZZ-TEST-TOP", "source_file": "spinning_top.scad", "mode": "dry_run_fallback", "filament": { "type": "PLA" }, "ams_lite": { "target_slot": 1 }, "layer_height_mm": 0.2, "infill_pct": 15 }
J
  fi
  env -i HOME="$HOME" PATH="$PATH" ARIADNE_ENV_FILE=/nonexistent ARIADNE_MODE=dry_run ARIADNE_STATE_DIR="$t/state" ARIADNE_STORAGE=local ARIADNE_LOCAL_DIR="$t/jobs" \
    ARIADNE_SLICER_BIN="$ORCA_BIN" ARIADNE_SLICER_PROFILES="$PROFILES" node "$SRC/bin/ariadne.js" tick
  ls -l "$t/jobs/Sliced"
  local j n; for j in "$t"/jobs/Inbox/*.json; do n=$(sed -n 's/.*"job_id": *"\([^"]*\)".*/\1/p' "$j" | head -1); [ -s "$t/jobs/Sliced/$n.gcode.3mf" ] || die "no sliced file came out for $n; look in $t"; done
  say "done     sliced for the A1 mini. Nothing was sent anywhere. Files: $t"
}

ask() { local v; read -rp "$1 (Enter keeps the current one): " v; [ -z "$v" ] || printf '%s' "$v" | set_env "$2"; }
ask_hidden() { local v; read -rsp "$1, hidden as you type (Enter keeps the current one): " v; echo; [ -z "$v" ] || printf '%s' "$v" | set_env "$2"; }

connect() {
  [ -t 0 ] || die "run this yourself in a terminal on this machine; it asks for logins"
  [ -f "$ENVF" ] || die "run install first"
  case ${1:-} in
    printer) ask "Printer address, from its network screen" ARIADNE_PRINTER_HOST; ask "Printer serial number" ARIADNE_PRINTER_SERIAL; ask_hidden "Printer access code" ARIADNE_PRINTER_ACCESS_CODE ;;
    camera)
      local h u p; read -rp "Camera address: " h; read -rp "Camera account name: " u; read -rsp "Camera account password, hidden as you type: " p; echo
      [ -n "$h" ] && [ -n "$u" ] && [ -n "$p" ] || die "all three are needed; nothing was saved"
      printf '%s\n%s\n%s' "$h" "$u" "$p" | node -e 'const [h,u,p]=require("fs").readFileSync(0,"utf8").split("\n"),e=encodeURIComponent;if(!/^[A-Za-z0-9.-]+$/.test(h))throw new Error("that address looks wrong");process.stdout.write(`rtsp://${e(u)}:${e(p)}@${h}:554/stream1`)' | set_env ARIADNE_CAMERA_URL ;;
    home) ask "Home Assistant broker address" ARIADNE_HA_MQTT_HOST; ask "Broker account name" ARIADNE_HA_MQTT_USER; ask_hidden "Broker password" ARIADNE_HA_MQTT_PASSWORD ;;
    drive)
      rclone listremotes | grep -qx 'ariadne:' || rclone config create ariadne drive scope drive
      local id; read -rp "Id of the Drive folder that holds Inbox, Sliced and Done: " id; [[ $id =~ ^[A-Za-z0-9_-]{10,}$ ]] || die "that is not a folder id"
      rclone lsf "ariadne:" --drive-root-folder-id "$id" --dirs-only | grep -qx 'Inbox/' || die "no Inbox folder there; nothing was changed"
      echo ariadne | set_env ARIADNE_RCLONE_REMOTE; echo "$id" | set_env ARIADNE_DRIVE_ROOT_ID; echo rclone | set_env ARIADNE_STORAGE ;;
    *) die "say which: connect printer, connect camera, connect home or connect drive" ;;
  esac
  node "$SRC/bin/ariadne.js" doctor || true
}

adopt() {
  [ -f "$ENVF" ] || die "run install first"
  [ ! -t 0 ] || die "give the older settings on stdin: deploy/setup.sh adopt < old.env"
  node "$SRC/deploy/adopt.mjs" "$ENVF"
}

find_printer() {
  [ -f "$ENVF" ] || die "run install first"
  node "$SRC/deploy/find.mjs" "$ENVF" "${1:-40}"
}

swap() { # the changer stays switched off; ARIADNE_CYCLER_ENABLED is a separate decision
  [ -f "$ENVF" ] || die "run install first"
  [ -f "${1:-}" ] || die "give the maker's G-code file"
  local out r; out=$CONF/plate-swap.gcode
  node "$SRC/bin/ariadne.js" swapfrom "$1" > "$out.new" || { r=$(cat "$out.new"); unlink "$out.new"; die "$r"; }
  mv "$out.new" "$out"; r=$(node "$SRC/bin/ariadne.js" swapfile "$out") || die "$r"
  echo "$out" | set_env ARIADNE_CYCLER_GCODE; echo "${r#ok }" | set_env ARIADNE_CYCLER_GCODE_SHA256
  say "done     swap moves saved and checked: $(grep -c . "$out") lines, fingerprint ${r#ok }"
}

watch() { # in its own folder; a second run only adds what is missing
  [ -f "$ENVF" ] || die "run install first"
  have npm || die "npm is needed first; it comes with Node"
  [ "$(uname -m)" = x86_64 ] || die "the detector's library is only tried on x86_64"
  local d=$HOME/.local/opt/ariadne-watch; mkdir -p "$d"
  cp "$SRC/deploy/watch/package.json" "$SRC/deploy/watch/package-lock.json" "$d/"
  (cd "$d" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error) # each package is checked against the lock file
  if ! { [ -f "$d/model.onnx" ] && echo "$WATCH_SHA256  $d/model.onnx" | sha256sum -c --quiet; }; then
    curl -fsSL --retry 3 -o "$d/model.new" "$WATCH_MODEL"
    echo "$WATCH_SHA256  $d/model.new" | sha256sum -c --quiet || die "the detector download is not the expected file; it was not used ($d/model.new)"
    mv "$d/model.new" "$d/model.onnx"
  fi
  echo "$d" | set_env ARIADNE_WATCH_DIR
  say "done     running prints are watched from the next pass on. To stop that, empty ARIADNE_WATCH_DIR in $ENVF"
}

remove() {
  systemctl --user disable --now ariadne-watcher.timer 2>/dev/null || true
  systemctl --user stop ariadne-watcher.service 2>/dev/null || true # it can be keeping up with a print; the print itself goes on
  local f; for f in service timer; do [ ! -f "$UNITS/ariadne-watcher.$f" ] || unlink "$UNITS/ariadne-watcher.$f"; done
  systemctl --user daemon-reload 2>/dev/null || true
  say "done     the timer is gone. Kept: $ENVF, $JOBS, $ORCA_DIR and $TOOLS"
}

case ${1:-check} in
  check) check ;; install) install_all ;; trial) trial "${2:-}" ;; connect) connect "${2:-}" ;; adopt) adopt ;; find) find_printer "${2:-}" ;; swap) swap "${2:-}" ;; watch) watch ;; remove) remove ;;
  *) die "use check, install, trial, connect, adopt, find, swap, watch or remove" ;;
esac
