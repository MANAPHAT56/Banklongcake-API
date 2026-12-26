# Production image: build เป็นไฟล์ static แล้วเสิร์ฟด้วย nginx
FROM node:22-alpine AS build
WORKDIR /app
ARG VITE_CONTACT_FACEBOOK_URL=
ARG VITE_CONTACT_PHONE=
ENV VITE_CONTACT_FACEBOOK_URL=$VITE_CONTACT_FACEBOOK_URL VITE_CONTACT_PHONE=$VITE_CONTACT_PHONE
COPY Banklongcake-UI/package.json Banklongcake-UI/bun.lock Banklongcake-UI/bunfig.toml ./
# ไม่ใช้ --frozen-lockfile เพราะ bun.lock ยังไม่ตรงกับ package.json
RUN npm install -g bun@1 && bun install
COPY Banklongcake-UI ./
# ที่อยู่ของ API เว้นว่างเมื่อ /api อยู่โดเมนเดียวกับหน้าเว็บ
ARG VITE_API_BASE_URL=
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN npm run build

FROM nginx:1.27-alpine
COPY docker/nginx/snippets/spa.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
