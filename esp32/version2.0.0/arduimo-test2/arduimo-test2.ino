#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <time.h>
#include <Preferences.h>
#include <esp_task_wdt.h>

// --- Library สำหรับ OTA ---
#include <ArduinoOTA.h>
#include <HTTPClient.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <psa/crypto.h>

// --- Credentials แยกออกไปอีกไฟล์ ห้าม commit secrets.h เข้า git ---
#include "secrets.h"

// ---------------------------------------------------------------------------
// Configuration & Metadata
// ---------------------------------------------------------------------------
#define MACHINE_ID "2"
#define FIRMWARE_VERSION "2.1.2" // เพิ่มเลขทุกครั้งที่ปล่อยเฟิร์มแวร์ใหม่ หน้าแอดมินใช้แยกรุ่น
// หน้าแอดมินและ backend อ่านข้อความนี้จากไฟล์ .bin เพื่อรู้ว่าเป็นของตู้ใด รุ่นใด ห้ามเปลี่ยนรูปแบบ
const char FIRMWARE_INFO[] = "VENDING-FW|" MACHINE_ID "|" FIRMWARE_VERSION "|";
const char* CARRIER = "WiFi";
const char* SIGNAL_TYPE = "WiFi";

// true = แนบค่า RAM/CPU ไปกับ heartbeat ให้หน้า "สถิติบอร์ด" (ดู TELEMETRY.md), false = แสดงทาง Serial เท่านั้น
#ifndef PUBLISH_RESOURCE_METRICS
#define PUBLISH_RESOURCE_METRICS true
#endif

// WiFi & MQTT (ค่าจริงอยู่ใน secrets.h)
const char* ssid = WIFI_SSID;
const char* password = WIFI_PASSWORD;
const char* mqtt_server = MQTT_SERVER;
const int mqtt_port = MQTT_PORT;
const char* mqtt_user = MQTT_USER;
const char* mqtt_pass = MQTT_PASS;

String cmd_topic = "vending/" + String(MACHINE_ID) + "/command";
String status_topic = "vending/" + String(MACHINE_ID) + "/status";

WiFiClientSecure espClient;
PubSubClient client(espClient);

unsigned long lastHeartbeat = 0;
const unsigned long heartbeatInterval = 25000;
int restartCount = 0; // เก็บใน NVS นับต่อได้แม้ไฟดับ

const unsigned long WIFI_RETRY_INTERVAL = 30000;
const unsigned long MQTT_RETRY_MIN = 5000;
const unsigned long MQTT_RETRY_MAX = 60000;
const unsigned long TLS_HANDSHAKE_TIMEOUT_S = 15;
const size_t MQTT_BUFFER_SIZE = 1024;

// ถ้า loop() (งานเครือข่าย) ค้างนานเกินนี้ ให้รีสตาร์ทเมื่อไม่มีกลอนทำงานอยู่
const unsigned long NETWORK_STALL_TIMEOUT = 120000;

bool configValid = false;
bool networkServicesStarted = false;
unsigned long lastWifiAttempt = 0;
unsigned long lastMqttAttempt = 0;
bool lanUpdateEnabled = false;
unsigned long mqttRetryDelay = 0; // 0 = ต่อได้ทันที

// ---------------------------------------------------------------------------
// Hardware & State Machine Setup
// ---------------------------------------------------------------------------
enum MachineOperationalState {
  IDLE,
  PENDING_DISPENSE,  // รอคิวจ่ายสินค้าของลูกค้า
  PENDING_ADMIN,     // รอคิวเปิดตู้ของแอดมิน
  DISPENSING,
  DOOR_OPEN_ADMIN
};

const size_t COMMAND_ID_SIZE = 37; // UUID 36 ตัวอักษร + ตัวจบข้อความ

struct LockerSlot {
  int slotId;
  byte espLockPin;
  MachineOperationalState state;
  unsigned long stateTimer;
  int adminId;
  char commandId[COMMAND_ID_SIZE];
};

const int NUM_SLOTS = 12;
const unsigned long LOCK_PULSE_TIMEOUT = 3000; // ปลดล็อก(ไฟกลอน) 3 วิ แล้วตัดไฟทันที

LockerSlot lockers[NUM_SLOTS] = {
  {1, 16, IDLE, 0, 0, ""},
  {2, 17, IDLE, 0, 0, ""},
  {3, 18, IDLE, 0, 0, ""},
  {4, 19, IDLE, 0, 0, ""},
  {5, 23, IDLE, 0, 0, ""},
  {6, 25, IDLE, 0, 0, ""},
  {7, 26, IDLE, 0, 0, ""},
  {8, 27, IDLE, 0, 0, ""},
  {9, 32, IDLE, 0, 0, ""},
  {10, 33, IDLE, 0, 0, ""},
  {11, 4, IDLE, 0, 0, ""},
  {12, 5, IDLE, 0, 0, ""}
};

// กลอนทำงานใน lockTask แยกจากเครือข่าย เพื่อให้ตัดไฟกลอนตรงเวลาแม้ WiFi/MQTT ค้าง
// lockers[] ใช้ร่วมกันสอง task ต้องถือ lockersMutex ก่อนอ่านหรือเขียน
struct LockEvent {
  int slotId;
  int adminId;
  bool isAdmin;
  bool finished; // false = เริ่มจ่ายไฟกลอน, true = ตัดไฟแล้ว
  char commandId[COMMAND_ID_SIZE];
};

const UBaseType_t LOCK_EVENT_QUEUE_LENGTH = NUM_SLOTS * 2;
const uint32_t LOCK_TASK_STACK_SIZE = 4096;
const unsigned long LOCK_TASK_INTERVAL = 20;

SemaphoreHandle_t lockersMutex = nullptr;
QueueHandle_t lockEvents = nullptr;
TaskHandle_t lockTaskHandle = nullptr;
bool lockControllerReady = false;
volatile unsigned long lastLoopAlive = 0;

