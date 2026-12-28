# Mosquitto with Lykta's small add-on (own_names.c).
FROM node:22-alpine AS own-names
RUN apk add --no-cache gcc musl-dev
COPY own_names.c ./
RUN gcc -O2 -Wall -Wextra -Werror -shared -fPIC own_names.c -o /lykta_own_names.so

# Fixed to one version (2.1.4), because own_names.c depends on Mosquitto's inside. To update, also for security fixes: put
# the new version's digest here and in homeassistant/lykta/Dockerfile, build, and run homeassistant/test.sh.
#   docker buildx imagetools inspect eclipse-mosquitto:2
FROM eclipse-mosquitto:2@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4
RUN grep -q mosquitto_set_clientid /usr/sbin/mosquitto || { echo "Mosquitto is too old."; exit 1; }
COPY --from=own-names /lykta_own_names.so /usr/lib/
COPY own_names.test.sh /tmp/
RUN /tmp/own_names.test.sh /usr/lib/lykta_own_names.so /usr/lib/mosquitto_dynamic_security.so && rm /tmp/own_names.test.sh
