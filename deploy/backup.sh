#!/usr/bin/env bash
# สำรองฐานข้อมูลลง /var/backups/cakebin เก็บ 14 วัน
. "$(dirname "$0")/lib.sh"

mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
trap 'rm -f "$file.part"' EXIT
compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysqldump --default-character-set=utf8mb4 --single-transaction --no-tablespaces -u "$MYSQL_USER" "$MYSQL_DATABASE"' | gzip > "$file.part"
gzip -t "$file.part"
mv "$file.part" "$file"
find "$BACKUP_DIR" -name '*.sql.gz' -mtime +14 -delete
echo "สำรองแล้ว: $file ($(du -h "$file" | cut -f1))"
