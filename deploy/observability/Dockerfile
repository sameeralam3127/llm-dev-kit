# syntax=docker/dockerfile:1
# The upstream service images lack an HTTP client. Copy the
# static BusyBox executable for real readiness checks without running as root.
FROM busybox:1.37.0-musl@sha256:f6a95d611e0a8780fabdb2aec43e31275b2720dfefa3e41b16835bfc42454478 AS probe

FROM otel/opentelemetry-collector-contrib:0.166.0@sha256:3e18fe04181de50bdd72e23ad4a4d6214b54351e63d496f1c58127cc4541ad7f AS collector
COPY --from=probe /bin/busybox /bin/busybox

# Use the checksum-pinned Prometheus LTS release binaries on both supported
# architectures. Its upstream container release is only available for amd64.
FROM probe AS prometheus-amd64
ADD --checksum=sha256:19b5624e7a7af7459131b8187264e2bc9a00babc5400b556c73134307985e7af \
    https://github.com/prometheus/prometheus/releases/download/v3.13.6/prometheus-3.13.6.linux-amd64.tar.gz /release.tgz

FROM probe AS prometheus-arm64
ADD --checksum=sha256:a7e2f34954168058fc467c2312a5cf4a740152a0728ad845b2eaaa53decb3c7a \
    https://github.com/prometheus/prometheus/releases/download/v3.13.6/prometheus-3.13.6.linux-arm64.tar.gz /release.tgz

FROM prometheus-${TARGETARCH} AS prometheus-release
RUN mkdir /release && tar -xzf /release.tgz -C /release --strip-components=1

FROM probe AS prometheus
COPY --from=prometheus-release /release/prometheus /release/promtool /bin/
COPY --from=prometheus-release /release/LICENSE /release/NOTICE /
RUN mkdir -p /etc/prometheus /prometheus && chown 65534:65534 /prometheus
USER 65534:65534
WORKDIR /prometheus
ENTRYPOINT ["/bin/prometheus"]

FROM grafana/tempo:2.10.10@sha256:12b0820f13ffa10ce956b6e9acc3b03f3cffded99109be6cc09d106fe56e5d38 AS tempo
COPY --from=probe /bin/busybox /bin/busybox

FROM grafana/loki:3.7.11@sha256:4c86f2ad5003304c8da84d29da2279b04eb999d716f8089c88e4fa4a44b0781e AS loki
COPY --from=probe /bin/busybox /bin/busybox
