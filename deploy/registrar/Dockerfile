# Memory that is never written to disk (locked.c), for catch-up.
FROM node:22-alpine AS locked
RUN apk add --no-cache gcc musl-dev
COPY locked.c ./
RUN gcc -O2 -Wall -Werror -shared -fPIC -I/usr/local/include/node locked.c -o /locked.node

FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY *.mjs ./
COPY --from=locked /locked.node ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/api/healthz || exit 1
CMD ["node", "server.mjs"]
