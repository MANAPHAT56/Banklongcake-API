// รันไฟล์ .ino ตัวจริง รับคำสั่งจำลองเหตุการณ์ทาง stdin: reboot | wifi off | wifi on | block <ms> (ปิด stdin = จบ)
#include "Arduino.h"
#include "WiFi.h"
#include <iostream>
#include <unistd.h>
#include SKETCH

extern char __start_rtc_noinit[], __stop_rtc_noinit[];
static const char* RTC_FILE = "/tmp/rtc";
static std::atomic<bool> rebootRequested{false};
static std::atomic<int> blockMs{0};

void simRestart() {
  std::ofstream(RTC_FILE, std::ios::binary).write(__start_rtc_noinit, __stop_rtc_noinit - __start_rtc_noinit);
  printf("SIM restart\n");
  fflush(stdout);
  execl("/proc/self/exe", "firmware", (char*)nullptr);
}

int main() {
  setvbuf(stdout, nullptr, _IOLBF, 4096); // ต้องตั้งก่อนพิมพ์ครั้งแรก ไม่อย่างนั้น log จะค้างใน buffer
  std::ifstream(RTC_FILE, std::ios::binary).read(__start_rtc_noinit, __stop_rtc_noinit - __start_rtc_noinit);
  std::thread([] {
    for (std::string line; std::getline(std::cin, line);) {
      if (line == "reboot") rebootRequested = true;
      else if (line == "wifi off") simWifiUp = false;
      else if (line == "wifi on") simWifiUp = true;
      else if (line.rfind("block ", 0) == 0) blockMs = atoi(line.c_str() + 6);
    }
    _exit(0); // ชุดทดสอบปิด stdin เมื่อเลิกใช้
  }).detach();
  setup();
  for (;;) {
    if (rebootRequested) simRestart();
    if (int ms = blockMs.exchange(0)) delay(ms);
    loop();
  }
}
