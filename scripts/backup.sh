#!/usr/bin/env bash
set -euo pipefail
umask 077

DATA_DIR="${DATA_DIR:-./data}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT
ARCHIVE_PATH="${BACKUP_DIR}/multizmail-backup-${TIMESTAMP}.tar.gz"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

if [ -f "${DATA_DIR}/mail.db" ]; then
  if command -v sqlite3 >/dev/null 2>&1; then
    SAFE_DEST="${STAGE_DIR//\'/\'\'}/mail.db"
    sqlite3 "${DATA_DIR}/mail.db" ".backup '${SAFE_DEST}'"
  else
    cp "${DATA_DIR}/mail.db" "${STAGE_DIR}/mail.db"
  fi
fi

if [ -d "${DATA_DIR}/maildir" ]; then
  cp -R "${DATA_DIR}/maildir" "${STAGE_DIR}/maildir"
fi

if [ -d "${DATA_DIR}/attachments" ]; then
  cp -R "${DATA_DIR}/attachments" "${STAGE_DIR}/attachments"
fi

tar -czf "${ARCHIVE_PATH}" -C "${STAGE_DIR}" .
chmod 600 "${ARCHIVE_PATH}"

echo "Backup created: ${ARCHIVE_PATH}"
