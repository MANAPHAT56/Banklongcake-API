// TCP ธรรมดา ไม่มี TLS: ชุดทดสอบนี้ไม่ได้ตรวจ TLS
#pragma once
#include "Client.h"
#include "WiFi.h"
#include <netdb.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>
class WiFiClientSecure : public Client {
  int fd = -1;
public:
  void setInsecure() {}
  void setCACertBundle(const uint8_t*, size_t) {}
  void setHandshakeTimeout(unsigned long) {}
  int connect(const char* host, uint16_t port) override {
    stop();
    addrinfo hints{}, *res = nullptr;
    hints.ai_family = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    if (getaddrinfo(host, std::to_string(port).c_str(), &hints, &res)) return 0;
    fd = socket(res->ai_family, res->ai_socktype, 0);
    timeval timeout{5, 0};
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    bool ok = ::connect(fd, res->ai_addr, res->ai_addrlen) == 0;
    freeaddrinfo(res);
    if (!ok) stop();
    return ok;
  }
  size_t write(uint8_t b) override { return write(&b, 1); }
  size_t write(const uint8_t* data, size_t size) override {
    if (fd < 0) return 0;
    ssize_t n = send(fd, data, size, MSG_NOSIGNAL);
    return n < 0 ? 0 : n;
  }
  int available() override { int n = 0; if (fd >= 0) ioctl(fd, FIONREAD, &n); return n; }
  int read() override { uint8_t b; return fd >= 0 && recv(fd, &b, 1, MSG_DONTWAIT) == 1 ? b : -1; }
  int read(uint8_t* data, size_t size) { return fd < 0 ? -1 : recv(fd, data, size, MSG_DONTWAIT); }
  void flush() override {}
  void stop() override { if (fd >= 0) close(fd); fd = -1; }
  uint8_t connected() override {
    if (!simWifiUp) stop();
    if (fd < 0) return 0;
    char b;
    if (recv(fd, &b, 1, MSG_PEEK | MSG_DONTWAIT) == 0) stop();
    return fd >= 0;
  }
};
