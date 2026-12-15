#!/bin/zsh
# macOS, Podman machine with gvproxy under Seatbelt (started by mac-podman-net.sh): Mac loopback
# services, a pull with the CDN allowed, a published port, and the machine's view of the Mac.
HELPERS=~/tools/spike-containers/pm/wrap source ~/tools/spike-containers/mac-podman-env.sh
PY=$(ls ~/tools/python/*/bin/python3 | head -1)
: > $T/pm-proxy.log
$PY -I $T/standin-proxy.py tcp:127.0.0.1:18081 $T/pm-proxy.log u:p docker.io cloudflare.docker.com cloudfront.docker.com & P1=$!
$PY -I -m http.server 18084 --bind 127.0.0.1 >/dev/null 2>&1 & P2=$!
sleep 1
$B/podman machine ssh jhspike '
  for p in 18084 22 18081; do (exec 3<>/dev/tcp/host.containers.internal/$p) 2>/dev/null && echo "Mac 127.0.0.1:$p from VM: reachable" || echo "Mac 127.0.0.1:$p from VM: blocked"; done
  HTTPS_PROXY=http://u:p@host.containers.internal:18081 podman pull -q docker.io/library/postgres:17-alpine >/dev/null && echo "pull postgres through proxy: ok"
  ls / ; ls /Users/* 2>&1' 2>&1
$B/podman run -d --name pg -p 127.0.0.1:15432:5432 -e POSTGRES_PASSWORD=pw docker.io/library/postgres:17-alpine >/dev/null
sleep 6; lsof -nP -iTCP:15432 -sTCP:LISTEN | tail -1 | awk '{print "published by", $1, $9}'
$PY -I -c "import socket; s=socket.create_connection(('127.0.0.1',15432),3); s.send(b'\x00\x00\x00\x08\x04\xd2\x16\x2f'); print('Mac -> published postgres, SSL probe answer:', s.recv(1))"
$B/podman rm -f pg >/dev/null
kill $P1 $P2; tail -4 $T/pm-proxy.log
