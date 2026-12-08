#!/usr/bin/env bash
# Scheduled PostgreSQL backup for a Docker Compose deployment.
#
# Example cron entry (daily at 03:00):
#   0 3 * * * BACKUP_DIR=/var/backups/worksphere /opt/worksphere/infra/deploy/backup.sh >> /var/log/worksphere-backup.log 2>&1
#
# Restore: see the backup/restore section of docs/RUNBOOK.md.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/worksphere}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
CONTAINER="${POSTGRES_CONTAINER:-worksphere-postgres-1}"
DB_USER="${POSTGRES_USER:-worksphere}"
DB_NAME="${POSTGRES_DB:-worksphere}"

mkdir -p "$BACKUP_DIR"
stamp="$(date +%Y%m%d-%H%M%S)"
target="$BACKUP_DIR/worksphere-$stamp.dump"
docker exec "$CONTAINER" pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc > "$target"
find "$BACKUP_DIR" -name 'worksphere-*.dump' -mtime +"$RETENTION_DAYS" -delete
echo "$(date -Is) backup written: $target ($(stat -c%s "$target" 2>/dev/null || echo unknown) bytes)"
