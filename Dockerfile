# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
# better-sqlite3 can compile here if a prebuilt binary is unavailable.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY shared/package*.json ./shared/
RUN npm ci --prefix shared
COPY shared/ ./shared/
COPY frontend/package*.json ./frontend/
RUN npm ci --prefix frontend
COPY frontend/ ./frontend/
RUN npm run build --prefix frontend
COPY backend/package*.json ./backend/
RUN npm ci --prefix backend && cd backend && node --input-type=module -e "import Database from 'better-sqlite3'; const db = new Database(':memory:'); db.prepare('SELECT 1').get(); db.close()"
COPY backend/ ./backend/
RUN npm run build --prefix backend && npm prune --omit=dev --prefix backend

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_PATH=/app/data/fintrk.sqlite
WORKDIR /app
COPY --from=build /app/shared/ ./shared/
COPY --from=build /app/backend/package.json ./backend/
COPY --from=build /app/backend/node_modules/ ./backend/node_modules/
COPY --from=build /app/backend/dist/ ./backend/dist/
COPY --from=build /app/backend/account-deletion/ ./backend/account-deletion/
COPY --from=build /app/frontend/dist/ ./frontend/dist/
RUN mkdir -p /app/data && chown node:node /app/data
USER node
WORKDIR /app/backend
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=5 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
