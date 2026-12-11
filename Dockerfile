FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY drizzle drizzle
COPY src src
USER node
CMD ["node", "src/api/main.ts"]
