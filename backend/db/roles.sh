#!/bin/bash
# Runs once inside the database container, after 001_schema.sql.
set -e
psql -v ON_ERROR_STOP=1 -v a="$QE_APP_PASSWORD" -v w="$QE_WORKER_PASSWORD" -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
ALTER ROLE qe_app PASSWORD :'a';
ALTER ROLE qe_worker PASSWORD :'w';
SQL
