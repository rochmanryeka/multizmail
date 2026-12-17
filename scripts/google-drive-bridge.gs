/**
 * MultiZmail — Google Drive Archive Sync & Restore Bridge (Google Apps Script)
 *
 * Setup / Update (2 minutes, 100% Free, never expires):
 * 1. Open https://script.google.com while signed into your Google account (e.g. zavigrid@gmail.com)
 * 2. Paste this entire file into Code.gs and set FALLBACK_SHARED_SECRET (or Script Property SHARED_SECRET)
 * 3. First time: Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone)
 *    Updating existing deployment: Deploy -> Manage deployments -> Edit (pencil) -> Version: New version -> Deploy
 *    (Updating in-place keeps your exact same /exec URL!)
 */

const FALLBACK_SHARED_SECRET = 'PASTE_YOUR_SHARED_SECRET_HERE';
const ANTI_REPLAY_WINDOW_SEC = 300; // 5 minutes
const BACKUP_FOLDER_NAME = '_backup';
const METADATA_FILENAME = 'workspace-meta.json';
const MAX_RESTORE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function getSharedSecret_() {
  var prop = PropertiesService.getScriptProperties().getProperty('SHARED_SECRET');
  if (prop && prop.trim()) return prop.trim();
  return FALLBACK_SHARED_SECRET.trim();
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

function verifyHmac_(auth, canonicalMessage) {
  var secret = getSharedSecret_();
  if (!secret || secret === 'PASTE_YOUR_SHARED_SECRET_HERE') {
    return { ok: false, error: 'SHARED_SECRET is not configured in Google Apps Script' };
  }
  if (!auth || typeof auth.timestamp !== 'number' || typeof auth.signature !== 'string') {
    return { ok: false, error: 'Missing HMAC auth object' };
  }
  var nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - auth.timestamp) > ANTI_REPLAY_WINDOW_SEC) {
    return { ok: false, error: 'Request timestamp outside 5-minute anti-replay window' };
  }
  var expectedBytes = Utilities.computeHmacSha256Signature(
    canonicalMessage,
    secret,
    Utilities.Charset.UTF_8,
  );
  var expectedHex = bytesToHex_(expectedBytes);
  if (!timingSafeEqual_(auth.signature.toLowerCase(), expectedHex.toLowerCase())) {
    return { ok: false, error: 'Invalid HMAC signature' };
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
  return jsonOut_({
    ok: true,
    service: 'MultiZmail Google Drive Bridge',
    version: 2,
    capabilities: ['ping', 'archive_email', 'backup_metadata', 'get_metadata', 'list_archives', 'get_archive'],
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: 'Empty request body' });
    }

    var body = JSON.parse(e.postData.contents);
    var action = body.action;
    var rootFolderName = body.rootFolderName || 'MultiZmail Archive';

    if (action === 'ping') {
      var pingCanonical = body.auth.timestamp + '.ping.' + rootFolderName;
      var pingCheck = verifyHmac_(body.auth, pingCanonical);
      if (!pingCheck.ok) return jsonOut_(pingCheck);

      var rootFolder = getOrCreateFolder_(DriveApp.getRootFolder(), rootFolderName);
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
      var messageId = String(body.messageId || '');
      var direction = body.direction === 'outbound' ? 'outbound' : 'inbound';
      var domain = String(body.domain || 'unassigned.local').toLowerCase();
      var canonical =
        body.auth.timestamp + '.archive_email.' + messageId + '.' + direction + '.' + domain;
      var authCheck = verifyHmac_(body.auth, canonical);
      if (!authCheck.ok) return jsonOut_(authCheck);

      var sentDate = body.sentAt ? new Date(body.sentAt) : new Date();
      if (isNaN(sentDate.getTime())) sentDate = new Date();
      var year = String(sentDate.getUTCFullYear());
      var month = ('0' + (sentDate.getUTCMonth() + 1)).slice(-2);
      var day = ('0' + sentDate.getUTCDate()).slice(-2);
      var hh = ('0' + sentDate.getUTCHours()).slice(-2);
      var mm = ('0' + sentDate.getUTCMinutes()).slice(-2);

      // Folder tree: MultiZmail Archive / <domain> / <YYYY> / <MM> / <inbound|outbound>
      var root = getOrCreateFolder_(DriveApp.getRootFolder(), rootFolderName);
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
      var metaCanonical = body.auth.timestamp + '.backup_metadata.' + rootFolderName;
      var metaCheck = verifyHmac_(body.auth, metaCanonical);
      if (!metaCheck.ok) return jsonOut_(metaCheck);

      var rootM = getOrCreateFolder_(DriveApp.getRootFolder(), rootFolderName);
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
      var gmCanonical = body.auth.timestamp + '.get_metadata.' + rootFolderName;
      var gmCheck = verifyHmac_(body.auth, gmCanonical);
      if (!gmCheck.ok) return jsonOut_(gmCheck);

      var rootGM = findFolder_(DriveApp.getRootFolder(), rootFolderName);
      if (!rootGM) return jsonOut_({ ok: true, found: false, snapshot: null });
      var bDir = findFolder_(rootGM, BACKUP_FOLDER_NAME);
      if (!bDir) return jsonOut_({ ok: true, found: false, snapshot: null });
      var mIter = bDir.getFilesByName(METADATA_FILENAME);
      if (!mIter.hasNext()) return jsonOut_({ ok: true, found: false, snapshot: null });

      var rawMeta = mIter.next().getBlob().getDataAsString('UTF-8');
      return jsonOut_({
        ok: true,
        found: true,
        snapshot: JSON.parse(rawMeta),
      });
    }

    if (action === 'list_archives') {
      var listCanonical = body.auth.timestamp + '.list_archives.' + rootFolderName;
      var listCheck = verifyHmac_(body.auth, listCanonical);
      if (!listCheck.ok) return jsonOut_(listCheck);

      var rootL = findFolder_(DriveApp.getRootFolder(), rootFolderName);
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
      var gaCanonical = body.auth.timestamp + '.get_archive.' + jsonFileId;
      var gaCheck = verifyHmac_(body.auth, gaCanonical);
      if (!gaCheck.ok) return jsonOut_(gaCheck);
      if (!jsonFileId) return jsonOut_({ ok: false, error: 'Missing jsonFileId' });

      var jsonFile = DriveApp.getFileById(jsonFileId);
      var metadata = JSON.parse(jsonFile.getBlob().getDataAsString('UTF-8'));

      var emlBase64 = null;
      if (body.emlFileId) {
        try {
          var emlFile = DriveApp.getFileById(String(body.emlFileId));
          if (emlFile.getSize() <= MAX_RESTORE_ATTACHMENT_BYTES) {
            emlBase64 = Utilities.base64Encode(emlFile.getBlob().getBytes());
          }
        } catch (_emlErr) {}
      }

      var restoredAtts = [];
      if (body.folderId && metadata && metadata.messageId) {
        try {
          var leaf = DriveApp.getFolderById(String(body.folderId));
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

    return jsonOut_({ ok: false, error: 'Unsupported action: ' + String(action) });
  } catch (err) {
    return jsonOut_({
      ok: false,
      error: err && err.message ? String(err.message) : 'Unexpected Apps Script error',
    });
  }
}
