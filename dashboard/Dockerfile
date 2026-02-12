FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# Use nginx-unprivileged for non-root execution
FROM nginxinc/nginx-unprivileged:alpine

# Copy built assets
COPY --from=builder /app/dist /usr/share/nginx/html

# Copy nginx config for SPA routing (listen on 8080 for unprivileged)
USER root
RUN echo 'server { \
    listen 8080; \
    root /usr/share/nginx/html; \
    \
    location / { \
    try_files $uri $uri/ /index.html; \
    } \
    }' > /etc/nginx/conf.d/default.conf
USER nginx

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
