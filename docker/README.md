# Docker

| โฟลเดอร์ | แอป | Port (development) |
|---|---|---|
| `backend/` | `backend-api` | 3000 |
| `device-ui/` | `Banklongcake-cDevice-UI` หน้าที่ลูกค้าเปิดจาก QR | 5173 |
| `admin/` | `Banklongcake-admin` | 5174 |
| `website/` | `Banklongcake-UI` | 5175 |

แต่ละโฟลเดอร์มี `Dockerfile` (production) และ `Dockerfile.dev` (development)

repo ของหน้าเว็บ (`Banklongcake-*`) ต้องวางอยู่ข้างโฟลเดอร์ `vending-system` ถ้าจะ build `Dockerfile` ของหน้าเว็บเอง เช่น admin:

```powershell
docker build -f docker/admin/Dockerfile --build-context root=. ../Banklongcake-admin
```

## Development

ไม่ต้องมีไฟล์ `.env` รันจากโฟลเดอร์หลักของโปรเจกต์:

```powershell
docker compose up --build -d
```

ให้โค้ดที่แก้มีผลทันที (เปิดค้างไว้):

```powershell
docker compose watch
```

หยุดโดยเก็บข้อมูลไว้:

```powershell
docker compose down
```

- **ฐานข้อมูล:** phpMyAdmin อยู่ที่ http://localhost:8082
- **บัญชี:** แอดมินและผู้ใช้ธรรมดาอยู่ใน `ACCOUNTS` ของ `backend-api/prisma/seed-dev.js` seed รันทุกครั้งที่ backend เริ่ม และเพิ่มเฉพาะสิ่งที่ยังไม่มี
- **ตู้จำลอง:** `machine-simulator` ทำให้ตู้ที่เปิดให้บริการออนไลน์ และตอบคำสั่งเปิดช่อง
- **ชำระเงิน:** ใช้ Stripe จำลอง กด "จำลองการชำระเงิน" ในหน้าลูกค้า รายการที่รอจ่ายจะหายจาก Stripe จำลองเมื่อ backend เริ่มใหม่

ทุก port เปิดเฉพาะเครื่องนี้ และจงใจไม่อ่าน `.env.development` เพราะอาจมี key ของบริการจริง ถ้าจะใช้ Stripe โหมดทดสอบ ให้ตั้ง `STRIPE_TEST_SECRET_KEY` และ `STRIPE_TEST_WEBHOOK_SECRET` ก่อนสั่ง `up` backend จะไม่ยอมเริ่มถ้าได้ key แบบ live

## Production

- **Backend:** `docker-compose.production.yml` รัน backend, MySQL, Redis, Mosquitto และ nginx ของ `api.banklongcake.co` ติดตั้งและดูแลตาม [deploy/README.md](../deploy/README.md)
- **หน้าเว็บ:** Cloudflare Pages build จาก `main` ของแต่ละ repo `Dockerfile` ของ `device-ui`, `admin` และ `website` ไม่ได้ใช้ในชุดนี้ เก็บไว้เผื่อย้ายกลับมารันเอง
- **MQTT:** ตู้ต่อที่ `mqtt.banklongcake.co:8883` (TLS และรหัสผ่าน) ค่าตั้งอยู่ใน `mosquitto/production` ส่วน `mosquitto/mosquitto.conf` ไม่มีรหัสผ่าน ใช้เฉพาะ development

push เข้า `main` ของ repo หลักจะ deploy backend และรัน migration อัตโนมัติ (`.github/workflows/deploy.yml`)

`docker/nginx/certs/origin.key` เคยถูก commit ลง git ห้ามใช้ ให้ออกใบรับรองใหม่และยกเลิกใบเดิม
