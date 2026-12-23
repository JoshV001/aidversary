FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 65532 --user-group --create-home --home-dir /workspace sandbox
USER 65532:65532
WORKDIR /workspace
CMD ["sleep", "infinity"]
