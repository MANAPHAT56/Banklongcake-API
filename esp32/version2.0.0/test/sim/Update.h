#pragma once
#include "esp_ota_ops.h"
struct SimUpdate {
  std::string data;
  size_t size = 0;
  bool begin(size_t s) { size = s; data.clear(); return s <= 1310720; }
  size_t write(uint8_t* d, size_t n) { data.append((const char*)d, n); return n; }
  bool end() {
    if (data.size() != size || (uint8_t)data[0] != 0xE9) return false;
    simSaveOta(!simPartition, true);
    simUpdateInstalled = true;
    return true;
  }
  void abort() { data.clear(); }
  static inline bool simUpdateInstalled = false;
};
inline SimUpdate Update;
