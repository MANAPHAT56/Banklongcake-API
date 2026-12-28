#!/usr/bin/env bash
# รัน load test บนเซิร์ฟเวอร์ production ใน container แยก ไม่เริ่มเองเมื่อเครื่องเปิดใหม่ ดู README.md
. "$(dirname "${BASH_SOURCE[0]}")/../../../deploy/lib.sh"

NAME=door-load-test
DIR="$ROOT/backend-api/load-tests/door-mqtt"
APP=/app/load-tests/door-mqtt
# image ของ backend มี node และ mqtt อยู่แล้ว ล้าง label เพื่อไม่ให้ compose นับเป็น container ของ backend
OPTIONS=(--user 0 --cap-drop ALL --memory 128m --label com.docker.compose.project= --label com.docker.compose.service=
         -v "$DIR:$APP:ro" -v "$DIR/logs:$APP/logs")

running() { [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ]; }
tool() { docker run --rm --network none "${OPTIONS[@]}" vending-prod-backend node "$APP/index.js" "$@"; }

mkdir -p "$DIR/logs"
case "${1:-}" in
  start)
    [ $# = 3 ] || die "ใช้: bash server.sh start <MACHINE_ID> <ช่อง>"
    if running; then die "กำลังทดสอบอยู่แล้ว ใช้ status หรือ stop"; fi
    docker rm "$NAME" >/dev/null 2>&1 || true
    LOADTEST_MQTT_PASSWORD="$(env_value MQTT_PASSWORD)"; export LOADTEST_MQTT_PASSWORD
    docker run -d --name "$NAME" --restart no --network vending-prod_default --log-opt max-size=10m "${OPTIONS[@]}" \
      -e LOADTEST_MQTT_URL=mqtt://mosquitto:1883 -e LOADTEST_MQTT_USERNAME=backend -e LOADTEST_MQTT_PASSWORD \
      -e LOADTEST_MACHINE_ID="$2" -e LOADTEST_SLOT="$3" \
      vending-prod-backend node "$APP/index.js" start --confirm-machine "$2" >/dev/null
    echo "รอ heartbeat จากตู้ ไม่เกิน 1 นาที"
    while running && ! docker logs "$NAME" 2>&1 | grep -q ' started '; do sleep 1; done
    docker logs "$NAME" 2>&1
    running || die "การทดสอบไม่ได้เริ่ม"
    echo "เริ่มแล้ว ปิดหน้าต่างนี้ได้ หยุดด้วย: bash $DIR/server.sh stop"
    ;;
  stop)
    running || die "ไม่มีการทดสอบที่กำลังทำงาน"
    docker stop -t 10 "$NAME" >/dev/null
    echo "หยุดแล้ว"
    tool status
    ;;
  status) if running; then docker exec "$NAME" node "$APP/index.js" status; else tool status; fi ;;
  logs) docker logs -f "$NAME" ;;
  cleanup)
    if running; then die "กำลังทดสอบอยู่ ใช้ stop ก่อน"; fi
    docker rm "$NAME" >/dev/null 2>&1 || true
    tool cleanup
    ;;
  *) die "ใช้: bash server.sh <start|stop|status|logs|cleanup>" ;;
esac
