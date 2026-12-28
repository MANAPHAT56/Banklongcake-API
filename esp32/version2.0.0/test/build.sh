#!/bin/sh
# รันใน container: คอมไพล์ .ino ตัวจริงคู่กับ API จำลอง
# /fw = version2.0.0, /libs = Arduino libraries, /out = ปลายทาง
set -e
build() { g++ -std=c++17 -O1 -Wall -Wextra -Wno-unused-parameter -fmax-errors=20 -DSKETCH="\"$1\"" -DPUBLISH_RESOURCE_METRICS="$2" \
  -DARDUINOJSON_ENABLE_ARDUINO_STRING=1 -I/fw/test/sim -I/libs/PubSubClient/src -I/libs/ArduinoJson/src \
  /fw/test/sim/main.cpp /libs/PubSubClient/src/PubSubClient.cpp -pthread -o "$3"; }
SRC=/fw/arduimo-test2/arduimo-test2.ino
# run.mjs ใช้ตู้หมายเลข 5 ไม่ว่าเฟิร์มแวร์จะตั้งไว้เป็นเลขใด
mkdir -p /tmp/v && sed 's/#define MACHINE_ID "[0-9]*"/#define MACHINE_ID "5"/' $SRC > /tmp/v/sketch.ino
sed 's/NETWORK_STALL_TIMEOUT = 120000/NETWORK_STALL_TIMEOUT = 5000/;s/FIRMWARE_TRIAL_TIMEOUT = 300000/FIRMWARE_TRIAL_TIMEOUT = 8000/' /tmp/v/sketch.ino > /tmp/v/fast-stall.ino
build /tmp/v/sketch.ino false /out/firmware &
A=$!
build /tmp/v/fast-stall.ino true /out/firmware-metrics
wait $A
