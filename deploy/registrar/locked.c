// Memory that is never written to disk, for catch-up (catchup.mjs). Node can't ask for this itself.
// allocate(bytes) returns a Buffer whose pages the system may not swap out (mlock) or include in a crash dump, or null if
// it refuses. Built by the Dockerfile:  gcc -shared -fPIC -I/usr/local/include/node locked.c -o locked.node
#define _GNU_SOURCE
#include <node_api.h>
#include <sys/mman.h>

static void release(napi_env env, void *data, void *hint) {
  (void)env;
  munmap(data, (size_t)hint);
}

static napi_value allocate(napi_env env, napi_callback_info info) {
  napi_value arg, out;
  size_t argc = 1;
  int64_t bytes = 0;
  napi_get_null(env, &out);
  if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || argc < 1) return out;
  if (napi_get_value_int64(env, arg, &bytes) != napi_ok || bytes <= 0) return out;
  size_t size = (size_t)bytes;
  void *p = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) return out;
#ifdef __linux__
  // On fault: a page takes up memory once it is used, and is locked from that moment.
  int refused = mlock2(p, size, MLOCK_ONFAULT) || madvise(p, size, MADV_DONTDUMP);
#else
  int refused = mlock(p, size);
#endif
  if (refused || napi_create_external_buffer(env, size, p, release, (void *)size, &out) != napi_ok) {
    munmap(p, size);
    napi_get_null(env, &out);
  }
  return out;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "allocate", NAPI_AUTO_LENGTH, allocate, NULL, &fn);
  napi_set_named_property(env, exports, "allocate", fn);
  return exports;
}
