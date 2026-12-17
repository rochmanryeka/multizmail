/**
 * MultiZmail — Google Drive Archive Sync Bridge (Google Apps Script)
 *
 * Setup (2 minutes, 100% Free, never expires):
 * 1. Open https://script.google.com while signed into your Google account (e.g. zavigrid@gmail.com)
 * 2. Click "New project", name it "MultiZmail Drive Sync", and paste this entire file into Code.gs
 * 3. Replace PASTE_YOUR_SHARED_SECRET_HERE below with the secret generated in MultiZmail
 *    (or save it under Project Settings -> Script Properties -> SHARED_SECRET)
 * 4. Click Deploy -> New deployment -> Select type: Web app
 *    - Execute as: Me (zavigrid@gmail.com)
 *    - Who has access: Anyone  (all POST requests are protected by HMAC-SHA256 + 5-min anti-replay)
 * 5. Authorize Drive access, copy the Web App URL (https://script.google.com/macros/s/.../exec),
 *    and paste it into MultiZmail -> Settings -> Google Drive.
 */

const FALLBACK_SHARED_SECRET = 'PASTE_YOUR_SHARED_SECRET_HERE';
const ANTI_REPLAY_WINDOW_SEC = 300; // 5 minutes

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

function doGet() {
  return jsonOut_({
    ok: true,
    service: 'MultiZmail Google Drive Bridge',
    hint: 'Send signed POST requests from MultiZmail Cloud Worker.',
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

    return jsonOut_({ ok: false, error: 'Unsupported action: ' + String(action) });
  } catch (err) {
    return jsonOut_({
      ok: false,
      error: err && err.message ? String(err.message) : 'Unexpected Apps Script error',
    });
  }
}
