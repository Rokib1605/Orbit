# B75-B production image (B76: harmonized with foundation
# services/network/Dockerfile, kept as equivalent alternative;
# both copy the same 5 identity runtime files, see
# docs/ADDA_INTEGRATION_MATRIX.md). Build from repository ROOT:
#   docker build -t adda-network .
# The old services/network/Dockerfile could not work: its build
# context excluded services/identity (enrollment.mjs imports
# ../identity/provider.mjs) and its manifest omitted the
# openid-client package provider.mjs imports, so the ceremony
# graph failed with ERR_MODULE_NOT_FOUND in the isolated image.
#
# Isolated runtime: pinned production dependencies only
# (npm ci --omit=dev from services/network/package-lock.json;
# the root manifest belongs to the app and is not the server
# manifest), network modules + migrations, and only the four
# production identity helpers (provider + discovery/fetch
# guards + shared errors + provider-support re-export shim,
# B76: foundation import path, same Rejected class). The SQLite store, the synthetic
# fixture, the identity lab server, the alpha lab and the
# enrollment lab are excluded; .dockerignore allowlists the
# same set so nothing else enters the build context.
# Runtime config is environment-only; no secrets are baked in.
# B96-A: base image stays on the node:24-alpine TAG. No Docker
# was available on the authoring machine and no digest could be
# verified offline, so no digest is invented here; pinning
# node:24-alpine@sha256:<digest> from a verified pull
# (docker buildx imagetools inspect node:24-alpine) is an owner
# step before any real deployment -- the mutable tag is a
# recorded residual risk (docs/ADDA_STAGING.md). Runtime files
# stay root-owned and read-only to the node user; compose adds
# read_only/cap_drop/no-new-privileges on top.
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
# Defence in depth: .dockerignore already excludes the lab
# transport; remove it again so a context change cannot ship it.
RUN rm -f ./services/network/enrollment-lab.mjs
LABEL org.opencontainers.image.title="adda-network" \
      org.opencontainers.image.description="Adda network service (staging template, flags off)"
USER node
EXPOSE 4184
STOPSIGNAL SIGTERM
# B96-A bind-aware healthcheck: probe the exact validated bind
# address (loopback default; private bridge literal only via
# the ADDA_BIND_HOST opt-in) so the Host authority matches the
# listener. Node fetch, no wget/shell expansion of operator env.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const h=(process.env.ADDA_BIND_HOST||'127.0.0.1').replace(/^\\[|\\]$/g,'').replace(/^::ffff:/,'');const p=process.env.PORT||'4184';const a=h.includes(':')?'['+h+']':h;fetch('http://'+a+':'+p+'/healthz',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "services/network/server.mjs"]
