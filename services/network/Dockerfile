# Build from the repository root:
# docker build -f services/network/Dockerfile -t adda-network .
# B76: kept (not deleted) and harmonized with the root Dockerfile;
# both are root-context isolated runtimes copying the same five
# identity files. B96-A: this variant is now multi-stage like
# the root file (deps stage discarded; no npm cache/installer
# residue in the runtime image) with the same bind-aware
# healthcheck. Base image stays on the node:24-alpine TAG: no
# Docker was available to verify a digest offline and none is
# invented here; pin @sha256:<digest> from a verified pull
# before any real deployment (docs/ADDA_STAGING.md).
# The isolated network runtime installs only its pinned production deps.
# Legacy browser/SQLite demo server, test fixtures and source secrets are
# not included in the image. No deployment is implied by building it.
FROM node:24-alpine AS deps
WORKDIR /app
COPY services/network/package.json services/network/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && npm cache clean --force

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY services/network/package.json ./package.json
COPY services/network/*.mjs ./services/network/
COPY services/network/migrations ./services/network/migrations
COPY services/identity/provider.mjs services/identity/provider-support.mjs services/identity/discovery-guard.mjs services/identity/idp-fetch.mjs services/identity/errors.mjs ./services/identity/
# Exclude even the loopback fixture adapter from the shipped runtime.
RUN rm -f ./services/network/enrollment-lab.mjs
LABEL org.opencontainers.image.title="adda-network" \
      org.opencontainers.image.description="Adda network service (staging template, flags off)"
USER node
EXPOSE 4184
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const h=(process.env.ADDA_BIND_HOST||'127.0.0.1').replace(/^\\[|\\]$/g,'').replace(/^::ffff:/,'');const p=process.env.PORT||'4184';const a=h.includes(':')?'['+h+']':h;fetch('http://'+a+':'+p+'/healthz',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "services/network/server.mjs"]
