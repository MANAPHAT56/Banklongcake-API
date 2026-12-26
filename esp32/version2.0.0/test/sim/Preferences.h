#pragma once
#include "Arduino.h"
struct Preferences {
  bool begin(const char*, bool) { return true; }
  int getInt(const char* key, int fallback) { std::ifstream f(std::string("/tmp/nvs_") + key); int v; return f >> v ? v : fallback; }
  void putInt(const char* key, int v) { std::ofstream(std::string("/tmp/nvs_") + key) << v; }
  void end() {}
};
