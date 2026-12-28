#!/usr/bin/env bash
# รับค่าจาก GitHub Secrets มาใส่ในเซิร์ฟเวอร์: bash deploy/configure.sh <โฟลเดอร์>
# โฟลเดอร์มี values.env (บรรทัดละ ชื่อ=ค่า) และอาจมี origin.pem, origin.key ค่าที่ไม่ได้ส่งมาจะคงเดิม
. "$(dirname "$0")/lib.sh"

dir="${1:-}"
[ -f "$dir/values.env" ] || die "ใช้: bash deploy/configure.sh <โฟลเดอร์ที่มี values.env>"
[ -f "$ENV_FILE" ] || die "ไม่พบ $ENV_FILE ให้รัน bash deploy/setup.sh ก่อน"

next="$(mktemp "$ENV_FILE.XXXXXX")"
trap 'rm -f "$next"' EXIT
# ค่าที่ส่งมาแทนที่บรรทัดเดิม ครอบด้วย ' ' เพื่อไม่ให้ Docker Compose ตีความ $ และ #
awk '
  { name = substr($0, 1, index($0, "=") - 1) }
  NR == FNR {
    value = substr($0, index($0, "=") + 1)
    gsub(/\047/, "\\\047", value)
    set[name] = name "=\047" value "\047"
    next
  }
  name in set { print set[name]; delete set[name]; next }
  { print }
  END { for (name in set) print set[name] }
' "$dir/values.env" "$ENV_FILE" > "$next"
chmod 600 "$next"
mv "$next" "$ENV_FILE"

if [ -s "$dir/origin.pem" ] && [ -s "$dir/origin.key" ]; then
  install -m 600 "$dir/origin.pem" "$dir/origin.key" "$CERT_DIR/"
fi
echo "ตั้งค่าแล้ว: $(cut -d= -f1 "$dir/values.env" | tr '\n' ' ')"