// ช่องที่รับคำสั่งแล้วแต่ยังทำไม่เสร็จ เก็บใน RTC memory ให้อยู่รอดเมื่อ watchdog/ซอฟต์แวร์รีสตาร์ท (ไฟดับแล้วหาย)
// ใช้แจ้ง backend เท่านั้น ไม่นำมาเปิดประตูซ้ำ
const uint32_t UNFINISHED_MAGIC = 0x4C4F434B;
RTC_NOINIT_ATTR uint32_t unfinishedMagic;
RTC_NOINIT_ATTR uint32_t unfinishedSlots;
uint32_t interruptedSlots = 0; // ค่าที่อ่านได้ตอนบูต รอแจ้ง backend

// รหัสคำสั่งล่าสุดที่รับไปแล้ว ใช้กันคำสั่งซ้ำ อ่านและเขียนจาก loop() เท่านั้น
// คำสั่งหมดอายุใน 30 วินาที จึงจำแค่ 16 รายการใน RAM
const int RECENT_COMMAND_COUNT = 16;
char recentCommandIds[RECENT_COMMAND_COUNT][COMMAND_ID_SIZE];
int nextRecentCommand = 0;

// ---------------------------------------------------------------------------
// System Resource Monitoring
// ---------------------------------------------------------------------------
struct ResourceMetrics {
  uint32_t totalHeap;
  uint32_t freeHeap;
  uint32_t minFreeHeap;
  uint32_t largestFreeBlock;
  float heapUsagePercent;
  uint32_t psramTotal; // 0 = ไม่มีหรือไม่ได้เปิดใช้
  uint32_t psramFree;
  uint32_t cpuFreqMhz;
  float cpuUsagePercent[portNUM_PROCESSORS]; // ค่าเฉลี่ยตั้งแต่ครั้งก่อน, -1 = ยังไม่มีข้อมูล
  uint32_t loopStackFree;
  uint32_t lockStackFree;
};

float usagePercent(uint32_t total, uint32_t freeAmount) {
  if (total == 0) return 0;
  return (float)(total - freeAmount) * 100.0f / total;
}

// วัดจากเวลาที่ idle task ของแต่ละ core ได้ทำงาน (FreeRTOS run-time stats, หน่วยไมโครวินาที)
void sampleCpuUsage(float* usage) {
  static uint32_t lastIdle[portNUM_PROCESSORS];
  static uint32_t lastSample = 0;
  static bool hasSample = false;

  uint32_t now = micros();
  uint32_t elapsed = now - lastSample;

  for (int core = 0; core < portNUM_PROCESSORS; core++) {
    uint32_t idle = ulTaskGetIdleRunTimeCounterForCore(core);
    uint32_t idleDelta = idle - lastIdle[core];
    lastIdle[core] = idle;

    if (!hasSample || elapsed == 0) usage[core] = -1;
    else usage[core] = idleDelta >= elapsed ? 0 : usagePercent(elapsed, idleDelta);
  }

  lastSample = now;
  hasSample = true;
}

void readResourceMetrics(ResourceMetrics& metrics) {
  metrics.totalHeap = ESP.getHeapSize();
  metrics.freeHeap = ESP.getFreeHeap();
  metrics.minFreeHeap = ESP.getMinFreeHeap();
  metrics.largestFreeBlock = ESP.getMaxAllocHeap();
  metrics.heapUsagePercent = usagePercent(metrics.totalHeap, metrics.freeHeap);
  metrics.psramTotal = psramFound() ? ESP.getPsramSize() : 0;
  metrics.psramFree = metrics.psramTotal > 0 ? ESP.getFreePsram() : 0;
  metrics.cpuFreqMhz = ESP.getCpuFreqMHz();
  sampleCpuUsage(metrics.cpuUsagePercent);
  metrics.loopStackFree = uxTaskGetStackHighWaterMark(nullptr);
  metrics.lockStackFree = lockTaskHandle != nullptr ? uxTaskGetStackHighWaterMark(lockTaskHandle) : 0;
}

void logResourceMetrics(const ResourceMetrics& metrics) {
  Serial.printf("[SYS] heap total=%u free=%u min=%u largest=%u used=%.1f%%\n",
                (unsigned)metrics.totalHeap, (unsigned)metrics.freeHeap, (unsigned)metrics.minFreeHeap,
                (unsigned)metrics.largestFreeBlock, metrics.heapUsagePercent);

  if (metrics.psramTotal > 0) {
    Serial.printf("[SYS] psram total=%u free=%u used=%.1f%%\n", (unsigned)metrics.psramTotal,
                  (unsigned)metrics.psramFree, usagePercent(metrics.psramTotal, metrics.psramFree));
  } else {
    Serial.println("[SYS] psram unavailable");
  }

  Serial.printf("[SYS] cpu freq=%uMHz", (unsigned)metrics.cpuFreqMhz);
  for (int core = 0; core < portNUM_PROCESSORS; core++) {
    if (metrics.cpuUsagePercent[core] < 0) Serial.printf(" core%d=n/a", core);
    else Serial.printf(" core%d=%.1f%%", core, metrics.cpuUsagePercent[core]);
  }
  Serial.printf(" stack_free loop=%u lock=%u\n", (unsigned)metrics.loopStackFree, (unsigned)metrics.lockStackFree);
}

void addResourceMetrics(JsonDocument& doc, const ResourceMetrics& metrics) {
  doc["totalHeap"] = metrics.totalHeap;
  doc["minFreeHeap"] = metrics.minFreeHeap;
  doc["largestFreeBlock"] = metrics.largestFreeBlock;
  doc["heapUsagePercent"] = serialized(String(metrics.heapUsagePercent, 1));
  if (metrics.psramTotal > 0) {
    doc["psramTotal"] = metrics.psramTotal;
    doc["psramFree"] = metrics.psramFree;
    doc["psramUsagePercent"] = serialized(String(usagePercent(metrics.psramTotal, metrics.psramFree), 1));
  }
  doc["cpuFreqMhz"] = metrics.cpuFreqMhz;
  if (metrics.cpuUsagePercent[0] >= 0) {
    JsonArray usage = doc["cpuUsagePercent"].to<JsonArray>();
    for (int core = 0; core < portNUM_PROCESSORS; core++) {
      usage.add(serialized(String(metrics.cpuUsagePercent[core], 1)));
    }
  }
}

