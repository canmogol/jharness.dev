#!/bin/zsh
# Does Apple container's image helper honour HTTP(S)_PROXY given to `container system start`?
T=~/tools/spike-containers; P=$T/x-container-1.7.1-installer-signed/Payload; C=$P/bin/container
PY=$(ls ~/tools/python/*/bin/python3 | head -1)
: > $T/pull-proxy.log
$PY -I $T/standin-proxy.py tcp:127.0.0.1:18081 $T/pull-proxy.log u:p docker.io cloudflare.docker.com & P1=$!
$C system stop >/dev/null 2>&1
HTTPS_PROXY=http://u:p@127.0.0.1:18081 HTTP_PROXY=http://u:p@127.0.0.1:18081 https_proxy=http://u:p@127.0.0.1:18081 \
  $C system start --install-root $P --app-root $T/app --log-root $T/logs --disable-kernel-install --timeout 60 2>&1 | tail -1
launchctl print user/$(id -u)/com.apple.container.container-core-images 2>/dev/null | grep -i -A6 "environment" | head -8
$C image pull --progress none docker.io/library/busybox:1.37 2>&1 | tail -1
echo "proxy log lines: $(wc -l < $T/pull-proxy.log)"; head -3 $T/pull-proxy.log
kill $P1
