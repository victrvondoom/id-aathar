FROM node:22-slim
WORKDIR /app
COPY . .
RUN npm ci && npm run build -w @pratinidhi/web
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
EXPOSE 8787
CMD ["npx", "tsx", "apps/server/src/main.ts"]
