#pragma once
#include "Arduino.h"
#include <atomic>
#define WL_CONNECTED 3
#define WL_DISCONNECTED 6
#define WIFI_STA 1
inline std::atomic<bool> simWifiUp{true};
struct SimWiFi {
  int status() { return simWifiUp ? WL_CONNECTED : WL_DISCONNECTED; }
  int RSSI() { return -55; }
  void mode(int) {}
  void disconnect() {}
  void begin(const char*, const char*) {}
};
inline SimWiFi WiFi;
