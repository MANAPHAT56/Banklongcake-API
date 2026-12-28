#!/usr/bin/env bash
# เปิดหรืออัปเดตระบบ: ตรวจค่า สำรองฐานข้อมูล build แล้วรอจนพร้อม GitHub Actions เรียกไฟล์นี้
. "$(dirname "$0")/lib.sh"

lock
echo "== ตรวจค่าตั้ง"
[ -f "$ENV_FILE" ] || die "ไม่พบ $ENV_FILE ให้รัน bash deploy/setup.sh ก่อน"
missing=()
for name in MYSQL_ROOT_PASSWORD MYSQL_USER MYSQL_PASSWORD JWT_SECRET JWT_REFRESH_SECRET CUSTOMER_WEB_URL CORS_ORIGIN \
            STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET MQTT_BROKER_URL MQTT_CLIENT_ID MQTT_USERNAME MQTT_PASSWORD; do
  [ -n "$(env_value "$name")" ] || missing+=("$name")
done
[ ${#missing[@]} = 0 ] || die "ยังไม่ได้ใส่ค่าใน $ENV_FILE: ${missing[*]}"
for file in origin.pem origin.key; do
  [ -s "$CERT_DIR/$file" ] || die "ไม่พบใบรับรอง $CERT_DIR/$file"
done
[ "$(openssl x509 -in "$CERT_DIR/origin.pem" -noout -pubkey)" = "$(openssl pkey -in "$CERT_DIR/origin.key" -pubout)" ] \
  || die "origin.pem กับ origin.key ไม่ใช่คู่เดียวกัน"

echo "== สำรองฐานข้อมูล"
if [ -n "$(compose ps -q --status running mysql)" ]; then
  bash "$ROOT/deploy/backup.sh"
else
  echo "ฐานข้อมูลยังไม่ทำงาน ข้าม"
fi

echo "== Build และเปิดระบบ"
compose build backend
if ! compose up -d --remove-orphans --wait --wait-timeout 300; then
  compose ps
  compose logs --tail 40 backend
  die "เปิดระบบไม่สำเร็จ ดูข้อความด้านบน"
fi
compose exec -T nginx nginx -t -q
compose exec -T nginx nginx -s reload
docker image prune -f >/dev/null

echo "== ตรวจผล"
curl -fsSk --retry 5 --retry-all-errors --max-time 10 --resolve "$API_HOST:443:127.0.0.1" "https://$API_HOST/api/health" >/dev/null \
  || die "https://$API_HOST ในเครื่องนี้ไม่ตอบ"
echo "API ตอบแล้ว"
for _ in $(seq 15); do
  if compose logs backend 2>/dev/null | grep -q 'mqtt\.connected'; then echo "MQTT เชื่อมต่อแล้ว"; exit 0; fi
  sleep 2
done
echo "คำเตือน: ยังไม่เชื่อมต่อ MQTT ตู้จะรับคำสั่งไม่ได้ ตรวจค่า MQTT_* แล้วดู: docker logs vending-prod-backend" >&2
