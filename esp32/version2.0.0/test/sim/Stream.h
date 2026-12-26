#pragma once
#include <cstddef>
#include <cstdint>
class Print {
public:
  virtual size_t write(uint8_t) = 0;
};
class Stream : public Print {};