// ---------------------------------------------------------------------------
// Helper Functions
// ---------------------------------------------------------------------------
long long getEpochMilli() {
  time_t now;
  time(&now);
  return (long long)now * 1000;
}

// นาฬิกาเริ่มที่ปี 1970 จนกว่าจะซิงก์ NTP สำเร็จ
bool isClockReady() {
  return getEpochMilli() > 1700000000000LL;
}

void addTelemetry(JsonDocument& doc) {
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  doc["restartCount"] = restartCount;
  doc["freeHeap"] = ESP.getFreeHeap();
  doc["uptimeSeconds"] = millis() / 1000;
  doc["rssi"] = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
  doc["carrier"] = CARRIER;
  doc["signalType"] = SIGNAL_TYPE;
}

// เรียกจาก loop() เท่านั้น เพราะ PubSubClient ใช้พร้อมกันหลาย task ไม่ได้
bool publishDocument(JsonDocument& doc, const char* label) {
  if (!client.connected()) return false;

  char buffer[768];
  if (measureJson(doc) >= sizeof(buffer)) {
    Serial.printf("[MQTT] %s too large, not sent\n", label);
    return false;
  }
  serializeJson(doc, buffer, sizeof(buffer));

  if (!client.publish(status_topic.c_str(), buffer, true)) {
    Serial.printf("[MQTT] %s publish failed\n", label);
    return false;
  }

  Serial.printf("[MQTT] %s: ", label);
  Serial.println(buffer);
  return true;
}

bool publishStatus(const char* operationalState, int slot = 0, int adminId = 0, const char* errorMessage = nullptr, const char* commandId = "") {
  JsonDocument doc;
  doc["machine_id"] = MACHINE_ID;
  doc["operationalState"] = operationalState;
  doc["ts"] = getEpochMilli();

  if (slot > 0) doc["slot"] = slot;
  if (adminId > 0) doc["adminId"] = adminId;
  if (errorMessage != nullptr) doc["errorMessage"] = errorMessage;
  if (commandId[0] != '\0') doc["commandId"] = commandId;

  addTelemetry(doc);
  return publishDocument(doc, "Published");
}

// ---------------------------------------------------------------------------
// Queue Management Functions (ระบบจัดการคิวเปิดประตู)
// ฟังก์ชันในส่วนนี้ต้องเรียกขณะถือ lockersMutex
// ---------------------------------------------------------------------------

// เช็คว่ามีช่องไหนกำลังจ่ายไฟอยู่หรือไม่
bool isAnyLockPowering() {
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (lockers[i].state == DISPENSING || lockers[i].state == DOOR_OPEN_ADMIN) {
      return true; // มีตู้กำลังทำงานอยู่ ระบบไม่ว่าง
    }
  }
  return false; // ว่างแล้ว
}

void sendLockEvent(const LockerSlot& locker, bool isAdmin, bool finished) {
  LockEvent event = {locker.slotId, locker.adminId, isAdmin, finished, ""};
  strlcpy(event.commandId, locker.commandId, sizeof(event.commandId));
  if (xQueueSend(lockEvents, &event, 0) != pdTRUE) {
    Serial.printf("[QUEUE] Event queue full, slot %d event dropped\n", locker.slotId);
  }
}

// ฟังก์ชันคอยดันคิวที่รออยู่ให้ทำงานเมื่อระบบว่าง
void processPendingLocks() {
  if (isAnyLockPowering()) return; // ถ้าระบบยังจ่ายไฟให้ตู้อื่นอยู่ ให้รอไปก่อน

  // ถ้าระบบว่าง จะวนหาตู้ที่รอคิวอยู่
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (lockers[i].state != PENDING_DISPENSE && lockers[i].state != PENDING_ADMIN) continue;

    bool isAdmin = lockers[i].state == PENDING_ADMIN;
    lockers[i].state = isAdmin ? DOOR_OPEN_ADMIN : DISPENSING;
    lockers[i].stateTimer = millis();
    digitalWrite(lockers[i].espLockPin, HIGH);
    sendLockEvent(lockers[i], isAdmin, false);
    Serial.printf("[QUEUE] Now processing slot %d for %s...\n", lockers[i].slotId, isAdmin ? "admin" : "customer");
    return; // สั่งเปิดแค่ 1 ตู้แล้วจบการทำงาน เพื่อให้มันทำทีละตู้
  }
}

// ---------------------------------------------------------------------------
// Core State Machine
// ---------------------------------------------------------------------------
void runStateMachine() {
  unsigned long now = millis();

  for (int i = 0; i < NUM_SLOTS; i++) {
    switch (lockers[i].state) {

      case DISPENSING:
      case DOOR_OPEN_ADMIN:
        if (now - lockers[i].stateTimer >= LOCK_PULSE_TIMEOUT) {
          digitalWrite(lockers[i].espLockPin, LOW);
          sendLockEvent(lockers[i], lockers[i].state == DOOR_OPEN_ADMIN, true);
          lockers[i].state = IDLE;
          unfinishedSlots &= ~(1UL << i);
        }
        break;

      default:
        // PENDING_DISPENSE และ PENDING_ADMIN จะถูกจัดการใน processPendingLocks()
        break;
    }
  }
}

void lockTask(void* parameter) {
  // watchdog 5 วินาที (ค่าของ Arduino core): ถ้า task นี้ค้าง ชิปจะรีเซ็ตและตัดไฟกลอน
  esp_task_wdt_add(nullptr);

  for (;;) {
    esp_task_wdt_reset();

    xSemaphoreTake(lockersMutex, portMAX_DELAY);
    runStateMachine();
    processPendingLocks();
    bool powering = isAnyLockPowering();
    xSemaphoreGive(lockersMutex);

    if (!powering && millis() - lastLoopAlive > NETWORK_STALL_TIMEOUT) {
      Serial.println("[SYS] Network loop stalled, restarting...");
      ESP.restart();
    }

    vTaskDelay(pdMS_TO_TICKS(LOCK_TASK_INTERVAL));
  }
}

