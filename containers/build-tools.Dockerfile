# An example: JHarness's image with build tools added (docs/containers.md), Node.js with npm from its own image and Python from Debian. The tests in pods run it.
#   docker build -t YOUR-IMAGE --build-arg JHARNESS=ghcr.io/canmogol/jharness:X.Y.Z -f build-tools.Dockerfile .
ARG JHARNESS=ghcr.io/canmogol/jharness:X.Y.Z
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS node
FROM $JHARNESS
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
# By number: a pod with runAsNonRoot can't judge a name.
USER 1000:1000
