# MB21 reproducible staging image for the network service.
# Build from services/network: docker build -t adda-network .
# Runtime config is environment-only (see docs/ADDA_STAGING.md);
# no secrets are baked into the image.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && npm cache clean --force
COPY *.mjs ./
COPY migrations ./migrations
USER node
ENV NODE_ENV=production
EXPOSE 4184
HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget -qO- http://127.0.0.1:4184/healthz || exit 1
CMD ["node", "server.mjs"]
