# Support Fins for umbrelOS
# Builds gittrahan/support-fins at a pinned commit, plus ./patches (no plugins menu,
# no GitHub or Ko-fi buttons). The app is static files run in the browser, so the
# image is upstream's own nginx setup serving web/.

ARG SF_REF=6c816d02b4984d25a5268260b21e14765c613c22

FROM alpine:3.22 AS source
ARG SF_REF
RUN apk add --no-cache git
WORKDIR /src
RUN git init -q . \
 && git fetch -q --depth 1 https://github.com/gittrahan/support-fins.git "${SF_REF}" \
 && git checkout -q FETCH_HEAD
COPY patches/ /patches/
RUN for p in /patches/*.patch; do echo "Applying $p"; git apply "$p" || exit 1; done

# ---------------------------------------------------------------------------
FROM nginx/nginx-unprivileged:stable-alpine
ARG SF_REF

LABEL org.opencontainers.image.title="support-fins" \
      org.opencontainers.image.description="Support Fins, packaged for umbrelOS" \
      org.opencontainers.image.source="https://github.com/gittrahan/support-fins" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision="${SF_REF}"

COPY --from=source /src/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=source --chmod=755 /src/docker/30-support-fins-ipv6.sh /docker-entrypoint.d/30-support-fins-ipv6.sh
COPY --from=source /src/web/ /usr/share/nginx/html/
COPY --from=source /src/LICENSE /usr/share/licenses/support-fins/LICENSE

# Cloudflare-only files, not used by nginx
RUN rm -f /usr/share/nginx/html/_redirects /usr/share/nginx/html/_headers

EXPOSE 8080
