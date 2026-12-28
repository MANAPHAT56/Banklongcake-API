// จำลอง 2 partition และ rollback ของ bootloader เก็บสถานะใน /tmp/ota ("<ตัวที่บูต> <pending>")
#pragma once
#include "Arduino.h"
#define ESP_OK 0
struct esp_partition_t { char label[17]; };
enum esp_ota_img_states_t { ESP_OTA_IMG_PENDING_VERIFY = 1, ESP_OTA_IMG_VALID = 2 };
inline int simPartition = 0;
inline bool simPending = false;
inline void simSaveOta(int partition, bool pending) { std::ofstream("/tmp/ota") << partition << ' ' << pending; }
inline void simLoadOta() { std::ifstream("/tmp/ota") >> simPartition >> simPending; }
inline const esp_partition_t* simLabel(int i) { static esp_partition_t p[2] = {{"app0"}, {"app1"}}; return &p[i]; }
inline const esp_partition_t* esp_ota_get_running_partition() { return simLabel(simPartition); }
inline const esp_partition_t* esp_ota_get_next_update_partition(const esp_partition_t*) { return simLabel(!simPartition); }
inline int esp_ota_get_state_partition(const esp_partition_t*, esp_ota_img_states_t* s) { *s = simPending ? ESP_OTA_IMG_PENDING_VERIFY : ESP_OTA_IMG_VALID; return ESP_OK; }
inline int esp_ota_mark_app_valid_cancel_rollback() { simPending = false; simSaveOta(simPartition, false); return ESP_OK; }
inline int esp_ota_mark_app_invalid_rollback_and_reboot() { ESP.restart(); return ESP_OK; } // รีสตาร์ทขณะ pending = ย้อนกลับ
