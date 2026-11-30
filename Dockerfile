FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json server.ts ./
COPY src ./src
COPY api ./api
COPY frontend ./frontend
COPY data/disaster-data.json ./data/disaster-data.json

RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["npm", "start"]
