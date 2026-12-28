# Build from the repository root:
# docker build -f services/network/Dockerfile -t adda-network .
# The isolated network runtime installs only its pinned production deps.
# Legacy browser/SQLite demo server, test fixtures and source secrets are
# not included in the image. No deployment is implied by building it.
FROM node:24-alpine
WORKDIR /app
COPY services/network/package.json services/network/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && npm cache clean --force
COPY services/network/*.mjs ./services/network/
COPY services/network/migrations ./services/network/migrations
COPY services/identity/provider.mjs services/identity/provider-support.mjs services/identity/discovery-guard.mjs services/identity/idp-fetch.mjs ./services/identity/
# Exclude even the loopback fixture adapter from the shipped runtime.
RUN rm -f ./services/network/enrollment-lab.mjs
USER node
ENV NODE_ENV=production
EXPOSE 4184
HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget -qO- http://127.0.0.1:4184/healthz || exit 1
CMD ["node", "services/network/server.mjs"]
