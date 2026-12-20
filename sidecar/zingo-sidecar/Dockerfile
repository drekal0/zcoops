# zingo-sidecar — the zcoops hot wallet (zingolib, one ZIP-32 account per pool).
# Runs on the always-on worker host, NEVER on serverless, never on the public
# internet. Mount a persistent volume at /data: it holds the wallet file and the
# send journal (exactly-once payouts depend on it surviving redeploys).

# Built and linked with Rust 1.97 against zingolib v9.0.0-rc.0 (1b088d2; NU8 support).
FROM rust:1.97-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Sapling proving parameters (only used when a payment touches the Sapling
# pool; Orchard/Ironwood need none). zingolib verifies their published length
# and BLAKE2b digest before every use, so a bad download is rejected, not used.
RUN mkdir -p /opt/zcash-params \
 && curl -fsSL https://download.z.cash/downloads/sapling-spend.params  -o /opt/zcash-params/sapling-spend.params \
 && curl -fsSL https://download.z.cash/downloads/sapling-output.params -o /opt/zcash-params/sapling-output.params \
 && test "$(stat -c%s /opt/zcash-params/sapling-spend.params)"  = 47958396 \
 && test "$(stat -c%s /opt/zcash-params/sapling-output.params)" = 3592860

COPY --from=build /src/target/release/zingo-sidecar /usr/local/bin/zingo-sidecar

ENV ZINGO_PARAMS_DIR=/opt/zcash-params \
    ZINGO_DATA_DIR=/data \
    ZINGO_TRANSMIT=nakednet \
    RUST_LOG=info
VOLUME ["/data"]
EXPOSE 8787
CMD ["zingo-sidecar"]
