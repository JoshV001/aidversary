FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app
COPY . .
ENV DATABASE_URL=postgresql://aidversary:aidversary@localhost:5432/aidversary
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @aidversary/db exec prisma generate \
  && pnpm --filter @aidversary/shared build \
  && pnpm --filter @aidversary/db build \
  && pnpm --filter @aidversary/schema build \
  && pnpm --filter @aidversary/model-gateway build \
  && pnpm --filter @aidversary/credential-proxy build
EXPOSE 8081
CMD ["node", "apps/credential-proxy/dist/main.js"]
