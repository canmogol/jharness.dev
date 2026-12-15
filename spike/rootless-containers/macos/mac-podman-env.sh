# Sourced on macOS: Podman from the extracted pkg, with every Podman path under the spike folder.
T=~/tools/spike-containers
B=$T/x-podman-installer-macos-arm64/podman.pkg/Payload/podman/bin
export PM=$T/pm
mkdir -p $PM/config/containers $PM/data $PM/wrap
export XDG_CONFIG_HOME=$PM/config XDG_DATA_HOME=$PM/data CONTAINERS_CONF=$PM/config/containers/containers.conf
cat > $CONTAINERS_CONF <<X
[engine]
helper_binaries_dir = ["${HELPERS:-$B}"]
[machine]
provider = "applehv"
X
alias podman=$B/podman
