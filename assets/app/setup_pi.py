import argparse
import base64
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request

SITE = "https://marksteinburg1776-cloud.github.io/sentinel-map/assets/app/"
HERE = os.path.dirname(os.path.abspath(__file__))

REMOTE = r'''
D="$1"; FRESH="$2"; OTHERS="$3"; SUM="$4"
P=com.pip.v1radar
PATH="$PATH:/system/bin:/system/xbin:/vendor/bin"; export PATH
say() { echo ">> $*"; }
V=$(getprop ro.build.version.release 2>/dev/null)
if [ -z "$V" ]; then say "STOP: this device is not running Android."; exit 3; fi
U=$(id -u)
if [ "$U" != 0 ] && [ "$U" != 2000 ] && [ -z "$V1_RETRY" ]; then
  export V1_RETRY=1
  if su 0 id >/dev/null 2>&1; then exec su 0 env V1_RETRY=1 sh "$0" "$@"; fi
  if su -c id >/dev/null 2>&1; then exec su -c "V1_RETRY=1 sh '$0' '$1' '$2' '$3' '$4'"; fi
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
say "Permissions, background running and self-updates allowed"

FOUND=""
for Q in $(pm list packages -e -3 2>/dev/null | cut -d: -f2); do
  [ "$Q" = $P ] && continue
  F=$(pm path "$Q" 2>/dev/null | head -n 1 | cut -d: -f2)
  if [ -n "$F" ] && unzip -p "$F" 2>/dev/null | grep -qaE 'broker\.emqx\.io|sentinelmap/v1'; then FOUND="$FOUND $Q"; fi
done
for Q in $FOUND; do
  if [ "$OTHERS" = y ]; then
    am force-stop "$Q" >/dev/null 2>&1
    pm disable-user --user 0 "$Q" >/dev/null 2>&1 && say "Turned off the old sender $Q (undo: pm enable $Q)"
  else
    say "WARNING: $Q also sends to the Tesla map. Turn it off or the two will clash."
  fi
done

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
if dumpsys activity services $P 2>/dev/null | grep -q 'isForeground=true'; then say "Running in the background"; else say "PROBLEM: the app did not stay running"; OK=n; fi
if [ "$(settings get global bluetooth_on)" = 1 ]; then say "Bluetooth is on"; else say "PROBLEM: Bluetooth is off. Turn it on in the Pi's settings"; OK=n; fi
if ping -c 1 -W 3 broker.emqx.io >/dev/null 2>&1 || ping -c 1 -W 3 8.8.8.8 >/dev/null 2>&1; then say "Internet works"; else say "NOTE: could not confirm internet from the Pi"; fi
[ $OK = y ] && say "ALL DONE" && exit 0
exit 7
'''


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


def find_adb():
    sdk = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Android", "Sdk", "platform-tools", "adb.exe")
    return shutil.which("adb") or (sdk if os.path.exists(sdk) else None)


def main():
    p = argparse.ArgumentParser(description="One-time setup of V1 Radar on an Android Pi")
    p.add_argument("host", nargs="?")
    p.add_argument("--user", default="")
    p.add_argument("--port", default="")
    p.add_argument("--apk", help="use this file instead of downloading")
    p.add_argument("--adb", action="store_true", help="use adb instead of SSH")
    a = p.parse_args()

    apk = get_apk(a.apk)
    host = a.host or ask("Pi's IP address: ")
    if not host or host.startswith("-"):
        sys.exit("An IP address is needed.")
    if not a.adb:
        a.user = a.user or ask("SSH username [root]: ", "root")
        a.port = a.port or ask("SSH port [22]: ", "22")
    others = yes_no("If another app on the Pi already sends V1 alerts to the map, turn it off? You can turn it back on later")
    fresh = yes_no("If V1 Radar is already there but was built on another computer, remove it first? This erases its saved lockouts and settings")

    digest = hashlib.sha256(apk).hexdigest()
    script = base64.b64encode(REMOTE.strip().replace("\r\n", "\n").encode()).decode()
    remote = (
        'PATH="$PATH:/system/bin"; D=/data/local/tmp; [ -w $D ] || D="${TMPDIR:-$HOME}"; '
        f'tr -d "\\r" | base64 -d > "$D/v1radar.apk" && echo {script} | base64 -d > "$D/v1setup.sh" && '
        f'sh "$D/v1setup.sh" "$D" {fresh} {others} {digest}; R=$?; rm -f "$D/v1radar.apk" "$D/v1setup.sh"; exit $R'
    )
    if a.adb:
        adb = find_adb()
        if not adb:
            sys.exit("adb was not found on this computer.")
        target = host if ":" in host or host.startswith("emulator-") else host + ":5555"
        if not host.startswith("emulator-"):
            subprocess.run([adb, "connect", target])
        command = [adb, "-s", target, "shell", "-T", remote]
    else:
        ssh = shutil.which("ssh")
        if not ssh:
            sys.exit("The ssh command was not found on this computer.")
        command = [ssh, "-T", "-p", a.port, "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=15", f"{a.user}@{host}", remote]
        print("Connecting. Type the Pi's SSH password if it asks. Copying takes a minute...")
    code = subprocess.run(command, input=base64.encodebytes(apk)).returncode
    if code == 0:
        print("\nThe Pi is set up. Restart it once, then open the map in the Tesla.")
    elif code == 255 and not a.adb:
        print("\nSSH could not connect. Check the address, username and password.")
    elif code == 4:
        print(f"\nOpen this on the Pi instead and tap Install, then open the app once:\n{SITE}V1Radar.apk")
    else:
        print("\nNot finished. Send me the lines above that start with >>")
    sys.exit(code)


if __name__ == "__main__":
    main()