bool startLockController() {
  lockersMutex = xSemaphoreCreateMutex();
  lockEvents = xQueueCreate(LOCK_EVENT_QUEUE_LENGTH, sizeof(LockEvent));
  if (lockersMutex == nullptr || lockEvents == nullptr) return false;

  // priority สูงกว่า loop() (1) เพื่อให้ตัดไฟกลอนได้แม้งานเครือข่ายยุ่งอยู่
  return xTaskCreatePinnedToCore(lockTask, "lockTask", LOCK_TASK_STACK_SIZE, nullptr, 2, &lockTaskHandle, 1) == pdPASS;
}

// สถานะรวมของตู้ตามค่าที่ backend รู้จัก
const char* getOverallState() {
  if (!lockControllerReady) return "ERROR";

  const char* overallState = "IDLE";
  xSemaphoreTake(lockersMutex, portMAX_DELAY);
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (lockers[i].state == DISPENSING) overallState = "DOOR_OPEN_CUSTOMER";
    else if (lockers[i].state == DOOR_OPEN_ADMIN) overallState = "DOOR_OPEN_ADMIN";
  }
  xSemaphoreGive(lockersMutex);
  return overallState;
}

// ส่งผลการทำงานของกลอนไป backend ถ้าส่งไม่ได้จะเก็บไว้ส่งใหม่เมื่อต่อได้
void publishLockEvents() {
  LockEvent event;
  while (lockEvents != nullptr && xQueuePeek(lockEvents, &event, 0) == pdTRUE) {
    const char* state = event.finished ? "IDLE" : (event.isAdmin ? "DOOR_OPEN_ADMIN" : "DOOR_OPEN_CUSTOMER");
    if (!publishStatus(state, event.slotId, event.adminId, nullptr, event.commandId)) return;
    xQueueReceive(lockEvents, &event, 0);
  }
}

void publishHeartbeat() {
  ResourceMetrics metrics;
  readResourceMetrics(metrics);
  logResourceMetrics(metrics);

  JsonDocument doc;
  doc["machine_id"] = MACHINE_ID;
  doc["type"] = "HEARTBEAT";
  doc["operationalState"] = getOverallState();
  doc["ts"] = getEpochMilli();
  addTelemetry(doc);
  if (PUBLISH_RESOURCE_METRICS) addResourceMetrics(doc, metrics);

  publishDocument(doc, "Heartbeat");
}

void publishHeartbeatIfDue() {
  if (millis() - lastHeartbeat <= heartbeatInterval) return;
  lastHeartbeat = millis();
  publishHeartbeat();
}

// ---------------------------------------------------------------------------
// Remote OTA: ดาวน์โหลดผ่าน HTTPS ตรวจลายเซ็น แล้วทดลองใช้ก่อนยืนยัน
// ---------------------------------------------------------------------------
const size_t SIGNATURE_SIZE = 64;  // ECDSA P-256 แบบ r||s
const size_t PUBLIC_KEY_SIZE = 65; // จุดบน P-256 แบบไม่บีบอัด
const size_t SHA256_SIZE = 32;
const unsigned long DOWNLOAD_STALL_TIMEOUT = 15000;
// เฟิร์มแวร์ใหม่ต้องต่อ MQTT ได้ภายในเวลานี้ ไม่อย่างนั้นกลับไปใช้ตัวเดิม
const unsigned long FIRMWARE_TRIAL_TIMEOUT = 300000;

