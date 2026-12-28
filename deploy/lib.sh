# ใช้ร่วมกันทุกสคริปต์: source จากไฟล์อื่น ไม่ได้รันเอง
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env.production"
CERT_DIR=/etc/cakebin/certs
MOSQUITTO_DIR=/etc/cakebin/mosquitto
BACKUP_DIR=/var/backups/cakebin
API_HOST=api.banklongcake.co
MQTT_HOST=mqtt.banklongcake.co

die() { echo "ผิดพลาด: $*" >&2; exit 1; }
compose() { docker compose --project-directory "$ROOT" -f "$ROOT/docker-compose.production.yml" --env-file "$ENV_FILE" "$@"; }
env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 | tr -d '\r' | sed "s/^'\(.*\)'$/\1/"; }
# รหัสผ่านอ่านจากตัวแปรใน container จึงไม่ปรากฏในรายการ process ของเครื่อง
mysql_exec() { compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql --default-character-set=utf8mb4 -u "$MYSQL_USER" "$MYSQL_DATABASE" "$@"' sh "$@"; }

# กันอัปเดตหรือกู้ข้อมูลซ้อนกัน เช่น ยกเลิก workflow กลางทางแล้วรันใหม่
lock() { exec 9>/run/lock/cakebin.lock; flock -w 900 9 || die "มีการอัปเดตอื่นทำงานอยู่นานเกิน 15 นาที"; }

[ "$(id -u)" = 0 ] || die "ต้องรันด้วย root (sudo)"
