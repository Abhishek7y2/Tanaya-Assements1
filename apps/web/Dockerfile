FROM node:22-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY services/api/package.json services/api/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --workspace web --include-workspace-root=false && npm install --no-save --package-lock=false --legacy-peer-deps lightningcss-linux-x64-musl@1.32.0

FROM node:22-alpine AS builder
WORKDIR /repo
COPY package.json package-lock.json ./
COPY --from=deps /repo/node_modules ./node_modules
COPY apps/web ./apps/web
ARG NEXT_PUBLIC_API_BASE_URL=http://localhost:4000/api/v1
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
RUN npm run build --workspace web

FROM node:22-alpine AS runner
WORKDIR /repo
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/apps/web ./apps/web
EXPOSE 3001
CMD ["npm", "run", "start", "--workspace", "web"]
