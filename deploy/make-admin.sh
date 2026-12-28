#!/usr/bin/env bash
# ให้สิทธิ์แอดมินกับบัญชีที่สมัครแล้ว ใช้สร้างแอดมินคนแรก: bash deploy/make-admin.sh <อีเมล>
. "$(dirname "$0")/lib.sh"

email="${1:-}"
[[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || die "ใช้: bash deploy/make-admin.sh <อีเมล>"
[ "$(mysql_exec -N -e "SELECT COUNT(*) FROM users WHERE email = '$email'")" = 1 ] || die "ไม่พบบัญชี $email ให้สมัครที่หน้าแอดมินก่อน"
mysql_exec -e "UPDATE users SET role = 'ADMIN' WHERE email = '$email'"
echo "$email เป็นแอดมินแล้ว ให้ออกจากระบบแล้วเข้าใหม่"
