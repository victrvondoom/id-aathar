# syntax=docker/dockerfile:1
FROM node:25-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build -w @pratinidhi/web && npm prune --omit=dev --ignore-scripts

FROM node:25-slim
WORKDIR /app
# Behind a domain, set PUBLIC_ORIGIN=https://your.domain (and TRUST_PROXY=1 behind one reverse proxy);
# without it the server only answers to localhost Host headers (DNS-rebinding / Host-injection protection).
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data PRATINIDHI_DEMO=1
COPY --from=build --chown=root:root /app /app
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "apps/server/src/main.ts"]
