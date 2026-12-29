# An example: JHarness's image with build tools added (docs/containers.md): Node.js with npm from its own image, and from Debian Python and libatomic1, which
# Node.js 26 needs. The tests in pods run it.
#   docker build -t YOUR-IMAGE --build-arg JHARNESS=ghcr.io/canmogol/jharness:X.Y.Z -f build-tools.Dockerfile .
ARG JHARNESS=ghcr.io/canmogol/jharness:X.Y.Z
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS node
FROM $JHARNESS
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 libatomic1 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
# By number: a pod with runAsNonRoot can't judge a name.
USER 1000:1000
