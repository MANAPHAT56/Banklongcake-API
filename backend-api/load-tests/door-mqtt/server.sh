#!/usr/bin/env bash
# รัน load test บนเซิร์ฟเวอร์ production ตู้ละ container ไม่เริ่มเองเมื่อเครื่องเปิดใหม่ ดู README.md
. "$(dirname "${BASH_SOURCE[0]}")/../../../deploy/lib.sh"

PREFIX=door-load-test
DIR="$ROOT/backend-api/load-tests/door-mqtt"
APP=/app/load-tests/door-mqtt
USAGE="ใช้: bash server.sh start <MACHINE_ID:ช่อง>... | stop | status | logs <MACHINE_ID> | cleanup"
# image ของ backend มี node และ mqtt อยู่แล้ว ล้าง label เพื่อไม่ให้ compose นับเป็น container ของ backend
OPTIONS=(--user 0 --cap-drop ALL --memory 128m --label com.docker.compose.project= --label com.docker.compose.service=
         -v "$DIR:$APP:ro" -v "$DIR/logs:$APP/logs")

running() { docker ps -q --filter "name=^/$PREFIX"; }
is_running() { [ "$(docker inspect -f '{{.State.Running}}' "$PREFIX-$1" 2>/dev/null)" = true ]; }
tool() { docker run --rm --network none "${OPTIONS[@]}" vending-prod-backend node "$APP/index.js" "$@"; }

mkdir -p "$DIR/logs"
case "${1:-}" in
  start)
    shift
    [ $# -gt 0 ] || die "$USAGE"
    # ตรวจให้ครบก่อน จะได้ไม่เริ่มไปแล้วบางตู้
    for target in "$@"; do
      [[ "$target" =~ ^[1-9][0-9]{0,8}:([1-9]|1[0-2])$ ]] || die "$target ไม่ถูกต้อง $USAGE"
    done
    [ "$(printf '%s\n' "${@%%:*}" | sort -u | wc -l)" = $# ] || die "ใส่ตู้เดียวกันซ้ำ"
    [ -z "$(running)" ] || die "กำลังทดสอบอยู่แล้ว ใช้ status หรือ stop"
    LOADTEST_MQTT_PASSWORD="$(env_value MQTT_PASSWORD)"; export LOADTEST_MQTT_PASSWORD
    for target in "$@"; do
      id="${target%%:*}"
      docker rm "$PREFIX-$id" >/dev/null 2>&1 || true
      docker run -d --name "$PREFIX-$id" --restart no --network vending-prod_default --log-opt max-size=10m "${OPTIONS[@]}" \
        -e LOADTEST_MQTT_URL=mqtt://mosquitto:1883 -e LOADTEST_MQTT_USERNAME=backend -e LOADTEST_MQTT_PASSWORD \
        -e LOADTEST_MACHINE_ID="$id" -e LOADTEST_SLOT="${target##*:}" \
        vending-prod-backend node "$APP/index.js" start --confirm-machine "$id" >/dev/null
    done
    echo "รอ heartbeat จากตู้ ไม่เกิน 1 นาที"
    failed=()
    for target in "$@"; do
      id="${target%%:*}"
      while is_running "$id" && ! docker logs "$PREFIX-$id" 2>&1 | grep -q ' started '; do sleep 1; done
      if is_running "$id"; then echo "ตู้ $id: เริ่มแล้ว"; else failed+=("$id"); docker logs "$PREFIX-$id" 2>&1 | tail -4; fi
    done
    [ -z "$(running)" ] || echo "ปิดหน้าต่างนี้ได้ หยุดทุกตู้ด้วย: bash $DIR/server.sh stop"
    [ ${#failed[@]} = 0 ] || die "ไม่ได้เริ่มตู้ ${failed[*]}"
    ;;
  stop)
    ids="$(running)"
    [ -n "$ids" ] || die "ไม่มีการทดสอบที่กำลังทำงาน"
    docker stop -t 10 $ids >/dev/null
    echo "หยุดทุกตู้แล้ว"
    tool status
    ;;
  status) tool status ;;
  logs) [ $# = 2 ] || die "$USAGE"; docker logs -f "$PREFIX-$2" ;;
  cleanup)
    [ -z "$(running)" ] || die "กำลังทดสอบอยู่ ใช้ stop ก่อน"
    docker ps -aq --filter "name=^/$PREFIX" | xargs -r docker rm >/dev/null
    tool cleanup
    ;;
  *) die "$USAGE" ;;
esac
