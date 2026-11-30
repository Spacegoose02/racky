# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
# --ignore-scripts: better-sqlite3 ships prebuilt binaries (x64 and arm64), so there is
# nothing to compile and no need for python/g++ in the image.
RUN npm ci --ignore-scripts
COPY server server
COPY web web
COPY clipper clipper
RUN npm run build && npm prune --omit=dev

FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    RACKY_DATA_DIR=/data \
    PORT=8080 \
    PUID=99 \
    PGID=100
WORKDIR /app
# Text inside attachments for search: pdftotext/pdftoppm for PDFs, tesseract for OCR of pictures and scans.
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web
ENV RACKY_WEB_DIR=/app/web
COPY docker-entrypoint.sh /usr/local/bin/racky-entrypoint
RUN chmod 755 /usr/local/bin/racky-entrypoint && mkdir -p /data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["racky-entrypoint"]
CMD ["node", "server/dist/index.js"]
