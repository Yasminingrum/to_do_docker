# Image untuk aplikasi web Catatanku (Node.js + Express)
FROM node:20-alpine

WORKDIR /app

# Salin file dependency dulu supaya layer npm install bisa di-cache
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Salin source code aplikasi
COPY . .

# Jalankan sebagai user non-root bawaan image node
USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "app.js"]
