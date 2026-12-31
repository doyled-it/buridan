// Pure helpers for the Android share target that saves without bringing the app to the front.
const { INBOX_DIR_NAME } = require('../src/identity');

const ACTIVITY_NAME = '.ShareReceiverActivity';

/**
 * Kotlin source of a UI-less activity: it receives ACTION_SEND text/plain, writes one JSON inbox item to
 * the app files folder (the same folder Expo's Paths.document points to), shows a toast and finishes.
 * @param {string} packageName
 * @returns {string}
 */
function shareActivityKotlin(packageName) {
  return `package ${packageName}

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.UUID

// Added by plugins/withAndroidShareActivity.js (smoke build only).
// Saves a shared text or link into the inbox and closes, so the source app stays in front.
class ShareReceiverActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val saved = try {
      save(intent)
    } catch (e: Exception) {
      false
    }
    Toast.makeText(applicationContext, if (saved) "Saved to Buridan" else "Could not save", Toast.LENGTH_SHORT).show()
    finish()
  }

  private fun save(intent: Intent?): Boolean {
    if (intent == null || intent.action != Intent.ACTION_SEND) return false
    val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return false
    val title = intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: intent.getStringExtra(Intent.EXTRA_TITLE)
    val id = UUID.randomUUID().toString()
    val item = JSONObject()
    item.put("id", id)
    // Millisecond precision (3 fractional digits): newer Android can print 6 or 9, which Hermes may not parse.
    item.put("savedAt", Instant.ofEpochMilli(System.currentTimeMillis()).toString())
    item.put("name", if (title.isNullOrBlank()) text.lineSequence().first() else title)
    item.put("kind", if (text.startsWith("http://") || text.startsWith("https://")) "url" else "text")
    item.put("value", text)
    val dir = File(filesDir, "${INBOX_DIR_NAME}")
    if (!dir.exists() && !dir.mkdirs()) return false
    File(dir, "$id.json").writeText(item.toString())
    return true
  }
}
`;
}

/**
 * Manifest activity element. taskAffinity "" plus excludeFromRecents keep it out of the app's task, and the
 * translucent theme means nothing is drawn.
 */
function shareActivityManifestEntry() {
  return {
    $: {
      'android:name': ACTIVITY_NAME,
      'android:exported': 'true',
      'android:theme': '@android:style/Theme.Translucent.NoTitleBar',
      'android:excludeFromRecents': 'true',
      'android:noHistory': 'true',
      'android:taskAffinity': '',
    },
    'intent-filter': [
      {
        action: [{ $: { 'android:name': 'android.intent.action.SEND' } }],
        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
        data: [{ $: { 'android:mimeType': 'text/plain' } }],
      },
    ],
  };
}

module.exports = { ACTIVITY_NAME, shareActivityKotlin, shareActivityManifestEntry };
