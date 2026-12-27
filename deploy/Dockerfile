# Lykta web: builds the static app and serves it with Caddy (automatic HTTPS).
# Build context is the project root: docker compose -f deploy/docker-compose.yml build
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG BROKERS=""
RUN PUBLIC_BROKER_HOSTS="$BROKERS" npm run build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/build /srv
