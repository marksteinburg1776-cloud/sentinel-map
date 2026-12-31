import argparse
import base64
import getpass
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

SITE = "https://marksteinburg1776-cloud.github.io/sentinel-map/assets/app/"
HERE = os.path.dirname(os.path.abspath(__file__))

REMOTE = r'''
D="$1"; FRESH="$2"; OTHERS="$3"; SUM="$4"; WIFI="$5"
P=com.pip.v1radar
PATH="$PATH:/system/bin:/system/xbin:/vendor/bin"; export PATH
say() { echo ">> $*"; }
V=$(getprop ro.build.version.release 2>/dev/null)
if [ -z "$V" ]; then say "STOP: this device is not running Android."; exit 3; fi
U=$(id -u)
if [ "$U" != 0 ] && [ "$U" != 2000 ] && [ -z "$V1_RETRY" ]; then
  export V1_RETRY=1
  if su 0 id >/dev/null 2>&1; then exec su 0 env V1_RETRY=1 sh "$0" "$@"; fi
  if su -c id >/dev/null 2>&1; then exec su -c "V1_RETRY=1 sh '$0' '$1' '$2' '$3' '$4' '$5'"; fi
  say "STOP: this SSH login is not allowed to install apps, and there is no root (su)."
  exit 4
fi
say "Android $V, $(getprop ro.product.model), $(getprop ro.product.cpu.abi)"
if [ "$(sha256sum "$D/v1radar.apk" | cut -c1-64)" != "$SUM" ]; then say "STOP: the app was damaged while copying. Run this again."; exit 8; fi
A=/data/local/tmp/v1radar.apk
[ "$D/v1radar.apk" = "$A" ] || cp "$D/v1radar.apk" "$A"
chmod 644 "$A"
OUT=$(pm install -r -g "$A" 2>&1)
case "$OUT" in
  *Success*) ;;
  *INCOMPATIBLE*|*DOWNGRADE*)
    if [ "$FRESH" = y ]; then
      say "Removing the old copy made on another computer"
      pm uninstall $P >/dev/null 2>&1
      OUT=$(pm install -r -g "$A" 2>&1)
    else
      say "STOP: an older copy made on another computer is installed. Run this again and answer y to removing it."
      rm -f "$A"; exit 5
    fi ;;
esac
rm -f "$A"
case "$OUT" in *Success*) say "App installed" ;; *) say "STOP: install failed: $OUT"; exit 6 ;; esac

for X in BLUETOOTH_SCAN BLUETOOTH_CONNECT ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION POST_NOTIFICATIONS; do
  pm grant $P android.permission.$X >/dev/null 2>&1
done
appops set $P REQUEST_INSTALL_PACKAGES allow >/dev/null 2>&1
appops set $P RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1
dumpsys deviceidle whitelist +$P >/dev/null 2>&1
svc bluetooth enable >/dev/null 2>&1
svc power stayon true >/dev/null 2>&1
say "Permissions, background running and self-updates allowed"

if [ "$OTHERS" != - ]; then
  for Q in $(echo "$OTHERS" | tr , ' '); do
    am force-stop "$Q" >/dev/null 2>&1
    pm disable-user --user 0 "$Q" >/dev/null 2>&1
    if pm list packages -d | grep -qx "package:$Q"; then say "Turned off $Q (undo: pm enable $Q)"; else say "PROBLEM: could not turn off $Q. Uninstall it on the Pi"; fi
  done
fi
pm enable $P >/dev/null 2>&1

if [ "$WIFI" != - ]; then
  SSID=$(echo "$WIFI" | base64 -d | head -n 1); PASS=$(echo "$WIFI" | base64 -d | tail -n +2 | head -n 1)
  svc wifi enable >/dev/null 2>&1
  if [ -n "$PASS" ]; then cmd wifi add-network "$SSID" wpa2 "$PASS" >/dev/null 2>&1; else cmd wifi add-network "$SSID" open >/dev/null 2>&1; fi
  if cmd wifi list-networks 2>/dev/null | grep -qF "$SSID"; then say "Wi-Fi '$SSID' saved, the Pi joins it by itself"; else say "PROBLEM: could not save the Wi-Fi network"; fi
fi

am force-stop $P >/dev/null 2>&1
am start -n $P/.MainActivity >/dev/null 2>&1
I=0
while [ $I -lt 20 ]; do
  sleep 1; I=$((I + 1))
  dumpsys activity services $P 2>/dev/null | grep -q 'isForeground=true' && break
done
sleep 4
input keyevent 3 >/dev/null 2>&1
OK=y
report() { dumpsys activity service $P/.background.V1Service 2>/dev/null; }
if ! dumpsys activity services $P 2>/dev/null | grep -q 'isForeground=true'; then say "PROBLEM: the app did not stay running"; OK=n; else say "Running in the background"; fi
say "Waiting up to 60 seconds for the V1 and the map..."
I=0
while [ $I -lt 30 ]; do
  R=$(report)
  case "$R" in *"V1 link: CONNECTED"*online=true*) break ;; esac
  sleep 2; I=$((I + 1))
done
case "$R" in *online=true*) say "Connected to the Tesla map" ;; *) say "PROBLEM: the app cannot reach the Tesla map"; OK=n ;; esac
case "$R" in *"V1 link: CONNECTED"*) say "CONNECTED TO THE V1" ;; *) say "NOT CONNECTED TO THE V1 YET. Is it on? Close any V1 app on your phones"; echo "$R" | sed -n '/V1 link/,$p' | head -20 ;; esac
if [ "$(settings get global bluetooth_on)" = 1 ]; then say "Bluetooth is on"; else say "PROBLEM: Bluetooth is off. Turn it on in the Pi's settings"; OK=n; fi
if ping -c 1 -W 3 broker.emqx.io >/dev/null 2>&1 || ping -c 1 -W 3 8.8.8.8 >/dev/null 2>&1; then say "Internet works"; else say "NOTE: could not confirm internet from the Pi"; fi
[ $OK = y ] && say "ALL DONE" && exit 0
exit 7
'''