// ใบรับรอง CA ที่มากับ Arduino core
extern const uint8_t caBundleStart[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t caBundleEnd[] asm("_binary_x509_crt_bundle_end");

struct FirmwareRequest {
  bool pending;
  String url;
  String token;
  String version;
  char commandId[COMMAND_ID_SIZE];
  size_t size;
  uint8_t signature[SIGNATURE_SIZE];
};
FirmwareRequest firmwareRequest = {};

// ผลที่รอแจ้ง backend เก็บไว้จนกว่าจะส่งสำเร็จ
struct FirmwareReport {
  bool pending;
  const char* status;
  const char* error;
  char commandId[COMMAND_ID_SIZE];
};
FirmwareReport firmwareReport = {};
bool firmwareOnTrial = false;

// Arduino core ยืนยันเฟิร์มแวร์ใหม่เองตั้งแต่บูต ต้องปิดไว้เพื่อให้ยืนยันหลังต่อ MQTT ได้แล้ว
extern "C" bool verifyRollbackLater() {
  return true;
}

bool parseHex(const char* text, uint8_t* out, size_t size) {
  if (strlen(text) != size * 2) return false;
  for (size_t i = 0; i < size * 2; i++) {
    const char c = text[i];
    uint8_t value;
    if (c >= '0' && c <= '9') value = c - '0';
    else if (c >= 'a' && c <= 'f') value = c - 'a' + 10;
    else return false;
    out[i / 2] = i % 2 == 0 ? value << 4 : out[i / 2] | value;
  }
  return true;
}

bool publishFirmwareStatus(const char* commandId, const char* status, const char* error = nullptr) {
  JsonDocument doc;
  doc["machine_id"] = MACHINE_ID;
  doc["type"] = "FIRMWARE_UPDATE";
  doc["commandId"] = commandId;
  doc["updateStatus"] = status;
  if (error != nullptr) doc["errorMessage"] = error;
  doc["ts"] = getEpochMilli();
  addTelemetry(doc);
  return publishDocument(doc, "Firmware update");
}

void reportFirmwareFailure(const char* commandId, const char* error) {
  Serial.printf("[OTA] Failed: %s\n", error);
  firmwareReport = {true, "FAILED", error, ""};
  strlcpy(firmwareReport.commandId, commandId, COMMAND_ID_SIZE);
}

void savePendingFirmware(const char* commandId, const char* partition) {
  Preferences preferences;
  if (!preferences.begin("vending", false)) return;
  preferences.putString("otaCommand", commandId);
  preferences.putString("otaPartition", partition);
  preferences.end();
}

void publishFirmwareReport() {
  if (!firmwareReport.pending) return;
  if (!publishFirmwareStatus(firmwareReport.commandId, firmwareReport.status, firmwareReport.error)) return;
  firmwareReport.pending = false;
  savePendingFirmware("", "");
}

// เรียกตอนบูต: ดูว่ากำลังรันเฟิร์มแวร์ที่เพิ่งติดตั้ง หรือถูกย้อนกลับมาตัวเดิม
void readFirmwareState() {
  const esp_partition_t* running = esp_ota_get_running_partition();
  esp_ota_img_states_t state;
  firmwareOnTrial = esp_ota_get_state_partition(running, &state) == ESP_OK && state == ESP_OTA_IMG_PENDING_VERIFY;

  Preferences preferences;
  if (!preferences.begin("vending", true)) return;
  const String commandId = preferences.getString("otaCommand", "");
  const String partition = preferences.getString("otaPartition", "");
  preferences.end();
  if (commandId.length() == 0) return;

  if (strcmp(partition.c_str(), running->label) == 0) {
    firmwareReport = {true, "SUCCEEDED", nullptr, ""};
    strlcpy(firmwareReport.commandId, commandId.c_str(), COMMAND_ID_SIZE);
  } else {
    reportFirmwareFailure(commandId.c_str(), "New firmware did not work, previous version restored");
  }
}

// เรียกเมื่อต่อ MQTT สำเร็จ
void confirmFirmware() {
  if (!firmwareOnTrial || !lockControllerReady) return;
  esp_ota_mark_app_valid_cancel_rollback();
  firmwareOnTrial = false;
  Serial.println("[OTA] New firmware confirmed");
}

void rollBackFailedFirmware() {
  if (!firmwareOnTrial || millis() < FIRMWARE_TRIAL_TIMEOUT) return;
  Serial.println("[OTA] New firmware did not connect in time, rolling back");
  esp_ota_mark_app_invalid_rollback_and_reboot();
  firmwareOnTrial = false; // มาถึงตรงนี้เมื่อไม่มีตัวเดิมให้กลับ
}

bool areLocksIdle() {
  bool idle = true;
  xSemaphoreTake(lockersMutex, portMAX_DELAY);
  for (int i = 0; i < NUM_SLOTS; i++) idle = idle && lockers[i].state == IDLE;
  xSemaphoreGive(lockersMutex);
  return idle;
}

// งานประจำที่ต้องทำต่อระหว่างอัปเดต เพื่อให้ตู้ยังออนไลน์และยังเปิดช่องที่ลูกค้าจ่ายแล้วได้
void serviceMqttDuringUpdate() {
  lastLoopAlive = millis();
  client.loop();
  publishLockEvents();
  publishHeartbeatIfDue();
}

// ลายเซ็นครอบคลุมรหัสตู้และรุ่นด้วย ไฟล์ของตู้อื่นจึงติดตั้งไม่ได้แม้เซ็นด้วยกุญแจเดียวกัน
bool verifyFirmwareSignature(const uint8_t* fileHash) {
  uint8_t publicKey[PUBLIC_KEY_SIZE];
  if (!parseHex(OTA_PUBLIC_KEY, publicKey, PUBLIC_KEY_SIZE)) return false;

  char hashText[SHA256_SIZE * 2 + 1];
  for (size_t i = 0; i < SHA256_SIZE; i++) snprintf(hashText + i * 2, 3, "%02x", fileHash[i]);
  const String message = String("vending-firmware-v1\n" MACHINE_ID "\n") + firmwareRequest.version + "\n" + hashText;

  uint8_t messageHash[SHA256_SIZE];
  size_t length = 0;
  if (psa_hash_compute(PSA_ALG_SHA_256, (const uint8_t*)message.c_str(), message.length(),
                       messageHash, sizeof(messageHash), &length) != PSA_SUCCESS) return false;

  psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
  psa_set_key_type(&attributes, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
  psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_VERIFY_HASH);
  psa_set_key_algorithm(&attributes, PSA_ALG_ECDSA(PSA_ALG_SHA_256));
  psa_key_id_t key = 0;
  if (psa_import_key(&attributes, publicKey, sizeof(publicKey), &key) != PSA_SUCCESS) return false;

  const psa_status_t result = psa_verify_hash(key, PSA_ALG_ECDSA(PSA_ALG_SHA_256), messageHash, sizeof(messageHash),
                                              firmwareRequest.signature, SIGNATURE_SIZE);
  psa_destroy_key(key);
  return result == PSA_SUCCESS;
}

// เขียนลง partition ที่ไม่ได้ใช้อยู่ ยังไม่เปลี่ยนตัวที่จะบูต คืน nullptr เมื่อสำเร็จ
const char* downloadFirmware(HTTPClient& http, uint8_t* fileHash) {
  static uint8_t buffer[1024];
  psa_hash_operation_t hash = PSA_HASH_OPERATION_INIT;
  if (psa_hash_setup(&hash, PSA_ALG_SHA_256) != PSA_SUCCESS) return "SHA-256 is not available";

  auto* stream = http.getStreamPtr();
  size_t received = 0;
  unsigned long lastData = millis();
  const char* error = nullptr;

  while (received < firmwareRequest.size) {
    serviceMqttDuringUpdate();

    const int available = stream->available();
    if (available <= 0) {
      if (!stream->connected() || millis() - lastData > DOWNLOAD_STALL_TIMEOUT) {
        error = "Download was interrupted";
        break;
      }
      delay(5);
      continue;
    }

    size_t wanted = min((size_t)available, sizeof(buffer));
    wanted = min(wanted, firmwareRequest.size - received);
    const int count = stream->read(buffer, wanted);
    if (count <= 0) continue;
    lastData = millis();

    if (psa_hash_update(&hash, buffer, count) != PSA_SUCCESS || Update.write(buffer, count) != (size_t)count) {
      error = "Could not write the firmware to flash";
      break;
    }
    received += count;
  }

  size_t length = 0;
  if (error == nullptr && psa_hash_finish(&hash, fileHash, SHA256_SIZE, &length) != PSA_SUCCESS) error = "SHA-256 failed";
  psa_hash_abort(&hash);
  return error;
}

const char* installFirmware() {
  if (psa_crypto_init() != PSA_SUCCESS) return "Crypto is not available";

  WiFiClientSecure updateClient;
  updateClient.setCACertBundle(caBundleStart, caBundleEnd - caBundleStart);
  updateClient.setHandshakeTimeout(TLS_HANDSHAKE_TIMEOUT_S);

  HTTPClient http;
  http.useHTTP10(true); // ไม่รับแบบ chunked
  http.setTimeout(DOWNLOAD_STALL_TIMEOUT);
  if (!http.begin(updateClient, firmwareRequest.url)) return "Invalid firmware url";
  http.addHeader("Authorization", "Bearer " + firmwareRequest.token);

  const int status = http.GET();
  const char* error = nullptr;
  if (status < 0) error = "Could not connect to the server securely";
  else if (status != 200) error = "Server refused the firmware download";
  else if (http.getSize() != (int)firmwareRequest.size) error = "Firmware size does not match";
  else if (!Update.begin(firmwareRequest.size)) error = "Not enough space for the firmware";
  if (error != nullptr) {
    Serial.printf("[OTA] HTTP status %d\n", status);
    http.end();
    return error;
  }

  uint8_t fileHash[SHA256_SIZE];
  error = downloadFirmware(http, fileHash);
  http.end();
  if (error == nullptr && !verifyFirmwareSignature(fileHash)) error = "Firmware signature is not valid";
  if (error != nullptr) {
    Update.abort();
    return error;
  }

  savePendingFirmware(firmwareRequest.commandId, esp_ota_get_next_update_partition(nullptr)->label);
  if (!Update.end()) {
    savePendingFirmware("", "");
    return "Firmware file is not valid";
  }
  return nullptr;
}

void runFirmwareUpdate() {
  if (!firmwareRequest.pending) return;

  Serial.printf("[OTA] Updating to %s\n", firmwareRequest.version.c_str());
  publishFirmwareStatus(firmwareRequest.commandId, "DOWNLOADING");
  const char* error = installFirmware();
  if (error != nullptr) {
    reportFirmwareFailure(firmwareRequest.commandId, error);
    firmwareRequest = {};
    return;
  }

  // ช่องที่กำลังเปิดหรือรอคิวต้องเสร็จก่อนรีสตาร์ท
  while (!areLocksIdle()) {
    serviceMqttDuringUpdate();
    delay(10);
  }
  publishLockEvents();
  publishFirmwareStatus(firmwareRequest.commandId, "RESTARTING");
  Serial.println("[OTA] Installed, restarting");
  client.disconnect();
  delay(500);
  ESP.restart();
}

// ---------------------------------------------------------------------------
// MQTT Callback
// ---------------------------------------------------------------------------
void rejectCommand(const char* reason, const char* commandId = "") {
  Serial.printf("[CMD] Rejected: %s\n", reason);
  publishStatus("ERROR", 0, 0, reason, commandId);
}

bool isRepeatedCommand(const char* commandId) {
  for (int i = 0; i < RECENT_COMMAND_COUNT; i++) {
    if (strcmp(recentCommandIds[i], commandId) == 0) return true;
  }
  return false;
}

void rememberCommand(const char* commandId) {
  strlcpy(recentCommandIds[nextRecentCommand], commandId, COMMAND_ID_SIZE);
  nextRecentCommand = (nextRecentCommand + 1) % RECENT_COMMAND_COUNT;
}

// ตรวจรหัสและเวลาหมดอายุก่อนทำคำสั่งทุกชนิด
// backend รุ่นก่อนไม่ส่งสองค่านี้ จึงยังรับคำสั่งที่ไม่มีทั้งคู่ เพื่อให้อัปเดตตู้กับ backend คนละเวลาได้
bool acceptCommand(JsonDocument& doc) {
  if (doc["commandId"].isNull() && doc["expiresAt"].isNull()) {
    Serial.println("[CMD] No commandId, expiry not checked");
    return true;
  }

  const char* commandId = doc["commandId"] | "";
  const size_t length = strlen(commandId);
  if (length == 0 || length >= COMMAND_ID_SIZE || !doc["expiresAt"].is<long long>()) {
    rejectCommand("Invalid commandId or expiresAt");
    return false;
  }

  if (isRepeatedCommand(commandId)) {
    Serial.printf("[CMD] %s already received, duplicate ignored\n", commandId);
    return false;
  }

  if (getEpochMilli() >= doc["expiresAt"].as<long long>()) {
    String reason = "Command expired, not executed";
    if (doc["slot"].is<int>()) reason += " (slot " + String(doc["slot"].as<int>()) + ")";
    rejectCommand(reason.c_str(), commandId);
    return false;
  }

  rememberCommand(commandId);
  return true;
}

// backend ส่ง operationalState มาทุกครั้งเพื่อบอกว่าใครสั่งเปิด
bool parseDoorState(JsonDocument& doc, bool& isAdmin) {
  const char* doorState = doc["operationalState"] | "";
  isAdmin = (strcmp(doorState, "DOOR_OPEN_ADMIN") == 0);
  return isAdmin || strcmp(doorState, "DOOR_OPEN_CUSTOMER") == 0;
}

// ช่องที่รอคิวหรือกำลังเปิดอยู่จะไม่รับคำสั่งซ้ำ จนกว่าจะตัดไฟกลอนแล้ว
void queueSlot(int slot, bool isAdmin, int adminId, const char* commandId) {
  int index = slot - 1;

  xSemaphoreTake(lockersMutex, portMAX_DELAY);
  bool accepted = lockers[index].state == IDLE;
  if (accepted) {
    lockers[index].state = isAdmin ? PENDING_ADMIN : PENDING_DISPENSE;
    lockers[index].adminId = adminId;
    strlcpy(lockers[index].commandId, commandId, COMMAND_ID_SIZE);
    unfinishedSlots |= 1UL << index;
  }
  xSemaphoreGive(lockersMutex);

  if (accepted) Serial.printf("[CMD] Slot %d queued...\n", slot);
  else Serial.printf("[CMD] Slot %d already in progress, ignored\n", slot);

  // คนละรหัส = ลูกค้าอีกคนที่จ่ายเงินช่องเดียวกัน ต้องให้คนตรวจ ไม่ข้ามเงียบๆ
  if (!accepted && !isAdmin && commandId[0] != '\0') {
    String reason = "Slot " + String(slot) + " was already opening, check the second order";
    rejectCommand(reason.c_str(), commandId);
  }
}

void handleOpenDoorCommand(JsonDocument& doc) {
  const int slot = doc["slot"] | 0;
  if (slot < 1 || slot > NUM_SLOTS) {
    rejectCommand("Invalid slot number", doc["commandId"] | "");
    return;
  }

  bool isAdmin;
  if (!parseDoorState(doc, isAdmin)) {
    rejectCommand("Invalid operationalState", doc["commandId"] | "");
    return;
  }

  queueSlot(slot, isAdmin, doc["adminId"] | 0, doc["commandId"] | "");
}

void handleOpenDoorsCommand(JsonDocument& doc) {
  JsonArray slots = doc["slots"];
  if (slots.isNull() || slots.size() == 0) {
    rejectCommand("Invalid slots array", doc["commandId"] | "");
    return;
  }

  // ตรวจให้ครบก่อน ถ้ามีช่องผิดแม้ช่องเดียวจะไม่เปิดเลย
  for (JsonVariant value : slots) {
    const int slot = value | 0;
    if (slot < 1 || slot > NUM_SLOTS) {
      rejectCommand("Invalid slot number", doc["commandId"] | "");
      return;
    }
  }

  bool isAdmin;
  if (!parseDoorState(doc, isAdmin)) {
    rejectCommand("Invalid operationalState", doc["commandId"] | "");
    return;
  }

  for (JsonVariant value : slots) queueSlot(value.as<int>(), isAdmin, doc["adminId"] | 0, doc["commandId"] | "");
}

// แค่จดคำขอไว้ loop() เป็นคนทำ เพราะระหว่างดาวน์โหลดต้องเรียก client.loop() ซึ่งเรียกจากใน callback ไม่ได้
void handleUpdateFirmwareCommand(JsonDocument& doc) {
  const char* commandId = doc["commandId"] | "";
  if (commandId[0] == '\0') {
    rejectCommand("Firmware update needs a commandId");
    return;
  }
  if (firmwareRequest.pending) {
    publishFirmwareStatus(commandId, "FAILED", "Another firmware update is running");
    return;
  }
  if (strlen(OTA_PUBLIC_KEY) == 0) {
    publishFirmwareStatus(commandId, "FAILED", "OTA_PUBLIC_KEY is not set on this machine");
    return;
  }

  FirmwareRequest request = {};
  request.url = doc["url"] | "";
  request.token = doc["token"] | "";
  request.version = doc["version"] | "";
  request.size = doc["size"] | 0;
  strlcpy(request.commandId, commandId, COMMAND_ID_SIZE);
  if (strncmp(request.url.c_str(), "https://", 8) != 0 || request.token.length() == 0 || request.version.length() == 0
      || request.size == 0 || !parseHex(doc["signature"] | "", request.signature, SIGNATURE_SIZE)) {
    publishFirmwareStatus(commandId, "FAILED", "Invalid firmware command");
    return;
  }
  request.pending = true;
  firmwareRequest = request;
}

void callback(char* topic, byte* payload, unsigned int length) {
  if (strcmp(topic, cmd_topic.c_str()) != 0) return;

  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) {
    rejectCommand("Invalid JSON command");
    return;
  }

  if (!lockControllerReady) {
    rejectCommand("Lock controller is not running", doc["commandId"] | "");
    return;
  }

  if (!acceptCommand(doc)) return;

  const char* action = doc["action"] | "";

  if (strcmp(action, "open_door") == 0) {
    handleOpenDoorCommand(doc);
  }
  else if (strcmp(action, "open_doors") == 0) {
    handleOpenDoorsCommand(doc);
  }
  else if (strcmp(action, "update_firmware") == 0) {
    handleUpdateFirmwareCommand(doc);
  }
  else {
    rejectCommand("Unsupported action", doc["commandId"] | "");
  }
}

