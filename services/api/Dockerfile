FROM node:22-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY services/api/package.json services/api/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --workspace @worksphere/api --include-workspace-root=false

FROM node:22-alpine AS builder
WORKDIR /repo
COPY --from=deps /repo/node_modules ./node_modules
COPY services/api ./services/api
ENV DATABASE_URL=postgresql://worksphere:worksphere@localhost:5432/worksphere?schema=public
RUN cd services/api && npm run build

FROM node:22-alpine AS runner
WORKDIR /repo
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/services/api/dist ./services/api/dist
COPY --from=builder /repo/services/api/prisma ./services/api/prisma
COPY services/api/package.json ./services/api/package.json
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:4000/api/v1/health/live || exit 1
CMD ["sh", "-c", "npx prisma migrate deploy --schema services/api/prisma/schema.prisma && node services/api/dist/server.js"]
