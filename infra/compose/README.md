# Local dependencies

This Compose project provides only local PostgreSQL and Redis. It is for development and
test use; production credentials and data must never be used here.

Set a throwaway local password in the shell, then start dependencies from the repository
root:

```sh
export POSTGRES_PASSWORD='local-development-only'
docker compose -f infra/compose/compose.yaml up -d postgres redis
```

PostgreSQL is available at `127.0.0.1:5432` and Redis at `127.0.0.1:6379`. The database
volume persists between runs. Stop the services with `docker compose -f
infra/compose/compose.yaml down`; remove the named volume separately only when intentionally
discarding local data.
