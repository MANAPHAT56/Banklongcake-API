// HTTP ธรรมดา ไม่มี TLS: ชุดทดสอบนี้ไม่ได้ตรวจใบรับรอง
#pragma once
#include "WiFiClientSecure.h"
class HTTPClient {
  WiFiClientSecure* client = nullptr;
  std::string host, path, headers;
  int port = 443, size = -1;
public:
  void useHTTP10(bool) {}
  void setTimeout(uint16_t) {}
  bool begin(WiFiClientSecure& c, const String& url) {
    client = &c;
    std::string rest = url.substr(url.find("//") + 2);
    host = rest.substr(0, rest.find('/'));
    path = rest.substr(rest.find('/'));
    size_t colon = host.find(':');
    if (colon != std::string::npos) { port = atoi(host.c_str() + colon + 1); host.resize(colon); }
    return true;
  }
  void addHeader(const String& name, const String& value) { headers += name + ": " + value + "\r\n"; }
  int GET() {
    if (!client->connect(host.c_str(), port)) return -1;
    std::string request = "GET " + path + " HTTP/1.0\r\nHost: " + host + "\r\n" + headers + "\r\n";
    client->write((const uint8_t*)request.data(), request.size());
    std::string head;
    for (unsigned long start = millis(); head.find("\r\n\r\n") == std::string::npos;) {
      int c = client->read();
      if (c >= 0) head += (char)c;
      else if (millis() - start > 5000) return -1;
      else delay(1);
    }
    for (char& c : head) c = tolower(c);
    size_t at = head.find("content-length: ");
    size = at == std::string::npos ? -1 : atoi(head.c_str() + at + 16);
    return atoi(head.c_str() + 9);
  }
  int getSize() { return size; }
  WiFiClientSecure* getStreamPtr() { return client; }
  void end() { if (client) client->stop(); }
};
