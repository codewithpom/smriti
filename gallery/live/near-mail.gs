/**
 * Near You: login alert mail. A Google Apps Script web app, not part of the Worker.
 *
 * Setup
 * 1. Go to script.google.com, New project. Replace the code with this file.
 * 2. Project Settings > Script properties: add NEAR_MAIL_KEY with a random value
 *    (for example 32 random bytes in base64). Keep the same value for step 4.
 * 3. Deploy > New deployment > type Web app. Execute as: Me. Who has access: Anyone.
 *    Deploy, approve the mail permission once, and copy the web app URL.
 * 4. In gallery/live run:
 *      npx wrangler secret put NEAR_MAIL_URL     (paste the URL from step 3)
 *      npx wrangler secret put NEAR_MAIL_KEY     (paste the key from step 2)
 *
 * Limits: a consumer Gmail account can send about 100 recipients a day with MailApp.
 * This script allows at most 5 mails to one address per day.
 *
 * The script answers "ok" to every request, so it never shows whether a key or an
 * address was right. It keeps no log and stores only a daily count per address, under a hash.
 */

var MAX_MAILS_PER_DAY = 5;
var MAIL_TO = /^rkmv\d{4,6}@gmail\.com$/;

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var expected = PropertiesService.getScriptProperties().getProperty('NEAR_MAIL_KEY') || '';
    if (!expected || !sameText(String(body.key || ''), expected)) return reply();
    var to = typeof body.to === 'string' ? body.to : '';
    if (!MAIL_TO.test(to)) return reply();
    if (!takeSlot(to)) return reply();
    var when = Number(body.when);
    var at = isFinite(when) && when > 0 ? new Date(when) : new Date();
    MailApp.sendEmail({
      to: to,
      subject: 'Smriti: your help password was used',
      body: mailText(at)
    });
  } catch (err) {
    // Silent on purpose: no details go back to the caller or into any log.
  }
  return reply();
}

function reply() {
  return ContentService.createTextOutput('ok').setMimeType(ContentService.MimeType.TEXT);
}

function mailText(at) {
  var when = Utilities.formatDate(at, 'Asia/Kolkata', 'd MMM yyyy, HH:mm') + ' (India time)';
  return [
    'Your Near You help password was used to sign in at ' + when + '.',
    '',
    'If this was not you, sign in to Smriti with Google and change the help password under Near You.',
    '',
    'Smriti'
  ].join('\n');
}

// At most MAX_MAILS_PER_DAY mails to one address per India day. The address is only a hash in the key.
function takeSlot(to) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;
  try {
    var day = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyyMMdd');
    var key = 'mail:' + digestHex(to.toLowerCase());
    var props = PropertiesService.getScriptProperties();
    var stored = (props.getProperty(key) || '').split(':');
    var count = stored[0] === day ? Number(stored[1]) || 0 : 0;
    if (count >= MAX_MAILS_PER_DAY) return false;
    props.setProperty(key, day + ':' + (count + 1));
    return true;
  } finally {
    lock.releaseLock();
  }
}

function digestHex(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

// Compares two strings without stopping at the first difference.
function sameText(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
