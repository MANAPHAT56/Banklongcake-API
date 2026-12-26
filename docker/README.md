# Docker

| โฟลเดอร์ | แอป | Port (development) |
|---|---|---|
| `backend/` | `backend-api` | 3000 |
| `device-ui/` | `Banklongcake-cDevice-UI` หน้าที่ลูกค้าเปิดจาก QR | 5173 |
| `admin/` | `Banklongcake-admin` | 5174 |
| `website/` | `Banklongcake-UI` | 5175 |

แต่ละโฟลเดอร์มี `Dockerfile` (production) และ `Dockerfile.dev` (development)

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

`docker-compose.production.yml` รันทั้งระบบหลัง nginx ที่ port 80 และ 443 (ไม่รวม MQTT broker ซึ่งอยู่บน cloud)

| โดเมน | แอป |
|---|---|
| `api.banklongcake.co` | backend และ Stripe webhook |
| `vending.banklongcake.co` | `device-ui` หน้าที่ลูกค้าเปิดจาก QR |
| `admin.banklongcake.co` | `admin` |
| `banklongcake.co` | `website` |

```powershell
docker compose -f docker-compose.production.yml --env-file .env.production up --build -d
```

แต่ละหน้าเว็บเรียก `/api` ผ่านโดเมนของตัวเอง จึงไม่ต้องตั้ง `VITE_API_BASE_URL` ค่าที่ `.env.production` ต้องมี:

- `MYSQL_ROOT_PASSWORD`, `MYSQL_USER`, `MYSQL_PASSWORD`, `REDIS_URL=redis://redis:6379`
- `JWT_SECRET`, `JWT_REFRESH_SECRET`
- `CUSTOMER_WEB_URL=https://vending.banklongcake.co`
- `CORS_ORIGIN` ใส่ที่อยู่ `https://` ของหน้าเว็บทั้งสาม คั่นด้วยจุลภาค ไม่มีช่องว่าง
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` และค่า `MQTT_*` ของ broker
- ถ้าใช้: `GOOGLE_CLIENT_ID`, `AWS_*`, `RESEND_API_KEY`, `VITE_CONTACT_FACEBOOK_URL`, `VITE_CONTACT_PHONE`

ก่อนใช้งานจริง:

1. push เข้า `main` จะ deploy เฉพาะ backend และรัน migration อัตโนมัติ (`.github/workflows/deploy.yml`) หน้าเว็บและ nginx ต้องสั่ง `up` เอง
2. `prisma migrate deploy` ใช้กับฐานเดิมได้ แต่ล้มเหลวบนฐานว่าง เพราะไม่มี migration ที่สร้างตาราง `admin_logs`
3. `docker/nginx/certs/origin.key` เคยถูก commit ลง git ให้ออกใบรับรองใหม่และยกเลิกใบเดิม
