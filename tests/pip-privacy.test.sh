#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export SCRATCH="$scratch" XDG_STATE_HOME="$scratch/state" PATH="$scratch:$PATH"
cat >"$scratch/hyprctl" <<'MOCK'
#!/usr/bin/env bash
case "$1" in
  clients)
    if [[ -f $SCRATCH/window ]]; then cat "$SCRATCH/window"; else echo '[]'; fi ;;
  monitors) echo '[{"id":0,"focused":true,"x":0,"y":0,"width":1920,"height":1080,"reserved":[0,0,0,0]}]' ;;
  dispatch)
    if [[ $2 == *window.close* ]]; then
      echo closed >>"$SCRATCH/events"
      rm "$SCRATCH/window"
    fi ;;
esac
MOCK
cat >"$scratch/mpv" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$SCRATCH/mpv-args"
echo launched >>"$SCRATCH/events"
echo '[{"address":"0x2","class":"omarchy-creators-pip","monitor":0,"pinned":true}]' >"$SCRATCH/window"
MOCK
chmod +x "$scratch/hyprctl" "$scratch/mpv"
echo '[{"address":"0x1","class":"omarchy-creators-pip","monitor":0}]' >"$scratch/window"
url='https://example.invalid/stream?fixture=private'
"$root/creators-pip" open "$url" --position top-left --size small
[[ $(cat "$scratch/events") == $'closed\nlaunched' ]]
grep -Fxq -- "$url" "$scratch/mpv-args"
grep -Fxq -- '--input-ipc-server=' "$scratch/mpv-args"
! grep -Fq -- '/tmp/omarchy-creators-pip.sock' "$root/creators-pip"
jq -e '.position == "top-left" and .size == "small" and (has("url") | not)' "$XDG_STATE_HOME/omarchy/creators/pip.json" >/dev/null
"$root/creators-pip" status | jq -e '.running and .position == "top-left" and .size == "small"' >/dev/null
echo "pip-privacy.test.sh: stream switching replaces the old window without IPC or saved URLs"
