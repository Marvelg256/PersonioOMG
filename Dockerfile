FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 PERSONIOMG_DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY app.js storage.js index.html privacy.html styles.css service-worker.js manifest.webmanifest icon.svg icon-192.png icon-512.png apple-touch-icon.png serve.mjs push-service.mjs ./
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 4173
CMD ["node", "serve.mjs"]
