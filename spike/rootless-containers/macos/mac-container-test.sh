#!/bin/zsh
# macOS, Apple container from the extracted pkg: a host-only ("--internal") network, the workspace
# mounted, the stand-in proxy on the network's gateway, and what else the container reaches.
T=~/tools/spike-containers; C=$T/x-container-1.7.1-installer-signed/Payload/bin/container
PY=$(ls ~/tools/python/*/bin/python3 | head -1)
$C rm -f t1 >/dev/null 2>&1
$C run -d --progress none --name t1 --network jhint -v $T/ws:/ws docker.io/library/alpine:3.20 sleep 600 >/dev/null
GW=$($C exec t1 sh -c "ip route | awk '/default/{print \$3}'")
echo "container gateway: $GW"; ifconfig | grep -B4 "inet $GW " | grep -E "^[a-z]|inet "
$PY -I $T/standin-proxy.py tcp:$GW:18082 $T/proxy.log u:p alpinelinux.org & P1=$!
$PY -I -m http.server 18083 --bind 0.0.0.0 >/dev/null 2>&1 & P2=$!
$PY -I -m http.server 18084 --bind 127.0.0.1 >/dev/null 2>&1 & P3=$!
sleep 2
$C exec t1 sh -c "
  nc -z -w3 1.1.1.1 443 && echo 'direct tcp: OPEN' || echo 'direct tcp: blocked'
  https_proxy=http://u:p@$GW:18082 wget -q -T8 -O /dev/null https://dl-cdn.alpinelinux.org/alpine/ && echo 'proxy on gateway, allowed host: ok' || echo 'proxy on gateway: failed'
  https_proxy=http://u:p@$GW:18082 wget -q -T8 -O /dev/null https://example.com/ 2>&1 | head -1
  nc -z -w3 $GW 18083 && echo 'Mac service on 0.0.0.0:18083: reachable' || echo 'Mac service on 0.0.0.0: not reachable'
  nc -z -w3 $GW 18084 && echo 'Mac service on 127.0.0.1:18084: reachable' || echo 'Mac service on 127.0.0.1: not reachable'
  nc -z -w3 $GW 22 && echo 'Mac ssh (port 22) on gateway: reachable' || echo 'Mac ssh on gateway: not reachable'
  cat /ws/file; touch /ws/from-container && echo 'workspace writable'
  ls /Users 2>&1 | head -1; mount | grep -E ' /ws ' ; id"
echo "== a second container on the same network reaches the first by IP:"
IP1=$($C exec t1 sh -c "ip -4 -o addr show eth0 | awk '{print \$4}' | cut -d/ -f1")
$C exec t1 sh -c "nc -l -p 5000 -e echo hi-from-t1 &" ; sleep 1
$C run --rm --progress none --network jhint docker.io/library/alpine:3.20 sh -c "nc -w3 $IP1 5000" 2>&1
echo "== published port on 127.0.0.1:"
$C rm -f t2 >/dev/null 2>&1
$C run -d --progress none --name t2 --network jhint -p 127.0.0.1:18085:80 docker.io/library/alpine:3.20 sh -c "mkdir -p /w && echo hi-published > /w/index.html && httpd -f -p 80 -h /w" >/dev/null
sleep 3; curl -s -m5 http://127.0.0.1:18085/ || echo "publish on internal network: failed"
lsof -nP -iTCP:18085 -sTCP:LISTEN | tail -1
$C rm -f t1 t2 >/dev/null 2>&1
kill $P1 $P2 $P3; tail -3 $T/proxy.log
