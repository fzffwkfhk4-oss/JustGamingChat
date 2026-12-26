FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN apk add --no-cache curl; npm install --omit=dev --no-audit --no-fund || echo "TikTok add-on not installed; the rest still works"
COPY google*.html ./
COPY server.js multichat.html alerts.html og.png favicon.svg README.txt start.bat start.command start.sh ./
ENV PUBLIC=1
ENV NODE_ENV=production
EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT:-3000}/healthz || exit 1
CMD ["node", "server.js"]
