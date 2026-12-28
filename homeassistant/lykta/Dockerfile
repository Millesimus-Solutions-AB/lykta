# Lykta as one Home Assistant app: the page, the message server and the family accounts in one container.
# Build context is the project root: docker build -f homeassistant/lykta/Dockerfile .
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && cd deploy/registrar && npm install --omit=dev --no-audit --no-fund

# Memory that is never written to disk (see the file), for the machine it will run on.
FROM node:22-alpine AS compiled
RUN apk add --no-cache gcc musl-dev
COPY deploy/registrar/locked.c ./
RUN gcc -O2 -Wall -Werror -shared -fPIC -I/usr/local/include/node locked.c -o /locked.node
# Mosquitto's add-on that keeps families from disconnecting each other's gateways (see the file).
COPY deploy/mosquitto/own_names.c ./
RUN gcc -O2 -Wall -Wextra -Werror -shared -fPIC own_names.c -o /lykta_own_names.so

FROM caddy:2-alpine AS caddy

# Fixed to one version (2.1.4), because own_names.c depends on Mosquitto's inside. To update, also for security fixes: put
# the new version's digest here and in deploy/mosquitto/Dockerfile, build, and run homeassistant/test.sh.
#   docker buildx imagetools inspect eclipse-mosquitto:2
FROM eclipse-mosquitto:2@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4
RUN grep -q mosquitto_set_clientid /usr/sbin/mosquitto && apk add --no-cache nodejs
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=build /app/build /srv
COPY --from=build /app/deploy/registrar /app/registrar
COPY --from=compiled /locked.node /app/registrar/
COPY --from=compiled /lykta_own_names.so /usr/lib/
COPY deploy/mosquitto/own_names.test.sh /tmp/
RUN /tmp/own_names.test.sh /usr/lib/lykta_own_names.so /usr/lib/mosquitto_dynamic_security.so && rm /tmp/own_names.test.sh
COPY deploy/mosquitto/mosquitto.conf /app/mosquitto.conf
COPY homeassistant/lykta/Caddyfile homeassistant/lykta/start.mjs /app/
ARG BUILD_VERSION=dev
LABEL io.hass.version="$BUILD_VERSION" io.hass.type="app" io.hass.arch="aarch64|amd64" \
	org.opencontainers.image.source="https://github.com/Millesimus-Solutions-AB/lykta" \
	org.opencontainers.image.licenses="AGPL-3.0-only"
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/api/healthz || exit 1
ENTRYPOINT []
CMD ["node", "/app/start.mjs"]
