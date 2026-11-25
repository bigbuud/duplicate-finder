FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY public ./public
ENV PORT=3523 SCAN_ROOT=/scan
EXPOSE 3523
USER node
CMD ["node", "server.js"]