// ---------------------------------------------------------------------------
// Setup & Network
// ---------------------------------------------------------------------------
bool validateConfig() {
  bool valid = true;

  if (String(MACHINE_ID).toInt() < 1) {
    Serial.println("[CONFIG] MACHINE_ID must be a positive number");
    valid = false;
  }
  if (strlen(ssid) == 0) {
    Serial.println("[CONFIG] WIFI_SSID is empty");
    valid = false;
  }
  if (strlen(mqtt_server) == 0 || mqtt_port < 1 || mqtt_port > 65535) {
    Serial.println("[CONFIG] MQTT_SERVER or MQTT_PORT is invalid");
    valid = false;
  }
  return valid;
}

void updateRestartCount() {
  Preferences preferences;
  if (!preferences.begin("vending", false)) {
    Serial.println("[SYS] NVS is not available, restart count not saved");
    return;
  }
  restartCount = preferences.getInt("restartCount", 0) + 1;
  preferences.putInt("restartCount", restartCount);
  preferences.end();
}

void readInterruptedSlots() {
  if (unfinishedMagic == UNFINISHED_MAGIC) interruptedSlots = unfinishedSlots & ((1UL << NUM_SLOTS) - 1);
  unfinishedMagic = UNFINISHED_MAGIC;
  unfinishedSlots = 0;
}

