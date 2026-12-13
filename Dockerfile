FROM node:24-slim AS dashboard
WORKDIR /dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY dashboard .
RUN npm run build

FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY drizzle drizzle
COPY src src
COPY --from=dashboard /dashboard/dist dashboard/dist
USER node
CMD ["node", "src/api/main.ts"]
