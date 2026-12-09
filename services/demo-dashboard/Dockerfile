FROM node:24-alpine
WORKDIR /app
COPY services/demo-dashboard/package*.json ./
RUN npm ci --omit=dev
COPY services/demo-dashboard/src ./src
COPY services/demo-dashboard/public ./public
COPY services/demo-dashboard/test ./test
COPY services/demo-dashboard/scripts ./scripts
# Business-card scan (名片识别): pinned OCR language files, sha256-checked, read locally at runtime.
# OCR_DATA_BASE_URL may name a mirror serving the same files (build arg).
ARG OCR_DATA_BASE_URL=
# A failed download (e.g. GitHub unreachable) must not stop the build: only card scan waits, and it says so.
# Fetch later with: docker compose exec demo-dashboard npm run ocr:data
RUN mkdir -p /app/data/ocr && (OCR_DATA_BASE_URL="$OCR_DATA_BASE_URL" node scripts/fetch-ocr-data.mjs \
      || echo "WARNING: OCR language data not downloaded; business-card scan stays off until npm run ocr:data") \
    && chown -R node:node /app/data
COPY scripts ./project-scripts
COPY database/migrations ./database/migrations
COPY config/search ./config/search
COPY config/crm ./config/crm
COPY .env.example ./.env.example
COPY .env.phase7-outreach.example ./.env.phase7-outreach.example
COPY rules ./rules
COPY .agents ./.agents
COPY skills.lock.json ./skills.lock.json
ENV DPV_RULES_DIR=/app/rules
ENV DPV_PROJECT_ROOT=/app
USER node
EXPOSE 3000
CMD ["npm", "start"]
