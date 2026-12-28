#pragma once
#include "Arduino.h"
#define U_FLASH 0
typedef int ota_error_t;
struct SimOta {
  void setHostname(const char*) {}
  void setPassword(const char*) {}
  int getCommand() { return U_FLASH; }
  void onStart(std::function<void()>) {}
  void onEnd(std::function<void()>) {}
  void onProgress(std::function<void(unsigned int, unsigned int)>) {}
  void onError(std::function<void(ota_error_t)>) {}
  void begin() {}
  void handle() {}
};
inline SimOta ArduinoOTA;
