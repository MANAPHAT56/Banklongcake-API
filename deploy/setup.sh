#!/usr/bin/env bash
# เตรียม Ubuntu 24.04 เครื่องใหม่ รันซ้ำได้: bash deploy/setup.sh
. "$(dirname "$0")/lib.sh"

echo "== Docker"
export DEBIAN_FRONTEND=noninteractive
if ! docker compose version >/dev/null 2>&1 || ! docker buildx version >/dev/null 2>&1; then
  # เครื่องใหม่มักกำลังอัปเดตตัวเองอยู่ จึงรอ lock ของ apt
  apt-get -o DPkg::Lock::Timeout=300 update -q
  apt-get -o DPkg::Lock::Timeout=300 install -yq docker.io docker-compose-v2 docker-buildx cron openssl curl
fi
systemctl enable --now docker cron

echo "== Swap"
# ใช้ชื่อของเราเอง เพราะบางผู้ให้บริการมี /swapfile ที่ใช้ไม่ได้ติดมากับเครื่อง
swap=/swapfile-cakebin
if [ -z "$(swapon --show --noheadings)" ]; then
  if ! swapon "$swap" 2>/dev/null; then
    rm -f "$swap"
    dd if=/dev/zero of="$swap" bs=1M count=2048 status=none
    mkswap "$swap" >/dev/null
    swapon "$swap"
  fi
  grep -q "^$swap " /etc/fstab || echo "$swap none swap sw 0 0" >> /etc/fstab
fi

echo "== สำรองข้อมูลทุกวัน 03:30 UTC (10:30 เวลาไทย)"
mkdir -p "$CERT_DIR" "$BACKUP_DIR"
printf 'SHELL=/bin/bash\nPATH=/usr/sbin:/usr/bin:/sbin:/bin\n30 3 * * * root bash %q >> /var/log/cakebin-backup.log 2>&1\n' "$ROOT/deploy/backup.sh" > /etc/cron.d/cakebin-backup
chmod 644 /etc/cron.d/cakebin-backup

echo "== ใบรับรอง MQTT"
# ออกเองได้ เพราะมีแค่ตู้ของเราที่ต่อเข้ามา server.crt ใช้ฝังในเฟิร์มแวร์เพื่อตรวจ broker ได้
if [ ! -s "$MOSQUITTO_DIR/server.crt" ]; then
  mkdir -p "$MOSQUITTO_DIR"
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=$MQTT_HOST" -addext "subjectAltName=DNS:$MQTT_HOST" \
    -keyout "$MOSQUITTO_DIR/server.key" -out "$MOSQUITTO_DIR/server.crt" 2>/dev/null
fi

echo "== ค่าตั้ง"
[ -f "$ENV_FILE" ] || cp "$ROOT/deploy/env.template" "$ENV_FILE"
for name in MYSQL_ROOT_PASSWORD MYSQL_PASSWORD JWT_SECRET JWT_REFRESH_SECRET MQTT_PASSWORD; do
  [ -n "$(env_value "$name")" ] && continue
  sed -i "/^$name=/d" "$ENV_FILE"
  echo "$name=$(openssl rand -hex 32)" >> "$ENV_FILE"
  echo "สุ่ม $name แล้ว"
done

cat <<EOF

เตรียมเครื่องเสร็จแล้ว ถ้าไม่ได้ใช้ GitHub Actions เหลือ:
  1. ใส่ค่า Stripe และ MQTT_DEVICE_PASSWORD:  nano $ENV_FILE
  2. วางใบรับรอง Cloudflare Origin ที่:        $CERT_DIR/origin.pem และ $CERT_DIR/origin.key
  3. เปิดระบบ:                                bash $ROOT/deploy/update.sh
EOF