// แจ้งช่องที่ค้างจากการรีสตาร์ท ให้คนไปตรวจ ไม่เปิดซ้ำเองเพราะไม่รู้ว่าเปิดไปแล้วหรือยัง
void publishInterruptedSlots() {
  if (interruptedSlots == 0) return;

  String message = "Restarted before finishing slot";
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (interruptedSlots & (1UL << i)) message += " " + String(lockers[i].slotId);
  }
  if (publishStatus("ERROR", 0, 0, message.c_str())) interruptedSlots = 0;
}

const size_t MIN_OTA_PASSWORD_LENGTH = 8;

// เริ่มครั้งเดียวหลังต่อ WiFi ได้ครั้งแรก
void startNetworkServices() {
  configTime(7 * 3600, 0, "pool.ntp.org", "time.nist.gov");

  // --- ตั้งค่า Local OTA (ArduinoOTA) ---
  if (strlen(OTA_PASSWORD) < MIN_OTA_PASSWORD_LENGTH) {
    Serial.printf("[OTA] LAN update is off: set OTA_PASSWORD in secrets.h (at least %u characters)\n", (unsigned)MIN_OTA_PASSWORD_LENGTH);
    return;
  }
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.setHostname(("Locker-" + String(MACHINE_ID)).c_str());

  ArduinoOTA.onStart([]() {
    String type;
    if (ArduinoOTA.getCommand() == U_FLASH) type = "sketch";
    else type = "filesystem";
    Serial.println("Start updating " + type);
  });
  ArduinoOTA.onEnd([]() { Serial.println("\nEnd"); });
  ArduinoOTA.onProgress([](unsigned int progress, unsigned int total) {
    lastLoopAlive = millis();
    Serial.printf("Progress: %u%%\r", (progress / (total / 100)));
  });
  ArduinoOTA.onError([](ota_error_t error) {
    Serial.printf("Error[%u]: ", error);
  });
  ArduinoOTA.begin();
  lanUpdateEnabled = true;
  Serial.println("Ready for Local OTA");
}

