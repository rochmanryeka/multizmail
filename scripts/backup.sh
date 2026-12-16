#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DATA_DIR:-./data}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
STAGE_DIR="$(mktemp -d)"
ARCHIVE_PATH="${BACKUP_DIR}/multibiz-backup-${TIMESTAMP}.tar.gz"

mkdir -p "${BACKUP_DIR}"

if [ -f "${DATA_DIR}/mail.db" ]; then
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "${DATA_DIR}/mail.db" ".backup '${STAGE_DIR}/mail.db'"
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
rm -rf "${STAGE_DIR}"

echo "Backup created: ${ARCHIVE_PATH}"
