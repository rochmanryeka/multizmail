/**
 * MultiZmail — Google Drive Archive Sync & Restore Bridge (Google Apps Script)
 *
 * Setup / Update (2 minutes, 100% Free, never expires):
 * 1. Open https://script.google.com while signed into your Google account (e.g. you@gmail.com)
 * 2. Paste this entire file into Code.gs and set Script Property SHARED_SECRET (recommended) or FALLBACK_SHARED_SECRET
 *    Optionally set Script Property ALLOWED_ROOT_FOLDER_NAME (default: "MultiZmail Archive") or ALLOWED_ROOT_FOLDER_ID
 * 3. First time: Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone)
 *    Updating existing deployment: Deploy -> Manage deployments -> Edit (pencil) -> Version: New version -> Deploy
 *    (Updating in-place keeps your exact same /exec URL!)
 */

const FALLBACK_SHARED_SECRET = 'PASTE_YOUR_SHARED_SECRET_HERE';
const DEFAULT_ROOT_FOLDER_NAME = 'MultiZmail Archive';
const ANTI_REPLAY_WINDOW_SEC = 300; // 5 minutes
const BACKUP_FOLDER_NAME = '_backup';
const METADATA_FILENAME = 'workspace-meta.json';
const MAX_RESTORE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_JSON_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ANCESTRY_DEPTH = 10;

function canonicalJson_(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    var arrParts = [];
    for (var i = 0; i < value.length; i++) {
      arrParts.push(value[i] === undefined ? 'null' : canonicalJson_(value[i]));
    }
    return '[' + arrParts.join(',') + ']';
  }
  var keys = Object.keys(value)
    .filter(function (k) {
      return value[k] !== undefined;
    })
    .sort();
  var objParts = [];
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j];
    objParts.push(JSON.stringify(k) + ':' + canonicalJson_(value[k]));
  }
  return '{' + objParts.join(',') + '}';
}

function sha256Hex_(str) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    str,
    Utilities.Charset.UTF_8,
  );
  return bytesToHex_(digest);
}

/**
 * Verifies that a Drive File or Folder is strictly inside the configured archive rootFolder,
 * preventing arbitrary Google Drive file exfiltration via crafted file/folder IDs.
 */
function isDescendantOf_(item, targetRootId) {
  if (!item || !targetRootId) return false;
  if (item.getId() === targetRootId) return true;
  var visited = {};
  var queue = [{ node: item, depth: 0 }];
  var steps = 0;
  while (queue.length > 0 && steps < 50) {
    steps++;
    var current = queue.shift();
    if (current.depth >= MAX_ANCESTRY_DEPTH) continue;
    var parents = current.node.getParents();
    while (parents.hasNext()) {
      var p = parents.next();
      var pid = p.getId();
      if (pid === targetRootId) return true;
      if (!visited[pid]) {
        visited[pid] = true;
        queue.push({ node: p, depth: current.depth + 1 });
      }
    }
  }
  return false;
}

function getSharedSecret_() {
  var prop = PropertiesService.getScriptProperties().getProperty('SHARED_SECRET');
  if (prop && prop.trim()) return prop.trim();
  return FALLBACK_SHARED_SECRET.trim();
}

/**
 * Resolves the server-pinned archive root folder so callers can never shift containment
 * to arbitrary top-level folders in Google Drive even if the Worker or secret is compromised.
 */
