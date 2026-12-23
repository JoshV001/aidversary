#!/bin/sh
set -eu
cd /app/packages/db
pnpm exec prisma migrate deploy
cd /app/apps/api
exec node dist/main.js
