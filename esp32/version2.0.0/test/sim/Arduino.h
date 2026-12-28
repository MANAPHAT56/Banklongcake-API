// Arduino/ESP32 API จำลองสำหรับรันเฟิร์มแวร์บน Linux ใช้ทดสอบเท่านั้น ไม่ใช่ฮาร์ดแวร์จริง
#pragma once
#include <algorithm>
#include <chrono>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <fstream>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

typedef uint8_t byte;
typedef bool boolean;
#define HIGH 1
#define LOW 0
#define INPUT 1
#define OUTPUT 3
#define PROGMEM
#define pgm_read_byte_near(p) (*(p))
using std::min;
#define constrain(v, lo, hi) ((v) < (lo) ? (lo) : ((v) > (hi) ? (hi) : (v)))

inline auto simStart = std::chrono::steady_clock::now();
inline unsigned long micros() {
  return std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - simStart).count();
}
inline unsigned long millis() { return micros() / 1000; }
inline void delay(unsigned long ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
inline void yield() {}
inline size_t strlcpy(char* dst, const char* src, size_t size) { snprintf(dst, size, "%s", src); return strlen(src); }

// SIM_CLOCK_DELAY_S = จำลอง NTP ที่ยังไม่ซิงก์ในช่วงแรก
inline time_t simTime(time_t* out) {
  static const unsigned long wait = getenv("SIM_CLOCK_DELAY_S") ? atol(getenv("SIM_CLOCK_DELAY_S")) * 1000 : 0;
  time_t now = (time)(nullptr);
  return *out = millis() < wait ? millis() / 1000 : now;
}
#define time(out) simTime(out)

class String : public std::string {
public:
  String() {}
  String(const char* s) : std::string(s ? s : "") {}
  String(const std::string& s) : std::string(s) {}
  String(int v) : std::string(std::to_string(v)) {}
  String(float v, unsigned int digits) { char b[32]; snprintf(b, sizeof(b), "%.*f", digits, v); assign(b); }
  long toInt() const { return atol(c_str()); }
  bool concat(const char* s) { append(s); return true; }
  bool concat(const char* s, size_t n) { append(s, n); return true; }
  bool concat(char c) { push_back(c); return true; }
};
inline String operator+(const String& a, const String& b) { return String((const std::string&)a + (const std::string&)b); }
inline String operator+(const char* a, const String& b) { return String(a) + b; }
inline String operator+(const String& a, const char* b) { return a + String(b); }

inline std::recursive_mutex simOutput;
struct SimSerial {
  void begin(int) {}
  void println(const std::string& s) { std::lock_guard<std::recursive_mutex> g(simOutput); printf("%s\n", s.c_str()); }
  void print(const std::string& s) { std::lock_guard<std::recursive_mutex> g(simOutput); printf("%s", s.c_str()); }
  void printf(const char* f, ...) __attribute__((format(printf, 2, 3))) {
    std::lock_guard<std::recursive_mutex> g(simOutput);
    va_list a; va_start(a, f); vprintf(f, a); va_end(a);
  }
};
inline SimSerial Serial;

// ทุกครั้งที่ขาเปลี่ยนระดับ พิมพ์ "GPIO <pin> <level> <ms>" ให้ชุดทดสอบอ่าน
inline std::map<int, int> simPins;
inline void pinMode(int, int) {}
inline void digitalWrite(int pin, int level) {
  std::lock_guard<std::recursive_mutex> g(simOutput);
  if (simPins.count(pin) && simPins[pin] == level) return;
  simPins[pin] = level;
  printf("GPIO %d %d %lu\n", pin, level, millis());
}

// RTC memory เก็บลงไฟล์ตอนรีสตาร์ทจำลอง
#define RTC_NOINIT_ATTR __attribute__((section("rtc_noinit")))
void simRestart();

struct SimEsp {
  uint32_t getHeapSize() { return 320000; }
  uint32_t getFreeHeap() { return 240000; }
  uint32_t getMinFreeHeap() { return 200000; }
  uint32_t getMaxAllocHeap() { return 110000; }
  uint32_t getPsramSize() { return 0; }
  uint32_t getFreePsram() { return 0; }
  uint32_t getCpuFreqMHz() { return 240; }
  void restart() { simRestart(); }
};
inline SimEsp ESP;
inline bool psramFound() { return false; }
inline int esp_reset_reason() { return 0; }
inline void configTime(long, int, const char*, const char*) {}

// --- FreeRTOS ---
typedef void* SemaphoreHandle_t;
typedef void* TaskHandle_t;
typedef unsigned int UBaseType_t;
typedef int BaseType_t;
#define pdTRUE 1
#define pdPASS 1
#define portMAX_DELAY 0xffffffffUL
#define portNUM_PROCESSORS 2
#define pdMS_TO_TICKS(ms) (ms)
inline SemaphoreHandle_t xSemaphoreCreateMutex() { return new std::mutex; }
inline int xSemaphoreTake(SemaphoreHandle_t m, uint32_t) { ((std::mutex*)m)->lock(); return pdTRUE; }
inline int xSemaphoreGive(SemaphoreHandle_t m) { ((std::mutex*)m)->unlock(); return pdTRUE; }
struct SimQueue { std::mutex m; std::deque<std::vector<char>> items; size_t length, size; };
typedef SimQueue* QueueHandle_t;
inline QueueHandle_t xQueueCreate(size_t length, size_t size) { auto* q = new SimQueue; q->length = length; q->size = size; return q; }
inline int xQueueSend(QueueHandle_t q, const void* item, uint32_t) {
  std::lock_guard<std::mutex> g(q->m);
  if (q->items.size() >= q->length) return 0;
  q->items.emplace_back((const char*)item, (const char*)item + q->size);
  return pdTRUE;
}
inline int xQueuePeek(QueueHandle_t q, void* out, uint32_t) {
  std::lock_guard<std::mutex> g(q->m);
  if (q->items.empty()) return 0;
  memcpy(out, q->items.front().data(), q->size);
  return pdTRUE;
}
inline int xQueueReceive(QueueHandle_t q, void* out, uint32_t t) {
  if (!xQueuePeek(q, out, t)) return 0;
  std::lock_guard<std::mutex> g(q->m);
  q->items.pop_front();
  return pdTRUE;
}
inline int xTaskCreatePinnedToCore(void (*fn)(void*), const char*, uint32_t, void* arg, int, TaskHandle_t* handle, int) {
  if (getenv("SIM_LOCK_TASK_FAILS")) return 0;
  std::thread(fn, arg).detach();
  *handle = (void*)1;
  return pdPASS;
}
inline void vTaskDelay(uint32_t ms) { delay(ms); }
inline uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t) { return 2048; }
inline uint32_t ulTaskGetIdleRunTimeCounterForCore(int core) { return micros() / 100 * (core ? 75 : 90); } // core0 ใช้ 10%, core1 ใช้ 25%
