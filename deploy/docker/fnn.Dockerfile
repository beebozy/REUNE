# Fiber node (fnn v0.11.0-rc1) built from the pinned upstream tag.
# Modeled on nervosnetwork/fiber docker/Dockerfile at that tag.
# Build context: deploy/docker (no local files are copied into the image).

FROM rust:1.93.0-bookworm AS builder

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        clang \
        git \
        libclang-dev \
        libssl-dev \
        pkg-config \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/fiber

RUN git clone --depth 1 --branch v0.11.0-rc1 \
        https://github.com/nervosnetwork/fiber.git .

RUN cargo build --release --locked -p fiber-bin

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        libssl3 \
        libstdc++6 \
        tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /usr/src/fiber/target/release/fnn /usr/local/bin/fnn

EXPOSE 8227 8228 8327 8328

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/fnn"]
