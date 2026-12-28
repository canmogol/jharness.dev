#!/bin/bash
# Checks the two profiles on a system that the guide names, with its own kernel and its own AppArmor (spec 247): in a virtual machine from the system's own cloud
# image, by its checksum. scripts/node-check.sh runs in it, then scripts/container-check.py in Docker containers. On a machine with KVM and QEMU, or a runner of CI's,
# where QEMU is installed first. Usage: scripts/node-vm.sh debian-12 | debian-13 | ubuntu-22.04      It needs ./build.sh, 2 GB of memory and 3 GB on the disk.
set -euo pipefail
cd "$(dirname "$0")/.."
debian=https://cloud.debian.org/images/cloud
case ${1:-} in
  debian-12) url=$debian/bookworm/20261217-2695/debian-12-genericcloud-amd64-20261217-2695.qcow2 tool=sha512sum
    sum=13fdbdd402156a8ba32e985c5fdf25288d6be4e0adb24a99ae3201335d0ccc960cdb484dcb9378ed7706cf56f3294bba74a4e81e2def278f3e7881abbd16d368 ;;
  debian-13) url=$debian/trixie/20261217-2695/debian-13-genericcloud-amd64-20261217-2695.qcow2 tool=sha512sum
    sum=95353a3ba8480eb3560ccbb6cff82738d9d0fb066cc30fff9ce8d6978468f8cb82d5b935b8f150d3f481f33dba62be6b2236e7a79111e33569762269867a2e42 ;;
  ubuntu-22.04) url=https://cloud-images.ubuntu.com/minimal/releases/jammy/release-20261216/ubuntu-22.04-minimal-cloudimg-amd64.img tool=sha256sum
    sum=c6a20ae560937359db570f9cd8e2be69671c3344eba122796ef769e78fbadd58 ;;
  *) echo "usage: scripts/node-vm.sh debian-12 | debian-13 | ubuntu-22.04" >&2; exit 2 ;;
esac
if ! command -v qemu-system-x86_64 > /dev/null || ! command -v cloud-localds > /dev/null; then
  [ -n "${CI:-}" ] || { echo "node-vm.sh: it needs the packages qemu-system-x86, qemu-utils and cloud-image-utils" >&2; exit 2; }
  sudo apt-get update -q
  sudo apt-get install -y -q --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils
fi
# A runner's user isn't in the group that may use KVM.
[ -w /dev/kvm ] || [ -z "${CI:-}" ] || sudo chmod o+rw /dev/kvm

at=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/node.XXXXXX")
clean() {
  [ ! -s "$at/pid" ] || kill "$(cat "$at/pid")" 2> /dev/null || true
  rm -rf "$at"
}
trap clean EXIT
curl -fsSL --retry 3 -o "$at/image" "$url"
echo "$sum  $at/image" | $tool -c -
ssh-keygen -q -t ed25519 -N '' -f "$at/key"
printf '#cloud-config\nusers:\n- name: check\n  shell: /bin/bash\n  sudo: ALL=(ALL) NOPASSWD:ALL\n  ssh_authorized_keys: ["%s"]\n' "$(cat "$at/key.pub")" > "$at/user"
printf 'instance-id: check\nlocal-hostname: node\n' > "$at/meta"
cloud-localds "$at/seed" "$at/user" "$at/meta"
qemu-img resize -q "$at/image" 10G
port=$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
qemu-system-x86_64 -enable-kvm -cpu host -smp 2 -m 2048 -display none -serial "file:$at/console" -pidfile "$at/pid" -daemonize \
  -drive "file=$at/image,if=virtio" -drive "file=$at/seed,if=virtio,format=raw" -nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$port-:22"
node() { ssh -q -i "$at/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 -p "$port" check@127.0.0.1 "$@"; }
for n in $(seq 60); do
  if node true < /dev/null; then break; fi
  [ "$n" -lt 60 ] || { tail -50 "$at/console" >&2; echo "node-vm.sh: the machine doesn't answer" >&2; exit 1; }
  sleep 3
done

# Debian 13 has Docker's command in a package of its own, which Debian 12 only knows by name.
node 'set -e; export DEBIAN_FRONTEND=noninteractive; mkdir jh
  sudo cloud-init status --wait > /dev/null || true
  sudo apt-get update -qq
  more=$(apt-cache madison docker-cli | grep -o docker-cli | head -n 1)
  sudo -E apt-get install -y -qq --no-install-recommends docker.io $more apparmor bubblewrap git ripgrep python3 > /dev/null
  sudo usermod -aG docker check; sudo systemctl start docker' < /dev/null
tar -cf - containers scripts package.json bin/here bin/linux-x64 | node 'tar -xf - -C jh'
# container-check.py uses the machine'"'"'s own bubblewrap, which is an old one on Ubuntu 22.04. The part "machine", on foreign /proc folders, says nothing about a node.
node 'set -e; cd jh; . /etc/os-release; PATH=$PATH:/usr/sbin:/sbin; echo "$PRETTY_NAME, kernel $(uname -r), $(apparmor_parser --version | head -n 1), $(bwrap --version), $(docker --version)"
  sudo scripts/node-check.sh
  sudo containers/install-node.sh
  for p in works needed refused messages peers; do python3 -I scripts/container-check.py --machine --only "$p"; done' < /dev/null
echo "node-vm: pass ($1)"