bool maintainWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!networkServicesStarted) {
      Serial.println("WiFi connected");
      startNetworkServices();
      networkServicesStarted = true;
    }
    return true;
  }

  unsigned long now = millis();
  if (lastWifiAttempt == 0 || now - lastWifiAttempt >= WIFI_RETRY_INTERVAL) {
    Serial.println("Connecting to WiFi");
    lastWifiAttempt = now;
    WiFi.disconnect();
    WiFi.begin(ssid, password);
  }
  return false;
}

bool connectMqtt() {
  JsonDocument lwtDoc;
  lwtDoc["machine_id"] = MACHINE_ID;
  lwtDoc["type"] = "LWT";
  lwtDoc["connectionStatus"] = "OFFLINE";
  lwtDoc["errorMessage"] = "LWT: Hardware disconnected unexpectedly";
  addTelemetry(lwtDoc);
  char lwtBuffer[512];
  serializeJson(lwtDoc, lwtBuffer, sizeof(lwtBuffer));

  // clean session: broker ไม่เก็บคำสั่งไว้ส่งย้อนหลังตอนตู้กลับมาออนไลน์
  String clientId = "esp32-vending-" + String(MACHINE_ID);
  if (!client.connect(clientId.c_str(), mqtt_user, mqtt_pass, status_topic.c_str(), 1, true, lwtBuffer, true)) return false;

  if (!client.subscribe(cmd_topic.c_str(), 1)) {
    client.disconnect();
    return false;
  }

  if (lockControllerReady) publishStatus(getOverallState());
  else publishStatus("ERROR", 0, 0, "Lock controller failed to start");
  publishInterruptedSlots();
  return true;
}

void maintainMqtt() {
  if (client.connected()) return;

  // ไม่มีเวลาก็ตรวจคำสั่งหมดอายุไม่ได้ ให้ตู้ออฟไลน์ไว้ก่อน backend จะไม่รับคำสั่งซื้อ
  if (!isClockReady()) {
    static unsigned long lastClockLog = 0;
    if (lastClockLog == 0 || millis() - lastClockLog >= WIFI_RETRY_INTERVAL) {
      lastClockLog = millis();
      Serial.println("[SYS] Waiting for NTP time before connecting to MQTT");
    }
    return;
  }

  if (millis() - lastMqttAttempt < mqttRetryDelay) return;

  if (connectMqtt()) {
    Serial.println("[MQTT] Connected");
    mqttRetryDelay = 0;
    confirmFirmware();
  } else {
    mqttRetryDelay = constrain(mqttRetryDelay * 2, MQTT_RETRY_MIN, MQTT_RETRY_MAX);
    Serial.printf("[MQTT] Connect failed, state=%d, retry in %lu s\n", client.state(), mqttRetryDelay / 1000);
  }
  lastMqttAttempt = millis();
}

void setup() {
  // ปิดกลอนทุกช่องก่อนทำอย่างอื่น
  for (int i = 0; i < NUM_SLOTS; i++) {
    pinMode(lockers[i].espLockPin, OUTPUT);
    digitalWrite(lockers[i].espLockPin, LOW);
  }

  Serial.begin(115200);
  updateRestartCount();
  readInterruptedSlots();
  readFirmwareState();
  Serial.println(FIRMWARE_INFO);
  Serial.printf("[SYS] Firmware %s, machine %s, restart %d, reset reason %d\n",
                FIRMWARE_VERSION, MACHINE_ID, restartCount, (int)esp_reset_reason());

  lastLoopAlive = millis();
  lockControllerReady = startLockController();
  if (!lockControllerReady) Serial.println("[SYS] Lock controller failed to start");

  configValid = validateConfig();
  if (!configValid) return;

  WiFi.mode(WIFI_STA);

  espClient.setInsecure();
  espClient.setHandshakeTimeout(TLS_HANDSHAKE_TIMEOUT_S);
  client.setServer(mqtt_server, mqtt_port);
  client.setCallback(callback);
  if (!client.setBufferSize(MQTT_BUFFER_SIZE)) Serial.println("[MQTT] Not enough memory for buffer");
}

void loop() {
  lastLoopAlive = millis();

  if (configValid && maintainWifi()) {
    maintainMqtt();
    client.loop();
    if (lanUpdateEnabled) ArduinoOTA.handle();
    publishLockEvents();
    publishFirmwareReport();
    runFirmwareUpdate();
  }

  publishHeartbeatIfDue();
  rollBackFailedFirmware();

  delay(10); // คืนเวลาให้ idle task เพื่อให้ค่า CPU มีความหมาย
}
