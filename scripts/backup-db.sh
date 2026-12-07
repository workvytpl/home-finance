#!/bin/sh
# Full backup of the local database (Docker) to a file outside this folder. Run before any data-changing migration.
# Restore: docker compose exec -T db psql -U hms -d hms < <file>   (on an empty database)
set -e
dir="${BACKUP_DIR:-$HOME/hms-backups}"
mkdir -p "$dir"
file="$dir/hms-$(date +%Y%m%d-%H%M%S).sql"
docker compose exec -T db pg_dump -U hms --clean --if-exists hms > "$file"
[ -s "$file" ] || { echo "Backup is empty, stopping"; rm -f "$file"; exit 1; }
echo "Backup saved: $file"
