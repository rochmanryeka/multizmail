param(
  [string]$DataDir = ".\data",
  [string]$BackupDir = ".\backups"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $DataDir)) {
  Write-Error "Data directory not found: $DataDir"
  exit 1
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$stageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("multibiz-backup-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

try {
  $dbPath = Join-Path $DataDir "mail.db"
  if (Test-Path $dbPath) {
    $destDb = Join-Path $stageDir "mail.db"
    if (Get-Command sqlite3 -ErrorAction SilentlyContinue) {
      $escapedDest = $destDb.Replace("'", "''")
      & sqlite3 $dbPath ".backup '$escapedDest'"
    } else {
      # Safe WAL-aware backup via Node + better-sqlite3 if available, otherwise copy
      $nodeScript = @"
const Database = require('./apps/server/node_modules/better-sqlite3');
const db = new Database(process.argv[1], { readonly: true });
db.backup(process.argv[2]).then(() => db.close()).catch((e) => { console.error(e); process.exit(1); });
"@
      if (Test-Path ".\apps\server\node_modules\better-sqlite3") {
        node -e $nodeScript $dbPath $destDb
      } else {
        Copy-Item -Path $dbPath -Destination $destDb -Force
      }
    }
  }

  foreach ($sub in @("maildir", "attachments")) {
    $src = Join-Path $DataDir $sub
    if (Test-Path $src) {
      Copy-Item -Path $src -Destination (Join-Path $stageDir $sub) -Recurse -Force
    }
  }

  $archivePath = Join-Path (Resolve-Path $BackupDir).Path "multibiz-backup-$timestamp.zip"
  Compress-Archive -Path (Join-Path $stageDir "*") -DestinationPath $archivePath -Force
  Write-Host "Backup created: $archivePath"
} finally {
  if (Test-Path $stageDir) {
    Remove-Item -Path $stageDir -Recurse -Force
  }
}
