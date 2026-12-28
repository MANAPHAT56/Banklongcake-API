# ติดตั้ง backend บนเซิร์ฟเวอร์

เซิร์ฟเวอร์รัน backend, MySQL, Redis, Mosquitto (`mqtt.banklongcake.co:8883`) และ nginx (`https://api.banklongcake.co`)
หน้าเว็บอยู่บน Cloudflare Pages

GitHub Actions ([deploy.yml](../.github/workflows/deploy.yml)) ทำให้ทั้งหมด ตั้งแต่ติดตั้งครั้งแรกจนถึงอัปเดต

**เครื่องที่ใช้:** Ubuntu 24.04, 2 vCPU, แรม 2 GB ขึ้นไป (`setup.sh` เพิ่ม swap 2 GB), SSD 40 GB เปิด port 22, 80, 443 และ 8883

## 1. ใส่ GitHub Secrets

GitHub > repo `SmartCakeVending` > Settings > Secrets and variables > Actions > New repository secret

repo นี้เป็น public **ห้ามใส่ค่าลับในไฟล์แล้ว commit**

### ต้องมีครบ

| ชื่อ | ค่า | เอามาจาก |
|---|---|---|
| `SERVER_HOST` | IP ของเซิร์ฟเวอร์ | อีเมลของผู้ให้บริการ |
| `SERVER_PASSWORD` | รหัสผ่านของ root | ตัวที่เปลี่ยนใหม่แล้ว |
| `ORIGIN_CERT` | ใบรับรอง ทั้งก้อนรวมบรรทัด BEGIN และ END | Cloudflare > `banklongcake.co` > SSL/TLS > Origin Server > Create Certificate |
| `ORIGIN_KEY` | Private key ทั้งก้อน แสดงครั้งเดียวตอนสร้าง | หน้าเดียวกัน |
| `STRIPE_SECRET_KEY` | `rk_live_...` หรือ `rk_test_...` แบบ Custom permissions: PaymentIntents = Write, Payouts = Read | Stripe > Developers > API keys |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | Stripe > Webhooks ของ endpoint `https://api.banklongcake.co/webhooks/stripe` |
| `MQTT_DEVICE_PASSWORD` | รหัสที่ตู้ใช้ต่อ MQTT อย่างน้อย 16 ตัว ใช้ `A-Z a-z 0-9 _ -` | ตั้งเอง แล้วใส่ค่าเดียวกันใน `secrets.h` ของ ESP32 |

ห้ามใช้ใบรับรองใน `docker/nginx/certs` เพราะกุญแจเคยถูก commit ให้ออกใบใหม่แล้ว Revoke ใบเดิม

### ใส่ถ้าใช้

| ชื่อ | ใช้ทำอะไร |
|---|---|
| `AWS_S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | อัปโหลดรูปสินค้าไป Cloudflare R2 bucket `cakebin` ใช้ API token แบบ Object Read & Write เฉพาะ bucket นี้ endpoint คือ `https://<account id>.r2.cloudflarestorage.com` |
| `AWS_REGION`, `AWS_S3_BUCKET`, `AWS_S3_PUBLIC_URL_BASE` | ใส่เฉพาะเมื่อไม่ใช้ค่าเริ่มต้น `auto`, `cakebin`, `https://images.banklongcake.co` |
| `RESEND_API_KEY`, `EMAIL_FROM`, `PAYOUT_NOTIFICATION_EMAILS` | อีเมลแจ้งเงินโอน |
| `GOOGLE_SERVICE_ACCOUNT_CREDENTIALS` | บันทึกเงินโอนลง Google Sheets วาง JSON ทั้งก้อน |

### ไม่ต้องใส่

- รหัส MySQL, JWT และรหัส MQTT ของ backend: `setup.sh` สุ่มในเซิร์ฟเวอร์ครั้งแรก
- ที่อยู่หน้าเว็บ, CORS, `GOOGLE_CLIENT_ID`: อยู่ใน [env.template](env.template)

ค่าที่ไม่ได้ตั้งใน Secrets จะคงค่าเดิมในเซิร์ฟเวอร์ ถ้าจะลบต้องแก้ `/root/CakeBin/.env.production` เอง

## 2. Deploy

- push เข้า `main` หรือกด GitHub > Actions > Backend > **Run workflow**
- ลำดับงาน: ทดสอบ backend > ติดตั้งเครื่องถ้ายังไม่เคย > ใส่ค่าจาก Secrets > สำรองฐานข้อมูล > build > migration > ตรวจว่า API ตอบ
- ทดสอบไม่ผ่านจะไม่ deploy ส่วน pull request ทดสอบอย่างเดียว
- ผลต้องขึ้น `API ตอบแล้ว` และ `MQTT เชื่อมต่อแล้ว`

## 3. หลัง deploy ครั้งแรก

1. Cloudflare > DNS: แก้ A record `api` เป็น IP ใหม่ เปิด Proxy ไว้ และตั้ง SSL/TLS เป็น **Full (strict)**
2. Cloudflare > DNS: เพิ่ม A record `mqtt` เป็น IP เดียวกัน แบบ **DNS only (เมฆสีเทา)** เพราะ proxy ของ Cloudflare ไม่ผ่าน MQTT
3. เปิด https://api.banklongcake.co/api/health ต้องได้ `"status":"ok"`
4. ฐานข้อมูลใหม่ยังไม่มีแอดมิน สมัครที่ https://admin.banklongcake.co แล้วเข้า SSH ไปให้สิทธิ์

   ```bash
   bash /root/CakeBin/deploy/make-admin.sh you@example.com
   ```

