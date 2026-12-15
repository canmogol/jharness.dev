#!/bin/sh
# Inside the chain: a user network with Postgres (port published on 127.0.0.1) and an alpine client.
P=$HOME/sess/inner-podman-full.sh
$P network create spikenet >/dev/null 2>&1
$P run -d --name db --net spikenet --network-alias db -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD=pw postgres:17-alpine >/dev/null 2>&1
for i in $(seq 30); do pg_isready -q -h 127.0.0.1 -p 5432 && break; sleep 1; done
echo "sandbox netns -> published 127.0.0.1:5432: $(pg_isready -h 127.0.0.1 -p 5432)"
$P run --rm --net spikenet alpine:3.20 sh -c '
  nc -z -w3 db 5432 && echo "container -> db:5432 by name: ok" || echo "container -> db by name: FAILED"
  getent hosts db
  ip route | head -2
  for h in 10.0.2.2 host.containers.internal; do
    https_proxy=http://u:p@$h:18080 wget -q -T5 -O /dev/null https://dl-cdn.alpinelinux.org/alpine/ && echo "proxy via $h: ok" || echo "proxy via $h: failed"
  done
  wget -q -T5 -O /dev/null https://example.com/ && echo "direct internet: OPEN" || echo "direct internet: blocked"
  nc -z -w3 1.1.1.1 443 && echo "direct tcp: OPEN" || echo "direct tcp: blocked"' 2>&1 | grep -v level=
echo "== build with --network=host (the sandbox netns) and the bridge's 127.0.0.1:18080:"
$P build -q --network=host --build-arg https_proxy=http://u:p@127.0.0.1:18080 --build-arg http_proxy=http://u:p@127.0.0.1:18080 -t localhost/spike-app $HOME/ws/compose-demo/app 2>&1 | grep -v level= | tail -3
$P run --rm --network=host alpine:3.20 sh -c 'nc -z -w3 1.1.1.1 443 && echo "host-network container direct tcp: OPEN" || echo "host-network container direct tcp: blocked"'
sleep ${HOLD:-0}
$P rm -f db >/dev/null 2>&1; $P network rm spikenet >/dev/null 2>&1
