// Mosquitto add-on: device names (MQTT client ids) belong to the account that uses them.
// MQTT lets a new connection replace an older one with the same client id, whoever it belongs to. A gateway's id is its
// radio's number, which it sends over the air, so another family could keep disconnecting it. Here every id gets the
// account's name in front ("k3x9q2m7ab/!a1b2c3d4"), so a login can only replace its own connections.
// Must be loaded before the dynamic-security plugin, which has the last word on every login (see mosquitto.conf).
// Needs Mosquitto 2.1. Built by the Dockerfile:  gcc -shared -fPIC own_names.c -o lykta_own_names.so
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// From Mosquitto's plugin headers, which its image doesn't include.
struct mosquitto;
struct basic_auth { void *future; struct mosquitto *client; char *username; char *password; void *future2[4]; };
typedef int (*callback)(int event, void *data, void *userdata);
extern int mosquitto_callback_register(void *id, int event, callback cb, const void *data, void *userdata);
extern int mosquitto_set_clientid(struct mosquitto *client, const char *clientid);
extern const char *mosquitto_client_id(const struct mosquitto *client);
enum { EVT_BASIC_AUTH = 3, ERR_AUTH = 11, ERR_PLUGIN_DEFER = 17, PLUGIN_VERSION = 5 };

// Runs before the password is checked and before Mosquitto looks for an older connection with the same id.
static int on_login(int event, void *data, void *userdata) {
  (void)event; (void)userdata;
  struct basic_auth *login = data;
  const char *id = mosquitto_client_id(login->client);
  if (!login->username || !id) return ERR_PLUGIN_DEFER; // no account: refused by the next plugin
  // Accounts never have a slash in their name; without this, "a" + "b/c" and "a/b" + "c" would be the same.
  if (strchr(login->username, '/')) return ERR_AUTH;
  size_t size = strlen(login->username) + strlen(id) + 2;
  char *own = malloc(size);
  if (!own) return ERR_AUTH;
  snprintf(own, size, "%s/%s", login->username, id);
  int failed = mosquitto_set_clientid(login->client, own);
  free(own);
  return failed ? ERR_AUTH : ERR_PLUGIN_DEFER;
}

int mosquitto_plugin_version(int count, const int *versions) {
  for (int i = 0; i < count; i++) if (versions[i] == PLUGIN_VERSION) return PLUGIN_VERSION;
  return -1;
}
int mosquitto_plugin_init(void *id, void **userdata, void *options, int count) {
  (void)userdata; (void)options; (void)count;
  return mosquitto_callback_register(id, EVT_BASIC_AUTH, on_login, NULL, NULL);
}
int mosquitto_plugin_cleanup(void *userdata, void *options, int count) {
  (void)userdata; (void)options; (void)count;
  return 0;
}
