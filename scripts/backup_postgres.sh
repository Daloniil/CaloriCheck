#!/usr/bin/env sh
set -eu
BACKUP_DIR="${BACKUP_DIR:-/backups}"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/caloricheck_${STAMP}.sql.gz"
pg_dump -h "${PGHOST:-postgres}" -U "${PGUSER:-caloricheck}" -d "${PGDATABASE:-caloricheck}" | gzip > "$OUT"
find "$BACKUP_DIR" -name "caloricheck_*.sql.gz" -mtime +14 -delete
echo "[pg-backup] saved $OUT ($(du -h "$OUT" | cut -f1))"
