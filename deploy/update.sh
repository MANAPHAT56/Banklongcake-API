#!/usr/bin/env bash
# เปิดหรืออัปเดตระบบ: ตรวจค่า สำรองฐานข้อมูล build แล้วรอจนพร้อม GitHub Actions เรียกไฟล์นี้
. "$(dirname "$0")/lib.sh"

lock
echo "== ตรวจค่าตั้ง"
[ -f "$ENV_FILE" ] || die "ไม่พบ $ENV_FILE ให้รัน bash deploy/setup.sh ก่อน"
missing=()
for name in MYSQL_ROOT_PASSWORD MYSQL_USER MYSQL_PASSWORD JWT_SECRET JWT_REFRESH_SECRET CUSTOMER_WEB_URL CORS_ORIGIN \
            STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET MQTT_CLIENT_ID MQTT_PASSWORD MQTT_DEVICE_PASSWORD; do
  [ -n "$(env_value "$name")" ] || missing+=("$name")
done
[ ${#missing[@]} = 0 ] || die "ยังไม่ได้ใส่ค่าใน $ENV_FILE: ${missing[*]}"
[[ "$(env_value MQTT_DEVICE_PASSWORD)" =~ ^[A-Za-z0-9_-]{16,}$ ]] \
  || die "MQTT_DEVICE_PASSWORD ต้องยาวอย่างน้อย 16 ตัว ใช้ได้เฉพาะ A-Z a-z 0-9 _ -"
for file in origin.pem origin.key; do
  [ -s "$CERT_DIR/$file" ] || die "ไม่พบใบรับรอง $CERT_DIR/$file"
done
[ "$(openssl x509 -in "$CERT_DIR/origin.pem" -noout -pubkey)" = "$(openssl pkey -in "$CERT_DIR/origin.key" -pubout)" ] \
  || die "origin.pem กับ origin.key ไม่ใช่คู่เดียวกัน"

echo "== ตั้งค่า MQTT"
printf 'backend:%s\nmachine:%s\n' "$(env_value MQTT_PASSWORD)" "$(env_value MQTT_DEVICE_PASSWORD)" \
  | docker run --rm -i --network none eclipse-mosquitto:2 sh -c 'umask 077; cat > /tmp/p && mosquitto_passwd -U /tmp/p >&2 && cat /tmp/p' > "$MOSQUITTO_DIR/passwd.new"
[ "$(grep -c ':\$' "$MOSQUITTO_DIR/passwd.new")" = 2 ] || die "สร้างไฟล์รหัสผ่าน MQTT ไม่สำเร็จ"
mv "$MOSQUITTO_DIR/passwd.new" "$MOSQUITTO_DIR/passwd"
cp "$ROOT/docker/mosquitto/production/mosquitto.conf" "$ROOT/docker/mosquitto/production/acl" "$MOSQUITTO_DIR/"
chown -R 1883:1883 "$MOSQUITTO_DIR" # ผู้ใช้ mosquitto ใน container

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
compose kill -s HUP mosquitto 2>/dev/null # อ่านรหัสผ่านและ acl ใหม่โดยตู้ที่ต่ออยู่ไม่หลุด
docker image prune -f >/dev/null

echo "== ตรวจผล"
curl -fsSk --retry 5 --retry-all-errors --max-time 10 --resolve "$API_HOST:443:127.0.0.1" "https://$API_HOST/api/health" >/dev/null \
  || die "https://$API_HOST ในเครื่องนี้ไม่ตอบ"
echo "API ตอบแล้ว"
openssl s_client -connect 127.0.0.1:8883 -CAfile "$MOSQUITTO_DIR/server.crt" -verify_return_error </dev/null >/dev/null 2>&1 \
  || die "MQTT port 8883 ไม่ตอบ ดู: docker logs vending-prod-mosquitto"
for _ in $(seq 15); do
  # grep -c อ่านจนจบ ถ้าใช้ -q แล้ว pipefail จะถือว่า logs ล้มเหลว
  if compose logs backend 2>/dev/null | grep -c 'mqtt\.connected' >/dev/null; then echo "MQTT เชื่อมต่อแล้ว"; exit 0; fi
  sleep 2
done
die "backend ต่อ MQTT ไม่ได้ ดู: docker logs vending-prod-backend"
