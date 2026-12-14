#!/usr/bin/env bash

# Run the action against a real Gitea and a real Forgejo, started in Docker and removed afterwards.
# The accounts and tokens exist only inside those containers.
#
# Usage:
#   test/integration/run.sh

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# name, image, host port
SERVERS=(
    "forgejo codeberg.org/forgejo/forgejo:17.0.3 13001"
    "gitea docker.gitea.com/gitea:28.4.0 13002"
)

cleanup() {
    local server name
    for server in "${SERVERS[@]}"; do
        read -r name _ <<<"${server}"
        docker rm --force "crit-it-${name}" >/dev/null 2>&1 || true
    done
}
trap cleanup EXIT
cleanup

for server in "${SERVERS[@]}"; do
    read -r name image port <<<"${server}"
    prefix="$(tr '[:lower:]' '[:upper:]' <<<"${name}")"
    echo "== ${name} (${image})"
    docker run --detach --name "crit-it-${name}" --publish "127.0.0.1:${port}:3000" \
        --env "${prefix}__security__INSTALL_LOCK=true" --env "${prefix}__database__DB_TYPE=sqlite3" \
        --env "${prefix}__server__ROOT_URL=http://localhost:${port}/" "${image}" >/dev/null
    curl --silent --fail --retry 60 --retry-delay 1 --retry-all-errors \
        "http://localhost:${port}/api/v1/version" >/dev/null

    admin() {
        docker exec --user git "crit-it-${name}" "${name}" admin user "$@"
    }
    admin create --admin --username owner --random-password --email owner@example.com --must-change-password=false >/dev/null
    admin create --username reporter --random-password --email reporter@example.com --must-change-password=false >/dev/null
    OWNER_TOKEN="$(admin generate-access-token --username owner --token-name it --scopes all --raw)"
    REPORTER_TOKEN="$(admin generate-access-token --username reporter --token-name it --scopes all --raw)"

    FORGE_URL="http://localhost:${port}" OWNER_TOKEN="${OWNER_TOKEN}" REPORTER_TOKEN="${REPORTER_TOKEN}" \
        node --test "${ROOT}/test/integration/forge.test.js"
done
