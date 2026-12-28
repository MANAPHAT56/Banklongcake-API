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
if [ -z "$(swapon --show --noheadings)" ]; then
  [ -f /swapfile ] || { fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile; }
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== สำรองข้อมูลทุกวัน 03:30 UTC (10:30 เวลาไทย)"
mkdir -p "$CERT_DIR" "$BACKUP_DIR"
printf 'SHELL=/bin/bash\nPATH=/usr/sbin:/usr/bin:/sbin:/bin\n30 3 * * * root bash %q >> /var/log/cakebin-backup.log 2>&1\n' "$ROOT/deploy/backup.sh" > /etc/cron.d/cakebin-backup
chmod 644 /etc/cron.d/cakebin-backup

echo "== ค่าตั้ง"
if [ ! -f "$ENV_FILE" ]; then
  secret() { openssl rand -hex 32; }
  sed -e "s/^MYSQL_ROOT_PASSWORD=.*/&$(secret)/" -e "s/^MYSQL_PASSWORD=.*/&$(secret)/" \
      -e "s/^JWT_SECRET=.*/&$(secret)/" -e "s/^JWT_REFRESH_SECRET=.*/&$(secret)/" \
      "$ROOT/deploy/env.template" > "$ENV_FILE"
  echo "สร้าง $ENV_FILE พร้อมรหัสฐานข้อมูลและ JWT แบบสุ่มแล้ว"
fi

cat <<EOF

เตรียมเครื่องเสร็จแล้ว เหลือ:
  1. ใส่ค่า Stripe และ MQTT:            nano $ENV_FILE
  2. วางใบรับรอง Cloudflare Origin ที่:  $CERT_DIR/origin.pem และ $CERT_DIR/origin.key
  3. เปิดระบบ:                          bash $ROOT/deploy/update.sh
EOF
