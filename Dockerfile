# ---- 构建 ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- 运行（nginx：托管静态文件 + 可选反向代理 Emby）----
FROM nginx:1.27-alpine
ENV EMBY_UPSTREAM=http://emby:8096
COPY deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
