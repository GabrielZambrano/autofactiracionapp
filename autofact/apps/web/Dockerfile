FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY apps/web/package.json apps/web/package.json
RUN npm install
COPY tsconfig.base.json ./
COPY apps/web apps/web
RUN npm run build -w @auto/web
FROM nginx:1.27-alpine
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY deploy/web.conf /etc/nginx/conf.d/default.conf
