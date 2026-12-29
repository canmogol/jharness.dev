#!/bin/bash
# A Kubernetes of one node on this machine, for scripts/pod-check.py (spec 247): k3s and its own images by their checksums. For CI's runners and other machines
# nobody else uses: it needs sudo, and it ends with everything that runs in it.
# Usage: scripts/k3s.sh start | stop
set -euo pipefail
VERSION=v1.37.4+k3s1
case $(uname -m) in
  x86_64) arch=amd64 program=k3s
    sha=ad6b0a993104a25431e33689048daa021c446e0dbe084da22ab3efe4cea65107 images=9bd1081c012605c23abab108706f6b6e6a21901018c7525ae189893dbfe7dc08 ;;
  aarch64) arch=arm64 program=k3s-arm64
    sha=01b36617b995c4f796072a711c52eb82631cb7340e0de07884b80ff6125118f0 images=4aa44e292d7f1cc3b55d9f1973dee4112302915a43f65c336ed9ae3ca021120a ;;
  *) echo "k3s.sh: no k3s for $(uname -m)" >&2; exit 2 ;;
esac
case ${1:-} in
  start)
    [ ! -e /usr/local/bin/k3s ] || { echo "k3s.sh: this machine has a k3s already" >&2; exit 2; }
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    from=https://github.com/k3s-io/k3s/releases/download/${VERSION/+/%2B}
    curl -fsSL --retry 3 -o "$work/k3s" "$from/$program"
    curl -fsSL --retry 3 -o "$work/images.tar.zst" "$from/k3s-airgap-images-$arch.tar.zst"
    printf '%s  %s\n' "$sha" "$work/k3s" "$images" "$work/images.tar.zst" | sha256sum -c - >&2
    sudo install -D -m 644 "$work/images.tar.zst" "/var/lib/rancher/k3s/agent/images/k3s-airgap-images-$arch.tar.zst"
    sudo install -m 755 "$work/k3s" /usr/local/bin/k3s
    sudo systemd-run --quiet --unit k3s -p Type=notify -p Delegate=yes -p KillMode=process -p TasksMax=infinity -p LimitNOFILE=1048576 -p TimeoutStartSec=300 \
      /usr/local/bin/k3s server --disable traefik --disable servicelb --disable metrics-server --write-kubeconfig-mode 644
    for _ in $(seq 120); do
      if k3s kubectl wait --for=condition=Ready node --all --timeout=5s 2> /dev/null; then exit 0; fi
      sleep 1
    done
    sudo journalctl -u k3s --no-pager | tail -50 >&2
    echo "k3s.sh: the node isn't ready" >&2
    exit 1 ;;
  stop)
    sudo systemctl stop k3s || true
    # The containers outlive the unit.
    pids=$(pgrep -f '^/var/lib/rancher/k3s/data/[^ ]*/bin/containerd-shim' || true)
    for p in $pids; do sudo pkill -KILL -P "$p" || true; sudo kill -KILL "$p" || true; done
    sudo rm -f /usr/local/bin/k3s ;;
  *) echo "usage: scripts/k3s.sh start | stop" >&2; exit 2 ;;
esac
