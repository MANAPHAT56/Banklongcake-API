#pragma once
#include "Arduino.h"
struct Preferences {
  bool begin(const char*, bool) { return true; }
  int getInt(const char* key, int fallback) { std::ifstream f(std::string("/tmp/nvs_") + key); int v; return f >> v ? v : fallback; }
  void putInt(const char* key, int v) { std::ofstream(std::string("/tmp/nvs_") + key) << v; }
  String getString(const char* key, const char* fallback) { std::ifstream f(std::string("/tmp/nvs_") + key); std::string v; return std::getline(f, v) ? String(v) : String(fallback); }
  void putString(const char* key, const char* v) { std::ofstream(std::string("/tmp/nvs_") + key) << v; }
  void end() {}
};
