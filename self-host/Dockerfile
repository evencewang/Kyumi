# syntax=docker/dockerfile:1
FROM node:22.22.0-bookworm-slim AS gizmo-build
WORKDIR /gizmo
COPY --from=gizmo package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=gizmo tsconfig.json vite.config.ts LICENSE ./
COPY --from=gizmo lib ./lib
RUN npm run build

FROM node:22.22.0-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS app-build
COPY . .
COPY --from=gizmo-build /gizmo/dist ./packages/three-viewport-gizmo/dist
RUN npm run build \
    && test ! -e dist/assets/libredwg-web.wasm

FROM postgres:17.12-bookworm AS migrate
WORKDIR /release
COPY supabase/migrations ./supabase/migrations
COPY self-host/migrate.sh .
ENTRYPOINT ["sh", "/release/migrate.sh"]

FROM caddy:2.11.2-alpine AS web
COPY self-host/Caddyfile /etc/caddy/Caddyfile
COPY --from=app-build /app/dist /srv
COPY --from=gizmo-build /gizmo/LICENSE /srv/licenses/three-viewport-gizmo.txt
COPY packages/cad-engine/THIRD-PARTY-NOTICES.txt /srv/licenses/cad-engine.txt
RUN sed -i '/<head>/a\    <meta name="kyumi-anon-key" content="{{ html (env "ANON_KEY") }}">' /srv/index.html \
    && grep -q 'name="kyumi-anon-key"' /srv/index.html
