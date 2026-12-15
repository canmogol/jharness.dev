#!/bin/zsh
# macOS, Podman machine: egress before and after confining gvproxy with Seatbelt.
source ~/tools/spike-containers/mac-podman-env.sh
PY=$(ls ~/tools/python/*/bin/python3 | head -1)
probe() {
  $B/podman machine ssh jhspike '
    curl -s -m6 -o /dev/null -w "VM direct https: %{http_code}\n" https://example.com/ || echo "VM direct https: blocked"
    curl -s -m6 -o /dev/null -w "VM via proxy (allowed host): %{http_code}\n" -x http://u:p@host.containers.internal:18081 https://registry-1.docker.io/v2/ || echo "VM via proxy: failed"
    curl -s -m6 -o /dev/null -w "VM via proxy (denied host): %{http_code}\n" -x http://u:p@host.containers.internal:18081 https://example.com/ || echo "VM via proxy (denied host): refused"
    nc -z -w3 1.1.1.1 443 && echo "VM direct tcp: OPEN" || echo "VM direct tcp: blocked"
    nc -z -w3 host.containers.internal 22 && echo "Mac ssh via gateway: reachable" || echo "Mac ssh via gateway: not reachable"
    HTTPS_PROXY=http://u:p@host.containers.internal:18081 podman pull -q docker.io/library/alpine:3.20 >/dev/null && echo "pull through proxy: ok" || echo "pull through proxy: failed"
    podman run --rm docker.io/library/alpine:3.20 sh -c "nc -z -w3 1.1.1.1 443 && echo container direct tcp: OPEN || echo container direct tcp: blocked"
  ' 2>&1
}
: > $T/pm-proxy.log
$PY -I $T/standin-proxy.py tcp:127.0.0.1:18081 $T/pm-proxy.log u:p docker.io cloudflare.docker.com & P1=$!
sleep 1
echo "=== gvproxy as shipped:"; probe
$B/podman machine stop jhspike >/dev/null 2>&1
mkdir -p $PM/wrap
cat > $PM/wrap/gvproxy <<X
#!/bin/sh
exec /usr/bin/sandbox-exec -f $T/gvproxy.sb $B/gvproxy "\$@"
X
chmod +x $PM/wrap/gvproxy; for f in vfkit krunkit podman-mac-helper; do ln -sf $B/$f $PM/wrap/$f; done
HELPERS=$PM/wrap source ~/tools/spike-containers/mac-podman-env.sh
$B/podman machine start jhspike 2>&1 | tail -1
pgrep -fl "sandbox-exec|gvproxy" | cut -c1-120
echo "=== gvproxy under Seatbelt:"; probe
kill $P1; echo "proxy log:"; cat $T/pm-proxy.log