LIST = """
BT=$(dumpsys bluetooth_manager 2>/dev/null)
for Q in $(pm list packages -e 2>/dev/null | cut -d: -f2); do
  case "$Q" in com.pip.v1radar|android|com.android.*|com.google.*|com.rockchip.*) continue ;; esac
  W=""
  echo "$BT" | grep -qF "$Q" && W="using Bluetooth right now"
  if [ -z "$W" ]; then
    F=$(pm path "$Q" 2>/dev/null | head -n 1 | cut -d: -f2)
    case "$F" in /data/*) unzip -p "$F" 2>/dev/null | grep -qaiE 'emqx|sentinelmap|92a0aff4-9e05-11e2|valentine' && W="made for the V1 or the map" ;; esac
  fi
  if [ -z "$W" ]; then
    echo "$Q" | grep -qiE 'v1|valentine|tesla|sentinel|radar' && W="name looks related"
  fi
  [ -n "$W" ] && echo "CAND $Q $W"
done
echo "LISTED"
"""

CHECK = """
echo; dumpsys activity service com.pip.v1radar/.background.V1Service 2>/dev/null | sed -n '/V1 Radar version/,$p'
pidof com.pip.v1radar >/dev/null || echo "The app is NOT running"
cmd wifi status | grep -E 'is connected|not connected|is enabled|is disabled' | cut -c1-90
"""


def port_open(host, port, wait=0.7):
    try:
        with socket.create_connection((host, port), wait):
            return True
    except OSError:
        return False


def find_pi():
    own = {a for a in socket.gethostbyname_ex(socket.gethostname())[2] if not a.startswith(("127.", "169.254."))}
    hosts = []
    for address in own:
        base = address.rsplit(".", 1)[0]
        hosts += [f"{base}.{n}" for n in range(1, 15 if base == "172.20.10" else 255) if f"{base}.{n}" not in own]
    with ThreadPoolExecutor(128) as pool:
        return [h for h, found in zip(hosts, pool.map(lambda h: port_open(h, 5555), hosts)) if found]


def ask(question, default=""):
    try:
        return input(question).strip() or default
    except EOFError:
        return default


def yes_no(question):
    while True:
        answer = ask(question + " (y/n): ").lower()
        if answer in ("y", "yes"):
            return "y"
        if answer in ("n", "no", ""):
            return "n"


def get_apk(path):
    if path:
        with open(path, "rb") as f:
            return f.read()
    print("Getting the newest app...")
    with urllib.request.urlopen(SITE + "version.json", timeout=30) as r:
        info = json.load(r)
    with urllib.request.urlopen(SITE + info["file"], timeout=300) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != info["sha256"].lower():
        sys.exit("The download was damaged. Run this again.")
    return data


