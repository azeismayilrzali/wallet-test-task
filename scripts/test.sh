#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

db=$(docker run -d --rm -p "127.0.0.1:${TEST_DB_PORT:-}:5432" \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=wallet_test postgres:19)
trap 'docker rm -f "$db" >/dev/null' EXIT
trap 'exit 1' INT TERM

# Wait for TCP, not the init socket.
docker exec "$db" sh -ec '
  for i in $(seq 1 30); do
    pg_isready -q -h 127.0.0.1 -U postgres -d wallet_test && exit 0
    sleep 1
  done
  echo "PostgreSQL did not start" >&2
  exit 1
'
export DATABASE_URL="postgresql://postgres:postgres@$(docker port "$db" 5432/tcp)/wallet_test"
npx prisma migrate deploy
npm run test:run
