#!/bin/zsh
# Follow-up: the proxy on the gateway with a client that tunnels (apk), and port publishing.
T=~/tools/spike-containers; C=$T/x-container-1.7.1-installer-signed/Payload/bin/container
PY=$(ls ~/tools/python/*/bin/python3 | head -1)
: > $T/proxy.log
$C rm -f t1 t2 >/dev/null 2>&1
$C run -d --progress none --name t1 --network jhint docker.io/library/alpine:3.20 sleep 600 >/dev/null
$PY -I $T/standin-proxy.py tcp:192.168.128.1:18082 $T/proxy.log u:p alpinelinux.org & P1=$!
sleep 1
$C exec t1 sh -c '
  export https_proxy=http://u:p@192.168.128.1:18082
  apk update 2>&1 | tail -1
  nc -z -w3 1.1.1.1 443 && echo "direct tcp: OPEN" || echo "direct tcp: blocked"'
$C run -d --progress none --name t2 --network jhint -p 127.0.0.1:18085:8080 docker.io/library/alpine:3.20 sh -c 'while true; do printf "HTTP/1.0 200 OK\r\n\r\nhi-published\n" | nc -l -p 8080; done' >/dev/null
for i in 1 2 3 4 5 6; do R=$(curl -s -m3 http://127.0.0.1:18085/) && break; sleep 2; done
echo "publish 127.0.0.1:18085 (internal network): ${R:-failed}"
lsof -nP -iTCP:18085 -sTCP:LISTEN | tail -1 | awk '{print $1, $9}'
$C ls 2>&1 | head -4

$C rm -f t1 t2 >/dev/null 2>&1
kill $P1; cat $T/proxy.log
