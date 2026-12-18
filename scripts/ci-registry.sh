#!/usr/bin/env bash
# Only retry image transfers. Never repeat a build, migration, or deployment.
set -euo pipefail

transient() {
  grep -Eiq 'data limit exceeded|too many requests|toomanyrequests|(^|[[:space:]:])(429|502|503|504)([[:space:]]|$)|(^|[[:space:]:])EOF([[:space:]]|$)|connection reset|connection timed out|i/o timeout|TLS handshake timeout|temporary failure in name resolution' "$1"
}

log=$(mktemp)
trap 'rm -f "$log"' EXIT
case "${1:-}" in
  postgres)
    # Pull on the same runner that will start the database. Job services
    # otherwise pull before the first step and cannot try another registry.
    for image in public.ecr.aws/docker/library/postgres:16 mirror.gcr.io/library/postgres:16 docker.io/library/postgres:16; do
      if docker pull "$image" 2>&1 | tee "$log"; then
        docker run --detach --rm --name statcompy-ci-postgres --pull=never \
          -e POSTGRES_USER -e POSTGRES_PASSWORD -e POSTGRES_DB \
          -p 127.0.0.1:5432:5432 "$image"
        # The temporary database used during image initialization is socket-only.
        for attempt in {1..30}; do
          if docker exec statcompy-ci-postgres pg_isready -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"; then
            exit 0
          fi
          sleep 2
        done
        echo 'PostgreSQL did not become ready within 60 seconds' >&2
        exit 1
      fi
      transient "$log" || exit 1
    done
    echo 'All PostgreSQL image sources failed' >&2
    exit 1
    ;;
  push)
    repository=${2:?Missing image repository}
    for delay in 5 15 30 0; do
      if docker push "$repository" --all-tags 2>&1 | tee "$log"; then
        exit 0
      fi
      if (( delay == 0 )) || ! transient "$log"; then
        exit 1
      fi
      echo "Registry transfer interrupted. Retrying the same image in ${delay}s." >&2
      sleep "$delay"
    done
    ;;
  *) echo 'Expected postgres or push' >&2; exit 2 ;;
esac
