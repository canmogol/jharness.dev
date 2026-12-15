#!/bin/sh
# Runs inside the bubblewrap sandbox: podman with its own store under the tool's cache folder.
C=$HOME/.cache/jh-containers
export TMPDIR=$HOME/sess/tmp
export XDG_RUNTIME_DIR=$HOME/sess/tmp/xdg XDG_CONFIG_HOME=$C/config XDG_DATA_HOME=$C/data XDG_CACHE_HOME=$C/cache
rm -f $XDG_RUNTIME_DIR/libpod/tmp/pause.pid
mkdir -p $XDG_RUNTIME_DIR $C/config/containers
chmod 700 $XDG_RUNTIME_DIR
DRIVER=${DRIVER:-vfs}
cat > $C/config/containers/storage.conf <<X
[storage]
driver = "$DRIVER"
graphroot = "$C/storage"
runroot = "$XDG_RUNTIME_DIR/containers"
[storage.options]
ignore_chown_errors = "true"
X
cat > $C/config/containers/containers.conf <<X
[engine]
cgroup_manager = "cgroupfs"
events_logger = "file"
[containers]
log_driver = "k8s-file"
http_proxy = false
X
exec podman "$@"
