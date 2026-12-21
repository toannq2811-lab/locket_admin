FROM node:22-alpine

WORKDIR /app

COPY server.js ./
COPY lib/ ./lib/
COPY nextdns/ ./nextdns/
COPY admin/lib/ ./admin/lib/
COPY api/ ./api/
COPY public/ ./public/

EXPOSE 8080

CMD ["node", "server.js"]