def choose_others(connect):
    print("Looking for other V1 apps on the Pi...")
    out = subprocess.run(connect + [LIST.strip().replace("\r\n", "\n")], input=b"", stdout=subprocess.PIPE).stdout.decode(errors="replace")
    if "LISTED" not in out:
        sys.exit("Could not talk to the Pi.")
    found = [line.split(" ", 2)[1:] for line in out.replace("\r", "").splitlines() if re.match(r"CAND [A-Za-z0-9_.]+ ", line)]
    if not found:
        print("None found.")
        return "-"
    print("These could be holding the V1 or sending to the map:")
    for n, (name, why) in enumerate(found, 1):
        print(f"  {n}. {name}  ({why})")
    while True:
        answer = ask("Which should be turned off? Numbers like 1,2 or 'all', or Enter for none. You can turn them back on later: ").lower()
        if not answer:
            return "-"
        if answer == "all":
            return ",".join(name for name, _ in found)
        picks = answer.replace(",", " ").split()
        if all(x.isdigit() and 1 <= int(x) <= len(found) for x in picks):
            return ",".join(found[int(x) - 1][0] for x in picks)


def find_adb():
    sdk = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Android", "Sdk", "platform-tools", "adb.exe")
    return shutil.which("adb") or (sdk if os.path.exists(sdk) else None)


def main():
    p = argparse.ArgumentParser(description="One-time setup of V1 Radar on an Android Pi")
    p.add_argument("host", nargs="?")
    p.add_argument("--user", default="")
    p.add_argument("--port", default="")
    p.add_argument("--apk", help="use this file instead of downloading")
    p.add_argument("--ssh", action="store_true", help="use SSH even if ADB is available")
    p.add_argument("--adb", action="store_true", help="use ADB")
    p.add_argument("--check", action="store_true", help="only show how the Pi is doing")
    a = p.parse_args()

    host = a.host
    if not host:
        print("Looking for the Pi on this network...")
        found = find_pi()
        host = found[0] if len(found) == 1 else ""
        print(f"Found it at {host}" if host else "Could not tell which device is the Pi." + (" Candidates: " + ", ".join(found) if found else ""))
        host = host or ask("Pi's IP address: ")
    if not host or host.startswith("-"):
        sys.exit("An IP address is needed.")
    use_adb = a.adb or (not a.ssh and port_open(host.split(":")[0], 5555, 3))

    if use_adb:
        adb = find_adb()
        if not adb:
            sys.exit("adb was not found on this computer. Get it from https://developer.android.com/tools/releases/platform-tools")
        target = host if ":" in host or host.startswith("emulator-") else host + ":5555"
        if not host.startswith("emulator-"):
            subprocess.run([adb, "connect", target])
        connect = [adb, "-s", target, "shell", "-T"]
    else:
        ssh = shutil.which("ssh")
        if not ssh:
            sys.exit("The ssh command was not found on this computer.")
        user = a.user or ask("SSH username [root]: ", "root")
        port = a.port or ask("SSH port [22]: ", "22")
        connect = [ssh, "-T", "-p", port, "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=15", f"{user}@{host}"]

    if a.check:
        sys.exit(subprocess.run(connect + [CHECK.strip().replace("\r\n", "\n")], input=b"").returncode)

    apk = get_apk(a.apk)
    others = choose_others(connect)
    fresh = yes_no("If V1 Radar is already there but was built on another computer, remove it first? This erases its saved lockouts and settings")
    ssid = ask("Hotspot name the Pi should join by itself (Enter to skip): ")
    wifi = "-"
    if ssid:
        secret = getpass.getpass("Hotspot password (nothing shows while you type): ")
        wifi = base64.b64encode(f"{ssid}\n{secret}\n".encode()).decode()

    digest = hashlib.sha256(apk).hexdigest()
    script = base64.b64encode(REMOTE.strip().replace("\r\n", "\n").encode()).decode()
    remote = (
        'PATH="$PATH:/system/bin"; D=/data/local/tmp; [ -w $D ] || D="${TMPDIR:-$HOME}"; '
        f'tr -d "\\r" | base64 -d > "$D/v1radar.apk" && echo {script} | base64 -d > "$D/v1setup.sh" && '
        f'sh "$D/v1setup.sh" "$D" {fresh} {others} {digest} {wifi}; R=$?; rm -f "$D/v1radar.apk" "$D/v1setup.sh"; exit $R'
    )
    print("Copying takes a minute..." if use_adb else "Connecting. Type the Pi's SSH password if it asks. Copying takes a minute...")
    code = subprocess.run(connect + [remote], input=base64.encodebytes(apk)).returncode
    if code == 0:
        print("\nThe Pi is set up. Restart it once, then open the map in the Tesla.")
    elif code == 255 and not use_adb:
        print("\nSSH could not connect. Check the address, username and password.")
    elif code == 4:
        print(f"\nOpen this on the Pi instead and tap Install, then open the app once:\n{SITE}V1Radar.apk")
    else:
        print("\nNot finished. Send me the lines above that start with >>")
    sys.exit(code)


if __name__ == "__main__":
    main()
