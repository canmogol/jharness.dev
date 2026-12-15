#!/bin/sh
# Runs as root of user namespace B inside bubblewrap: podman in "root" mode, with its image store
# under the tool's cache folder and its run state in bubblewrap's private /tmp (fresh every run).
C=$HOME/.cache/jh-containers
R=/tmp/podman-run
export TMPDIR=$HOME/sess/tmp XDG_RUNTIME_DIR=$R/xdg XDG_CONFIG_HOME=$R/config XDG_DATA_HOME=$C/full/data XDG_CACHE_HOME=$C/full/cache
if [ ! -d $R ]; then
# netavark starts aardvark-dns through systemd-run when /run/systemd/system exists; there is no bus here.
# Keep the resolver files that /etc/resolv.conf may point into (systemd-resolved's stub).
cp -L /etc/resolv.conf /tmp/resolv.conf.keep 2>/dev/null
mount -t tmpfs none /run/systemd 2>/dev/null && mkdir -p /run/systemd/resolve && for f in stub-resolv.conf resolv.conf; do cp /tmp/resolv.conf.keep /run/systemd/resolve/$f; done
mkdir -p $R/xdg $C/full; chmod 700 $R/xdg
cat > $R/storage.conf <<X
[storage]
driver = "${DRIVER:-overlay}"
graphroot = "$C/full/storage"
runroot = "$R/storage"
X
cat > $R/containers.conf <<X
[engine]
cgroup_manager = "cgroupfs"
events_logger = "file"
events_logfile_path = "$R/events.log"
tmp_dir = "$R/libpod"
static_dir = "$C/full/libpod"
network_cmd_options = ["allow_host_loopback=true"]
[containers]
log_driver = "k8s-file"
http_proxy = false
[network]
network_config_dir = "$C/full/networks"
default_rootless_network_cmd = "slirp4netns"
X
fi
export CONTAINERS_STORAGE_CONF=$R/storage.conf CONTAINERS_CONF=$R/containers.conf
exec podman "$@"
