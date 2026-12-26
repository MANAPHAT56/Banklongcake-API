#pragma once
#include "WiFiClientSecure.h"
enum t_httpUpdate_return { HTTP_UPDATE_FAILED, HTTP_UPDATE_NO_UPDATES, HTTP_UPDATE_OK };
struct SimHttpUpdate {
  void onProgress(std::function<void(int, int)>) {}
  t_httpUpdate_return update(WiFiClientSecure&, const char*) { return HTTP_UPDATE_FAILED; }
  int getLastError() { return -1; }
  String getLastErrorString() { return "simulated download failure"; }
};
inline SimHttpUpdate httpUpdate;
