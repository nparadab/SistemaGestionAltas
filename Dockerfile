FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY frontend ./frontend
COPY vite.config.js ./
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache postgresql-client
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY database ./database
COPY scripts ./scripts
COPY --from=build /app/frontend/dist ./frontend/dist
RUN mkdir -p /app/uploads-private && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["sh", "-c", "npm run db:migrate && npm start"]
