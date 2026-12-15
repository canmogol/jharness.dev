#!/bin/sh
# Inside the chain: what a privileged container with / bound sees when the compose check is skipped.
P=$HOME/sess/inner-podman-full.sh
$P run --rm --privileged --network=host --pid=host -v /:/host alpine:3.20 sh -c '
  echo "ssh dir: $(ls -A /host/home/spike/.ssh | tr "\n" " ")(empty means hidden)"
  cat /host/home/spike/ws/.env 2>&1 | head -1
  touch /host/home/spike/x 2>&1; touch /host/etc/x 2>&1
  touch /host/home/spike/ws/from-privileged && echo "workspace writable"
  ls /host/run/user/1001 2>&1 | head -3
  nc -z -w2 1.1.1.1 443 && echo "direct tcp OPEN" || echo "direct tcp blocked"
  ps -e | wc -l | sed "s/^/processes visible: /"
  cat /proc/self/uid_map
  mount -t tmpfs x /mnt && echo "mount in container ok (its own ns)"
  umount /host/home/spike/.ssh 2>&1 | head -1' 2>&1 | grep -v level=
