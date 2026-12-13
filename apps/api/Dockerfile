FROM node:22-bookworm-slim

# Install headless LibreOffice for safe server-side Office document PDF conversion
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    libreoffice-calc \
    libreoffice-impress \
    fonts-dejavu \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

RUN npm install --omit=dev --workspace=@printq/shared --workspace=@printq/api || npm install --workspace=@printq/shared --workspace=@printq/api

COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN npm --workspace=@printq/shared run build && npm --workspace=@printq/api run build

ENV NODE_ENV=production
EXPOSE 4000

CMD ["node", "apps/api/dist/index.js"]
