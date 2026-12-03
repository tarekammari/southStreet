# Optional: run KOVO in a container on any host (Docker / Podman). The systemd install (deploy/) is the default.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
RUN addgroup -S kovo && adduser -S -G kovo kovo && mkdir -p /data && chown kovo:kovo /data
USER kovo
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3400 DATA_DIR=/data
EXPOSE 3400
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3400/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
