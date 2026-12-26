# Production image ของ backend-api
FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache openssl
COPY backend-api/package.json backend-api/package-lock.json ./
RUN npm ci
COPY backend-api/prisma ./prisma
RUN npx prisma generate

FROM node:22-alpine
ENV NODE_ENV=production
RUN apk add --no-cache openssl
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node --from=deps /app/node_modules ./node_modules
COPY --chown=node:node backend-api/package.json ./
COPY --chown=node:node backend-api/prisma ./prisma
COPY --chown=node:node backend-api/src ./src
EXPOSE 3000
CMD ["sh", "-c", "npx prisma migrate deploy && exec node src/index.js"]
