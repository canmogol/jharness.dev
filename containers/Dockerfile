# JHarness's image (spec 247). scripts/image.sh builds it from a release archive, unpacked: that folder is the build context.
# In it are the two programs and what they start: bubblewrap, git and ripgrep, with CA certificates and an init. Compilers and build tools are yours to add
# (docs/containers.md).
#
# Two pins decide all of Debian's part: the base by its digest, which Dependabot moves, and SNAPSHOT, the moment of Debian's archive that the packages come from,
# with the base's own brought up to it. Move SNAPSHOT for a security fix in a package; both processors then get the same versions.
FROM debian:13-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ARG SNAPSHOT=20261228T000000Z

# The archive is signed, so plain HTTP is enough, and the base has no CA certificates yet. An old moment's signature has run out, which is not checked therefore.
# The base's own package sources stay as they are, for whoever builds an image on this one. No program keeps its set-user-ID bit: none works in a container without
# capabilities, and nothing needs one.
RUN set -eu; \
  key=/usr/share/keyrings/debian-archive-keyring.pgp; \
  at=http://snapshot.debian.org/archive; \
  { echo "deb [signed-by=$key] $at/debian/$SNAPSHOT trixie main"; \
    echo "deb [signed-by=$key] $at/debian/$SNAPSHOT trixie-updates main"; \
    echo "deb [signed-by=$key] $at/debian-security/$SNAPSHOT trixie-security main"; } > /tmp/pinned.list; \
  apt="apt-get -q -y -o Dir::Etc::SourceList=/tmp/pinned.list -o Dir::Etc::SourceParts=/dev/null -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5"; \
  export DEBIAN_FRONTEND=noninteractive; \
  $apt -o APT::Update::Error-Mode=any update; \
  $apt upgrade; \
  $apt install --no-install-recommends bubblewrap ca-certificates git ripgrep tini; \
  rm -rf /tmp/pinned.list /var/lib/apt/lists/* /var/cache/apt/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log; \
  groupadd -g 1000 jharness; \
  useradd -u 1000 -g 1000 -m -s /bin/bash jharness; \
  install -d -o 1000 -g 1000 /work; \
  find / -xdev -type f -perm /6000 -exec chmod a-s {} +

COPY jharness jharness-engine /usr/local/bin/
COPY LICENSE THIRD-PARTY-NOTICES.md sbom.cdx.json /usr/share/doc/jharness/
COPY third-party-licenses /usr/share/doc/jharness/third-party-licenses
# The two profiles that a node needs, with their script, of the same version: for kubernetes/node-profiles.yaml, and to be copied out.
COPY node /usr/local/share/jharness

ARG VERSION
ARG REVISION
LABEL org.opencontainers.image.title="JHarness" \
  org.opencontainers.image.description="A terminal coding agent whose model acts by writing JavaScript in a sandbox. It needs two security profiles: see the documentation" \
  org.opencontainers.image.source="https://github.com/canmogol/jharness.dev" \
  org.opencontainers.image.documentation="https://github.com/canmogol/jharness.dev/blob/master/docs/containers.md" \
  org.opencontainers.image.licenses="MIT" \
  org.opencontainers.image.version="$VERSION" \
  org.opencontainers.image.revision="$REVISION" \
  dev.jharness.debian-snapshot="$SNAPSHOT"

# By number, as runAsNonRoot can't judge a name.
USER 1000:1000
ENV HOME=/home/jharness
WORKDIR /work
# An init of one thread: it collects ended processes, and passes a signal on to JHarness alone, which then ends git and builds in an order that leaves no locks.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/jharness"]
