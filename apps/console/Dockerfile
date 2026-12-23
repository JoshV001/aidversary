FROM node:22-bookworm-slim AS build
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app
COPY . .
ARG VITE_API_URL=http://127.0.0.1:3000
ARG VITE_OIDC_ISSUER=http://127.0.0.1:8090
ARG VITE_OIDC_CLIENT_ID=aidversary-console
ARG VITE_ORG_ID=00000000-0000-4000-8000-000000000001
ARG VITE_AUTH_MODE=local
ENV VITE_API_URL=$VITE_API_URL \
    VITE_OIDC_ISSUER=$VITE_OIDC_ISSUER \
    VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID \
    VITE_ORG_ID=$VITE_ORG_ID \
    VITE_AUTH_MODE=$VITE_AUTH_MODE
RUN pnpm install --frozen-lockfile && pnpm --filter @aidversary/console build

FROM nginx:1.27-alpine
COPY apps/console/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/console/dist /usr/share/nginx/html
EXPOSE 8080
