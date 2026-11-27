FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    unzip \
 && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev

COPY scripts/install-yt-dlp.sh ./scripts/install-yt-dlp.sh
RUN chmod +x ./scripts/install-yt-dlp.sh && ./scripts/install-yt-dlp.sh

COPY src ./src
COPY public ./public

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV WATCH_MOUNT_PATH=/api/watch

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
 CMD curl -fsS http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "src/server.js"]