function resolvePinnedRootFolder_(requestedName, createIfMissing) {
  var props = PropertiesService.getScriptProperties();
  var pinnedId = (props.getProperty('ALLOWED_ROOT_FOLDER_ID') || '').trim();
  if (pinnedId) {
    try {
      return { ok: true, folder: DriveApp.getFolderById(pinnedId) };
    } catch (_e) {
      return { ok: false, error: 'Pinned ALLOWED_ROOT_FOLDER_ID not found' };
    }
  }

  var pinnedName = (props.getProperty('ALLOWED_ROOT_FOLDER_NAME') || DEFAULT_ROOT_FOLDER_NAME).trim();
  var reqName = String(requestedName || pinnedName).trim();
  if (reqName !== pinnedName) {
    return {
      ok: false,
      error:
        'Access denied: rootFolderName must match pinned folder "' +
        pinnedName +
        '" (update Script Property ALLOWED_ROOT_FOLDER_NAME to change it)',
    };
  }
  var folder = createIfMissing
    ? getOrCreateFolder_(DriveApp.getRootFolder(), pinnedName)
    : findFolder_(DriveApp.getRootFolder(), pinnedName);
  return { ok: true, folder: folder };
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function bytesToHex_(bytes) {
  return bytes
    .map(function (b) {
      return ('0' + (b & 0xff).toString(16)).slice(-2);
    })
    .join('');
}

function timingSafeEqual_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function verifyFullPayloadHmac_(body) {
  var secret = getSharedSecret_();
  if (!secret || secret === 'PASTE_YOUR_SHARED_SECRET_HERE') {
    return { ok: false, error: 'SHARED_SECRET is not configured in Google Apps Script' };
  }
  var auth = body && typeof body === 'object' ? body.auth : null;
  if (
    !auth ||
    typeof auth !== 'object' ||
    typeof auth.timestamp !== 'number' ||
    typeof auth.signature !== 'string' ||
    typeof auth.nonce !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,128}$/.test(auth.nonce)
  ) {
    return { ok: false, error: 'Missing or invalid HMAC auth object (upgrade bridge client)' };
  }
  var nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - auth.timestamp) > ANTI_REPLAY_WINDOW_SEC) {
    return { ok: false, error: 'Request timestamp outside 5-minute anti-replay window' };
  }

  // Reconstruct unsigned payload (all keys except "auth") and hash deterministically
  var unsigned = {};
  var keys = Object.keys(body);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k !== 'auth') {
      unsigned[k] = body[k];
    }
  }
  var bodyHash = sha256Hex_(canonicalJson_(unsigned));
  var canonicalMessage =
    auth.timestamp + '.' + auth.nonce + '.' + String(body.action || '') + '.' + bodyHash;

  var expectedBytes = Utilities.computeHmacSha256Signature(
    canonicalMessage,
    secret,
    Utilities.Charset.UTF_8,
  );
  var expectedHex = bytesToHex_(expectedBytes);
  if (!timingSafeEqual_(auth.signature.toLowerCase(), expectedHex.toLowerCase())) {
    return { ok: false, error: 'Invalid HMAC signature' };
  }

  // Prevent replay attacks atomically using ScriptLock + ScriptCache (checked AFTER HMAC succeeds
  // so unauthenticated callers cannot hold locks or pollute the nonce cache)
  var cache = CacheService.getScriptCache();
  var nonceKey = 'mbz_nonce_' + auth.nonce;
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    locked = lock.tryLock(5000);
    if (!locked) {
      return { ok: false, error: 'Bridge busy, please retry' };
    }
    if (cache && cache.get(nonceKey)) {
      return { ok: false, error: 'Replayed request nonce rejected' };
    }
    if (cache) {
      cache.put(nonceKey, '1', ANTI_REPLAY_WINDOW_SEC + 60);
    }
  } finally {
    if (locked) {
      lock.releaseLock();
    }
  }
  return { ok: true };
}

