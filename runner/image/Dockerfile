# syntax=docker/dockerfile:1
# Latte runner image: everything `just test` needs for a cardano-init project,
# downloaded and warmed at build time so test runs work with NO network.
#
#   docker build -t latte-runner runner/image
#
# Pinned tools: Node 22, Aiken v1.1.24, just 1.59.0, Yaci DevKit 0.12.0
# (cardano-node, Ogmios and Yaci Store are fetched into ~/.yaci-cli by warm.sh).
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git procps \
 && rm -rf /var/lib/apt/lists/*

# Aiken and just: release tarballs, checked against their published SHA-256.
ARG AIKEN_VERSION=v1.1.24
ARG JUST_VERSION=1.59.0
RUN set -eux; cd /tmp; \
    curl -fsSL -O "https://github.com/aiken-lang/aiken/releases/download/${AIKEN_VERSION}/aiken-x86_64-unknown-linux-musl.tar.gz"; \
    curl -fsSL -O "https://github.com/aiken-lang/aiken/releases/download/${AIKEN_VERSION}/aiken-x86_64-unknown-linux-musl.tar.gz.sha256"; \
    sha256sum -c aiken-x86_64-unknown-linux-musl.tar.gz.sha256; \
    tar -xzf aiken-x86_64-unknown-linux-musl.tar.gz; \
    install -m 0755 "$(find . -type f -name aiken | head -1)" /usr/local/bin/aiken; \
    curl -fsSL -O "https://github.com/casey/just/releases/download/${JUST_VERSION}/just-${JUST_VERSION}-x86_64-unknown-linux-musl.tar.gz"; \
    curl -fsSL -O "https://github.com/casey/just/releases/download/${JUST_VERSION}/SHA256SUMS"; \
    grep "just-${JUST_VERSION}-x86_64-unknown-linux-musl.tar.gz" SHA256SUMS | sha256sum -c -; \
    tar -xzf "just-${JUST_VERSION}-x86_64-unknown-linux-musl.tar.gz" just; \
    install -m 0755 just /usr/local/bin/just; \
    rm -rf /tmp/*; \
    aiken --version; just --version

RUN npm install -g @bloxbean/yaci-devkit@0.12.0 && npm cache clean --force

# Everything below runs as the unprivileged `node` user (uid 1000).
USER node
ENV HOME=/home/node
WORKDIR /home/node

COPY --chown=node:node warm.sh run-tests.sh /opt/latte/
COPY --chown=node:node locks/ /opt/latte/locks/
# Build a fresh cardano-init project (fills the Aiken and npm caches) and start
# Yaci once (downloads cardano-node, Ogmios, Yaci Store into ~/.yaci-cli).
# Optional: seed/yaci-cli.tar, a tar of a previously downloaded ~/.yaci-cli,
# saves re-downloading ~1.5 GB. It is bind-mounted, so it adds nothing to the
# image. Without it, warm.sh downloads everything.
RUN --mount=type=bind,source=seed,target=/opt/latte/seed sh /opt/latte/warm.sh

# Test runs never touch the network: npm must use its cache only.
ENV npm_config_offline=true \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false

ENTRYPOINT ["sh", "/opt/latte/run-tests.sh"]
