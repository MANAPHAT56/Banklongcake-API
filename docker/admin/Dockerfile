# Production image: build เป็นไฟล์ static แล้วเสิร์ฟด้วย nginx
FROM node:22-alpine AS build
WORKDIR /app
# เว้นว่าง = ไม่แสดงปุ่มเข้าสู่ระบบด้วย Google
ARG VITE_GOOGLE_CLIENT_ID=
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
COPY Banklongcake-admin/package.json Banklongcake-admin/package-lock.json ./
RUN npm ci
COPY Banklongcake-admin ./
# ที่อยู่ของ API เว้นว่างเมื่อ /api อยู่โดเมนเดียวกับหน้าเว็บ
ARG VITE_API_BASE_URL=
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN npm run build

FROM nginx:1.27-alpine
COPY docker/nginx/snippets/spa.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
