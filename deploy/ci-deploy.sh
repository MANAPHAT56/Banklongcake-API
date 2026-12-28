#!/usr/bin/env bash
# รันบน GitHub Actions: ติดตั้งเซิร์ฟเวอร์ถ้ายังไม่เคย ส่งค่าจาก Secrets แล้ว deploy commit นี้
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

required=(SERVER_HOST SSHPASS ORIGIN_CERT ORIGIN_KEY STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET MQTT_DEVICE_PASSWORD)
optional=(AWS_REGION AWS_S3_BUCKET AWS_S3_ENDPOINT AWS_S3_PUBLIC_URL_BASE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
          RESEND_API_KEY EMAIL_FROM PAYOUT_NOTIFICATION_EMAILS GOOGLE_SERVICE_ACCOUNT_CREDENTIALS)
missing=()
for name in "${required[@]}"; do [ -n "${!name:-}" ] || missing+=("${name/#SSHPASS/SERVER_PASSWORD}"); done
if [ ${#missing[@]} != 0 ]; then
  echo "::error::ยังไม่ได้ใส่ GitHub Secrets: ${missing[*]}"
  exit 1
fi

work="$(mktemp -d)"
# แสดงสาเหตุในหน้าสรุปของ GitHub Actions โดยไม่ต้องไล่ log
finish() {
  code=$?
  if [ $code != 0 ] && [ -f "$work/remote.log" ]; then
    reason="$(grep 'ผิดพลาด:' "$work/remote.log" | tail -1 || true)"
    [ -n "$reason" ] || reason="$(grep -v '^[[:space:]]*$' "$work/remote.log" | tail -5 | cut -c1-300 | sed ':a;N;$!ba;s/\n/%0A/g')"
    echo "::error title=Deploy::$reason"
  fi
  rm -rf "$work"
  exit $code
}
trap finish EXIT
for name in "${required[@]:4}" "${optional[@]}"; do
  value="$(printf %s "${!name:-}" | tr -d '\r\n')" # ค่าที่วางมักมีบรรทัดใหม่ติดท้าย
  [ -z "$value" ] || printf '%s=%s\n' "$name" "$value" >> "$work/values.env"
done
printf '%s\n' "$ORIGIN_CERT" | tr -d '\r' > "$work/origin.pem"
printf '%s\n' "$ORIGIN_KEY" | tr -d '\r' > "$work/origin.key"

host="$(printf %s "$SERVER_HOST" | tr -d '[:space:]')"
SSHPASS="$(printf %s "$SSHPASS" | tr -d '\r\n')"; export SSHPASS
# เทียบกุญแจของเซิร์ฟเวอร์กับ deploy/known_hosts กันส่งรหัสผ่านให้เครื่องอื่น ลง OS ใหม่ต้องอัปเดตไฟล์นี้
remote() {
  sshpass -e ssh -o HostKeyAlias=cakebin-server -o UserKnownHostsFile=deploy/known_hosts -o StrictHostKeyChecking=yes \
    -o PubkeyAuthentication=no -o ConnectTimeout=20 -o ServerAliveInterval=30 "root@$host" "$@" 2>&1 | tee -a "$work/remote.log"
}

repo="https://github.com/$GITHUB_REPOSITORY.git"
remote bash -s -- "$repo" "$GITHUB_SHA" <<'REMOTE'
set -euo pipefail
command -v git >/dev/null || { apt-get -o DPkg::Lock::Timeout=300 update -q; apt-get -o DPkg::Lock::Timeout=300 install -yq git; }
[ -d /root/CakeBin/.git ] || git clone -q "$1" /root/CakeBin
cd /root/CakeBin
git fetch -q origin main
git reset -q --hard "$2"
bash deploy/setup.sh </dev/null
REMOTE

tar -C "$work" --exclude=remote.log -cf - . | remote 'set -e; d=$(mktemp -d); trap "rm -rf $d" EXIT; tar -C "$d" -xf -; bash /root/CakeBin/deploy/configure.sh "$d"'
remote 'bash /root/CakeBin/deploy/update.sh </dev/null'
