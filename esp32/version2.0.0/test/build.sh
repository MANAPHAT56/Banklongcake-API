#!/bin/sh
# รันใน container: คอมไพล์ .ino ตัวจริงคู่กับ API จำลอง
# /fw = version2.0.0, /libs = Arduino libraries, /out = ปลายทาง
set -e
build() { g++ -std=c++17 -O1 -Wall -Wextra -Wno-unused-parameter -fmax-errors=20 -DSKETCH="\"$1\"" -DPUBLISH_RESOURCE_METRICS="$2" \
  -DARDUINOJSON_ENABLE_ARDUINO_STRING=1 -I/fw/test/sim -I/libs/PubSubClient/src -I/libs/ArduinoJson/src \
  /fw/test/sim/main.cpp /libs/PubSubClient/src/PubSubClient.cpp -pthread -o "$3"; }
SRC=/fw/arduimo-test2/arduimo-test2.ino
mkdir -p /tmp/v && sed 's/NETWORK_STALL_TIMEOUT = 120000/NETWORK_STALL_TIMEOUT = 5000/' $SRC > /tmp/v/fast-stall.ino
build $SRC false /out/firmware &
A=$!
build /tmp/v/fast-stall.ino true /out/firmware-metrics
wait $A
