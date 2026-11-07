# 微光 Lumina — 生产镜像（单进程：API + 静态前端 + 内置 SQLite）
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY lumina-api/package.json lumina-api/
COPY lumina-web/package.json lumina-web/
RUN npm ci
COPY lumina-api/ lumina-api/
COPY lumina-web/ lumina-web/
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# 运行时依赖只装 lumina-api（workspaces 提升 → 根 node_modules）
COPY package.json package-lock.json ./
COPY lumina-api/package.json ./lumina-api/package.json
RUN npm ci --omit=dev --workspace lumina-api
COPY --from=build /app/lumina-api/dist ./lumina-api/dist
COPY --from=build /app/lumina-web/dist ./lumina-web/dist
# 数据目录归属 node 用户（命名卷首次挂载会继承镜像内属主）
RUN mkdir -p /app/lumina-api/data && chown -R node:node /app/lumina-api/data
WORKDIR /app/lumina-api
USER node
EXPOSE 8787
VOLUME ["/app/lumina-api/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8787/api/healthz || exit 1
CMD ["node", "dist/index.js"]
