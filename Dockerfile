FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi

COPY server.js ./
COPY lib/ ./lib/
COPY nextdns/ ./nextdns/
COPY admin/lib/ ./admin/lib/
COPY api/ ./api/
COPY public/ ./public/

EXPOSE 8080

CMD ["node", "server.js"]