function getOrCreateFolder_(parent, name) {
  var safe = String(name || 'unnamed')
    .replace(/[/\\:*?"<>|]+/g, '_')
    .trim()
    .slice(0, 80);
  if (!safe) safe = 'unnamed';
  var iter = parent.getFoldersByName(safe);
  if (iter.hasNext()) return iter.next();
  return parent.createFolder(safe);
}

function findFolder_(parent, name) {
  var iter = parent.getFoldersByName(name);
  return iter.hasNext() ? iter.next() : null;
}

function sanitizeFilePart_(text, maxLen) {
  var cleaned = String(text || 'no-subject')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) cleaned = 'no-subject';
  return cleaned.slice(0, maxLen || 60);
}

function fileExistsInFolder_(folder, filename) {
  return folder.getFilesByName(filename).hasNext();
}

function listAllArchives_(rootFolder) {
  var items = [];
  var domainIter = rootFolder.getFolders();
  while (domainIter.hasNext()) {
    var domainDir = domainIter.next();
    var domainName = domainDir.getName();
    if (domainName === BACKUP_FOLDER_NAME) continue;

    var yearIter = domainDir.getFolders();
    while (yearIter.hasNext()) {
      var yearDir = yearIter.next();
      var monthIter = yearDir.getFolders();
      while (monthIter.hasNext()) {
        var monthDir = monthIter.next();
        var dirIter = monthDir.getFolders();
        while (dirIter.hasNext()) {
          var leafDir = dirIter.next();
          var dirName = leafDir.getName();
          if (dirName !== 'inbound' && dirName !== 'outbound') continue;

          var filesByName = {};
          var fileIter = leafDir.getFiles();
          while (fileIter.hasNext()) {
            var f = fileIter.next();
            filesByName[f.getName()] = f;
          }

          var names = Object.keys(filesByName);
          for (var i = 0; i < names.length; i++) {
            var fname = names[i];
            if (fname.slice(-5) !== '.json') continue;
            var prefix = fname.slice(0, -5);
            var emlFile = filesByName[prefix + '.eml'] || null;
            items.push({
              jsonFileId: filesByName[fname].getId(),
              emlFileId: emlFile ? emlFile.getId() : null,
              folderId: leafDir.getId(),
              prefix: prefix,
              domain: domainName,
              direction: dirName,
            });
          }
        }
      }
    }
  }
  items.sort(function (a, b) {
    return a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0;
  });
  return items;
}

function doGet() {
  // Minimal health response — do not advertise internal capabilities or version publicly
  return jsonOut_({ ok: true });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: 'Empty request body' });
    }

    var body = JSON.parse(e.postData.contents);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonOut_({ ok: false, error: 'Invalid JSON request body' });
    }

    // Verify full-payload HMAC-SHA256 + anti-replay nonce BEFORE dispatching any action
    var authCheck = verifyFullPayloadHmac_(body);
    if (!authCheck.ok) {
      return jsonOut_(authCheck);
    }

    var action = body.action;
    var requestedRootFolderName = body.rootFolderName || DEFAULT_ROOT_FOLDER_NAME;

    if (action === 'ping') {
      var pinnedPing = resolvePinnedRootFolder_(requestedRootFolderName, true);
      if (!pinnedPing.ok) return jsonOut_({ ok: false, error: pinnedPing.error });
      var rootFolder = pinnedPing.folder;
      var accountEmail = '';
      try {
        accountEmail = Session.getActiveUser().getEmail() || '';
      } catch (_ignored) {}

      return jsonOut_({
        ok: true,
        message: 'Connected to Google Drive folder "' + rootFolder.getName() + '"',
        rootFolderUrl: rootFolder.getUrl(),
        folderUrl: rootFolder.getUrl(),
        accountEmail: accountEmail,
      });
    }

    if (action === 'archive_email') {
      var pinnedArch = resolvePinnedRootFolder_(requestedRootFolderName, true);
      if (!pinnedArch.ok) return jsonOut_({ ok: false, error: pinnedArch.error });

      var messageId = String(body.messageId || '');
      var direction = body.direction === 'outbound' ? 'outbound' : 'inbound';
      var domain = String(body.domain || 'unassigned.local').toLowerCase().trim();
      if (!domain || domain === BACKUP_FOLDER_NAME || domain === '.' || domain === '..') {
        domain = 'unassigned.local';
      }

      var sentDate = body.sentAt ? new Date(body.sentAt) : new Date();
      if (isNaN(sentDate.getTime())) sentDate = new Date();
      var year = String(sentDate.getUTCFullYear());
      var month = ('0' + (sentDate.getUTCMonth() + 1)).slice(-2);
      var day = ('0' + sentDate.getUTCDate()).slice(-2);
      var hh = ('0' + sentDate.getUTCHours()).slice(-2);
      var mm = ('0' + sentDate.getUTCMinutes()).slice(-2);

      // Folder tree: <pinned archive root> / <domain> / <YYYY> / <MM> / <inbound|outbound>
      var root = pinnedArch.folder;
      var domainDir = getOrCreateFolder_(root, domain);
      var yearDir = getOrCreateFolder_(domainDir, year);
      var monthDir = getOrCreateFolder_(yearDir, month);
      var dirFolder = getOrCreateFolder_(monthDir, direction);

      var shortId = messageId.replace(/^msg_/, '').slice(0, 8) || 'mail';
      var subjectSlug = sanitizeFilePart_(body.subject, 50);
      var prefix = year + '-' + month + '-' + day + '_' + hh + mm + '_' + subjectSlug + '_' + shortId;

      var jsonFilename = prefix + '.json';
      var emlFilename = prefix + '.eml';
      var emlFileId = null;

      // 1. Write metadata + text JSON (idempotent check)
      if (!fileExistsInFolder_(dirFolder, jsonFilename)) {
        dirFolder.createFile(
          jsonFilename,
          JSON.stringify(body.metadata || {}, null, 2),
          MimeType.PLAIN_TEXT,
        );
      }

      // 2. Write raw .eml archive
      if (body.emlBase64) {
        var existingEml = dirFolder.getFilesByName(emlFilename);
        if (existingEml.hasNext()) {
          emlFileId = existingEml.next().getId();
        } else {
          var emlBytes = Utilities.base64Decode(body.emlBase64);
          var emlBlob = Utilities.newBlob(emlBytes, 'message/rfc822', emlFilename);
          emlFileId = dirFolder.createFile(emlBlob).getId();
        }
      }

      // 3. Write original attachments into attachments/ subfolder
      var attachments = Array.isArray(body.attachments) ? body.attachments : [];
      if (attachments.length > 0) {
        var attFolder = getOrCreateFolder_(dirFolder, 'attachments');
        for (var i = 0; i < attachments.length; i++) {
          var att = attachments[i];
          if (!att || !att.contentBase64) continue;
          var attName = shortId + '_' + sanitizeFilePart_(att.filename || 'attachment.bin', 120);
          if (!fileExistsInFolder_(attFolder, attName)) {
            var attBytes = Utilities.base64Decode(att.contentBase64);
            var attBlob = Utilities.newBlob(
              attBytes,
              att.mimeType || 'application/octet-stream',
              attName,
            );
            attFolder.createFile(attBlob);
          }
        }
      }

      return jsonOut_({
        ok: true,
        rootFolderUrl: root.getUrl(),
        folderUrl: dirFolder.getUrl(),
        emlFileId: emlFileId,
      });
    }

    if (action === 'backup_metadata') {
      var pinnedM = resolvePinnedRootFolder_(requestedRootFolderName, true);
      if (!pinnedM.ok) return jsonOut_({ ok: false, error: pinnedM.error });
      var rootM = pinnedM.folder;
      var backupDir = getOrCreateFolder_(rootM, BACKUP_FOLDER_NAME);
      var content = JSON.stringify(body.snapshot || {}, null, 2);
      var existingMeta = backupDir.getFilesByName(METADATA_FILENAME);
      var metaFile;
      if (existingMeta.hasNext()) {
        metaFile = existingMeta.next();
        metaFile.setContent(content);
      } else {
        metaFile = backupDir.createFile(METADATA_FILENAME, content, MimeType.PLAIN_TEXT);
      }

      return jsonOut_({
        ok: true,
        rootFolderUrl: rootM.getUrl(),
        fileUrl: metaFile.getUrl(),
      });
    }

    if (action === 'get_metadata') {
      var pinnedGM = resolvePinnedRootFolder_(requestedRootFolderName, false);
      if (!pinnedGM.ok) return jsonOut_({ ok: false, error: pinnedGM.error });
      var rootGM = pinnedGM.folder;
      if (!rootGM) return jsonOut_({ ok: true, found: false, snapshot: null });
      var bDir = findFolder_(rootGM, BACKUP_FOLDER_NAME);
      if (!bDir) return jsonOut_({ ok: true, found: false, snapshot: null });
      var mIter = bDir.getFilesByName(METADATA_FILENAME);
      if (!mIter.hasNext()) return jsonOut_({ ok: true, found: false, snapshot: null });

      var metaObj = mIter.next();
      if (metaObj.getSize() > MAX_JSON_FILE_BYTES) {
        return jsonOut_({ ok: false, error: 'Metadata snapshot exceeds maximum allowed size' });
      }
      var rawMeta = metaObj.getBlob().getDataAsString('UTF-8');
      return jsonOut_({
        ok: true,
        found: true,
        snapshot: JSON.parse(rawMeta),
      });
    }

    if (action === 'list_archives') {
      var pinnedL = resolvePinnedRootFolder_(requestedRootFolderName, false);
      if (!pinnedL.ok) return jsonOut_({ ok: false, error: pinnedL.error });
      var rootL = pinnedL.folder;
      if (!rootL) {
        return jsonOut_({ ok: true, total: 0, items: [], remaining: 0 });
      }

      var all = listAllArchives_(rootL);
      var offset = Math.max(0, Number(body.offset) || 0);
      var limit = Math.max(1, Math.min(20, Number(body.limit) || 5));
      var slice = all.slice(offset, offset + limit);
      var remaining = Math.max(0, all.length - (offset + slice.length));

      return jsonOut_({
        ok: true,
        total: all.length,
        items: slice,
        remaining: remaining,
      });
    }

    if (action === 'get_archive') {
      var jsonFileId = String(body.jsonFileId || '');
      if (!jsonFileId) return jsonOut_({ ok: false, error: 'Missing jsonFileId' });

      // Enforce strict containment inside the server-pinned archive rootFolder
      var pinnedGA = resolvePinnedRootFolder_(requestedRootFolderName, false);
      if (!pinnedGA.ok) return jsonOut_({ ok: false, error: pinnedGA.error });
      var rootGA = pinnedGA.folder;
      if (!rootGA) {
        return jsonOut_({ ok: false, error: 'Archive root folder not found' });
      }
      var rootId = rootGA.getId();

      var jsonFile = DriveApp.getFileById(jsonFileId);
      if (!isDescendantOf_(jsonFile, rootId)) {
        return jsonOut_({ ok: false, error: 'Access denied: file outside archive root folder' });
      }
      if (jsonFile.getSize() > MAX_JSON_FILE_BYTES) {
        return jsonOut_({ ok: false, error: 'Archive JSON exceeds maximum allowed size' });
      }
      var metadata = JSON.parse(jsonFile.getBlob().getDataAsString('UTF-8'));

      var emlBase64 = null;
      if (body.emlFileId) {
        try {
          var emlFile = DriveApp.getFileById(String(body.emlFileId));
          if (!isDescendantOf_(emlFile, rootId)) {
            return jsonOut_({ ok: false, error: 'Access denied: emlFileId outside archive root folder' });
          }
          if (emlFile.getSize() <= MAX_RESTORE_ATTACHMENT_BYTES) {
            emlBase64 = Utilities.base64Encode(emlFile.getBlob().getBytes());
          }
        } catch (_emlErr) {}
      }

      var restoredAtts = [];
      if (body.folderId && metadata && metadata.messageId) {
        try {
          var leaf = DriveApp.getFolderById(String(body.folderId));
          if (!isDescendantOf_(leaf, rootId)) {
            return jsonOut_({ ok: false, error: 'Access denied: folderId outside archive root folder' });
          }
          var attSub = findFolder_(leaf, 'attachments');
          if (attSub) {
            var shortPrefix = String(metadata.messageId).replace(/^msg_/, '').slice(0, 8) + '_';
            var attIter = attSub.getFiles();
            var totalBytes = 0;
            while (attIter.hasNext()) {
              var af = attIter.next();
              var afName = af.getName();
              if (afName.indexOf(shortPrefix) !== 0) continue;
              var afSize = af.getSize();
              if (totalBytes + afSize > MAX_RESTORE_ATTACHMENT_BYTES) continue;
              totalBytes += afSize;
              restoredAtts.push({
                filename: afName.slice(shortPrefix.length) || afName,
                mimeType: af.getMimeType() || 'application/octet-stream',
                sizeBytes: afSize,
                contentBase64: Utilities.base64Encode(af.getBlob().getBytes()),
              });
            }
          }
        } catch (_attErr) {}
      }

      return jsonOut_({
        ok: true,
        metadata: metadata,
        emlBase64: emlBase64,
        attachments: restoredAtts,
      });
    }

    return jsonOut_({ ok: false, error: 'Unsupported action' });
  } catch (_err) {
    return jsonOut_({
      ok: false,
      error: 'Unexpected Apps Script error',
    });
  }
}
