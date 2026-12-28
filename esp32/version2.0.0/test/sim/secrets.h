#pragma once
#include <cstdlib>
inline const char* simEnv(const char* name) { const char* v = getenv(name); return v ? v : ""; }
const char* WIFI_SSID = "simulated";
const char* WIFI_PASSWORD = "";
const char* MQTT_SERVER = simEnv("MQTT_SERVER");
const int MQTT_PORT = 1883;
const char* MQTT_USER = simEnv("MQTT_USER");
const char* MQTT_PASS = simEnv("MQTT_PASS");
const char* OTA_PASSWORD = simEnv("OTA_PASSWORD");
const char* OTA_PUBLIC_KEY = simEnv("OTA_PUBLIC_KEY");
