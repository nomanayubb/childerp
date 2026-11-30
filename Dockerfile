# Child ERP server image. Build and run with docker compose (see DEPLOY.md).
# Node 24: the app uses the built-in node:sqlite database.

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 BUILD_STANDALONE=1
RUN npm run build

FROM node:24-slim AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# Run as a normal user; /app/data holds the database, backups and the encryption key file.
RUN groupadd -r erp && useradd -r -g erp -d /app erp && mkdir -p /app/data && chown erp:erp /app/data
COPY --from=build --chown=erp:erp /app/.next/standalone ./
COPY --from=build --chown=erp:erp /app/.next/static ./.next/static
COPY --from=build --chown=erp:erp /app/public ./public
COPY --from=build --chown=erp:erp /app/scripts/backup.mjs ./scripts/backup.mjs
USER erp
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
