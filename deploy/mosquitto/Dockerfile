# Mosquitto with Lykta's small add-on (own_names.c).
FROM node:22-alpine AS own-names
RUN apk add --no-cache gcc musl-dev
COPY own_names.c ./
RUN gcc -O2 -Wall -Wextra -Werror -shared -fPIC own_names.c -o /lykta_own_names.so

FROM eclipse-mosquitto:2
RUN grep -q mosquitto_set_clientid /usr/sbin/mosquitto || { echo "Mosquitto is too old. Build with --pull."; exit 1; }
COPY --from=own-names /lykta_own_names.so /usr/lib/
