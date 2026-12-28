#!/usr/bin/env bash
# แทนข้อมูลทั้งหมดด้วยไฟล์สำรอง: bash deploy/restore.sh <ไฟล์.sql หรือ .sql.gz>
. "$(dirname "$0")/lib.sh"

file="${1:-}"
[ -f "$file" ] || die "ใช้: bash deploy/restore.sh <ไฟล์.sql หรือ .sql.gz>"
read_dump() { case "$file" in *.gz) gzip -dc "$file" ;; *) cat "$file" ;; esac; }
read_dump | tail -c 200 | grep -q 'Dump completed' || die "ไฟล์ไม่สมบูรณ์ (ไม่มีบรรทัด Dump completed)"

read -rp "ข้อมูลปัจจุบันจะถูกแทนที่ทั้งหมด พิมพ์ RESTORE เพื่อยืนยัน: " answer
[ "$answer" = RESTORE ] || die "ยกเลิก"

lock
compose up -d --wait mysql redis
bash "$ROOT/deploy/backup.sh"
compose stop backend
# ล้างทุกตารางก่อน เพราะตารางที่ไม่มีในไฟล์สำรองจะทำให้ migration ชนกัน
{
  echo 'SET FOREIGN_KEY_CHECKS=0;'
  mysql_exec -N -e 'SELECT CONCAT("DROP TABLE `", table_name, "`;") FROM information_schema.tables WHERE table_schema = DATABASE()'
} | mysql_exec
read_dump | mysql_exec
compose exec -T redis redis-cli flushall >/dev/null
compose up -d --wait backend
echo "กู้ข้อมูลแล้ว"