## ต่อตู้ ESP32

ใส่ใน `secrets.h` ของเฟิร์มแวร์ แล้วแฟลชใหม่:

| ค่า | ใส่ |
|---|---|
| `MQTT_SERVER` | `mqtt.banklongcake.co` |
| `MQTT_PORT` | `8883` |
| `MQTT_USER` | `machine` |
| `MQTT_PASS` | ค่าเดียวกับ `MQTT_DEVICE_PASSWORD` |

ผู้ใช้ `machine` ส่งได้เฉพาะ `vending/{id}/status` และรับได้เฉพาะ `vending/{id}/command` ทุกตู้ใช้บัญชีเดียวกัน ถ้ารหัสหลุดต้องเปลี่ยนใน GitHub Secrets และแฟลชทุกตู้

เฟิร์มแวร์ 2.0.0 ยังไม่ตรวจใบรับรองของ broker (`setInsecure`) ใบรับรองที่ใช้ตรวจได้อยู่ที่ `/etc/cakebin/mosquitto/server.crt` อายุ 10 ปี

## ความปลอดภัย

- port 80 และ 443 รับเฉพาะ IP ของ Cloudflare ([cloudflare.conf](../docker/nginx/production/cloudflare.conf)) เพราะ `mqtt` เปิดเผย IP ของเครื่อง ถ้า Cloudflare เพิ่มช่วง IP ต้องอัปเดตไฟล์นี้
- MySQL, Redis และ MQTT port 1883 ใช้ได้เฉพาะภายใน Docker
- เปลี่ยนรหัส root จากในอีเมลของผู้ให้บริการก่อนใช้งาน

## งานประจำ

| งาน | คำสั่ง (ใน `/root/CakeBin`) |
|---|---|
| ดู log | `docker logs --tail 100 -f vending-prod-backend` |
| สถานะ | `docker ps` |
| สำรองทันที | `bash deploy/backup.sh` |
| กู้ข้อมูล | `bash deploy/restore.sh /var/backups/cakebin/<ไฟล์>` |

สำรองอัตโนมัติทุกวัน 10:30 เวลาไทย และก่อนอัปเดตทุกครั้ง เก็บ 14 วัน **ในเครื่องเดียวกัน** ให้คัดลอกออกนอกเครื่องด้วย และเก็บ `.env.production` ไว้ในที่ปลอดภัย

## ย้ายข้อมูลจากเครื่องเดิม

บนเครื่องเดิม:

```bash
docker exec vending-prod-mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysqldump --default-character-set=utf8mb4 --single-transaction --no-tablespaces -u "$MYSQL_USER" "$MYSQL_DATABASE"' | gzip > old.sql.gz
```

คัดลอก `old.sql.gz` มาเครื่องใหม่ แล้วรัน `bash deploy/restore.sh old.sql.gz` ข้อมูลที่มีอยู่จะถูกแทนที่ทั้งหมด และ migration ที่ขาดจะรันให้ ผู้ใช้ต้องเข้าสู่ระบบใหม่ทุกคน เพราะ `JWT_SECRET` เปลี่ยน

## เมื่อมีปัญหา

| อาการ | ตรวจ |
|---|---|
| `ยังไม่ได้ใส่ GitHub Secrets` | เพิ่มชื่อที่แจ้ง แล้วกด Re-run |
| `Permission denied` ตอน SSH | `SERVER_PASSWORD` ไม่ตรงกับรหัสของ root |
| `Host key verification failed` | ลง OS ใหม่แล้วกุญแจเครื่องเปลี่ยน ให้อัปเดต `known_hosts` (ดูด้านล่าง) |
| ตู้ต่อ MQTT ไม่ได้ | `docker logs vending-prod-mosquitto` ถ้าขึ้น `not authorised` รหัสไม่ตรงกับ `MQTT_DEVICE_PASSWORD` ถ้าไม่เห็นการต่อเลย DNS `mqtt` ต้องเป็นเมฆสีเทา และผู้ให้บริการต้องเปิด port 8883 |
| Cloudflare 520, 521 หรือ 522 | nginx ไม่ทำงาน, ผู้ให้บริการปิด port 443 หรือ Cloudflare มีช่วง IP ใหม่ที่ไม่อยู่ใน `cloudflare.conf` |
| Cloudflare 526 | ใบรับรองไม่ใช่ใบ Origin ของ `banklongcake.co` |
| หน้าเว็บเชื่อมต่อไม่ได้ แต่ `/api/health` ปกติ | ที่อยู่หน้าเว็บต้องอยู่ใน `CORS_ORIGIN` |
| จ่ายเงินแล้วรายการไม่เปลี่ยน | Stripe > Webhooks ดูว่าส่งสำเร็จไหม และ `STRIPE_WEBHOOK_SECRET` ตรงกันไหม |

เปลี่ยนเครื่องหรือลง OS ใหม่ ให้สร้าง `deploy/known_hosts` ใหม่แล้ว commit (ไม่มี IP และไม่ใช่ความลับ):

```bash
ssh-keyscan <IP> 2>/dev/null | grep -v '^#' | awk '{print "cakebin-server",$2,$3}' > deploy/known_hosts
```
