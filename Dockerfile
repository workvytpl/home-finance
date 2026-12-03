# Production image (Coolify). Local development uses docker-compose.yml, which builds only the "dev" stage.
FROM node:24-alpine AS dev
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
CMD ["node", "src/server.ts"]

# Checks the TypeScript before shipping. Node 24 runs .ts files directly, so there is nothing to compile.
FROM dev AS check
RUN npm run typecheck

FROM node:24-alpine
ENV NODE_ENV=production PORT=3000 RECEIPTS_DIR=/data/receipts
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY migrations ./migrations
# Makes the build fail if the typecheck failed (the copied file is just a marker).
COPY --from=check /app/package.json /tmp/.checked
RUN mkdir -p /data/receipts && chown -R node:node /data /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:$PORT/healthz || exit 1
CMD ["node", "src/server.ts"]
