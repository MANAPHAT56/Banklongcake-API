#pragma once
#include "IPAddress.h"
#include "Stream.h"
class Client {
public:
  virtual int connect(IPAddress, uint16_t) { return 0; }
  virtual int connect(const char* host, uint16_t port) = 0;
  virtual size_t write(uint8_t b) = 0;
  virtual size_t write(const uint8_t* data, size_t size) = 0;
  virtual int available() = 0;
  virtual int read() = 0;
  virtual void flush() = 0;
  virtual void stop() = 0;
  virtual uint8_t connected() = 0;
};
