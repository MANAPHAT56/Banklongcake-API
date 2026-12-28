// รันไฟล์ .ino ตัวจริง รับคำสั่งจำลองเหตุการณ์ทาง stdin: reboot | wifi off | wifi on | block <ms> (ปิด stdin = จบ)
#include "Arduino.h"
#include "WiFi.h"
#include <iostream>
#include <unistd.h>
#include SKETCH

extern "C" { extern const uint8_t _binary_x509_crt_bundle_start[1] = {0}; extern const uint8_t _binary_x509_crt_bundle_end[1] = {0}; }

extern char __start_rtc_noinit[], __stop_rtc_noinit[];
static const char* RTC_FILE = "/tmp/rtc";
static std::atomic<bool> rebootRequested{false};
static std::atomic<int> blockMs{0};

void simRestart() {
  // bootloader ย้อนกลับเมื่อเฟิร์มแวร์ใหม่รีสตาร์ทก่อนยืนยัน
  if (simPending && !Update.simUpdateInstalled) simSaveOta(!simPartition, false);
  std::ofstream(RTC_FILE, std::ios::binary).write(__start_rtc_noinit, __stop_rtc_noinit - __start_rtc_noinit);
  printf("SIM restart\n");
  fflush(stdout);
  execl("/proc/self/exe", "firmware", (char*)nullptr);
}

int main() {
  simLoadOta();
  if (simPartition == 1 && getenv("SIM_NEW_FIRMWARE_OFFLINE")) simWifiUp = false;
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
