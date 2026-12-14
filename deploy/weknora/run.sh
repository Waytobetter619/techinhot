#!/bin/sh
set -eu
cd /srv/plan-data/weknora
dock=/srv/plan-data/ops/docker
case "$1" in
  up) exec "$dock" compose -p techin-wk up --no-build --pull never -d ;;
  down) exec "$dock" compose -p techin-wk stop ;;
esac
pid=$("$dock" inspect -f '{{.State.Pid}}' techin-wk-net-1)
test "$pid" -gt 1
case "$1" in
  in|out) exec /usr/bin/python3 -IS bridge.py "$pid" "$1" ;;
  embed) exec /usr/bin/nsenter -t "$pid" -n -- /usr/bin/setpriv --reuid=65534 --regid=65534 --clear-groups /usr/bin/python3 -Is /run/techin-wk-embed/embed.py ;;
  *) exit 2 ;;
esac
