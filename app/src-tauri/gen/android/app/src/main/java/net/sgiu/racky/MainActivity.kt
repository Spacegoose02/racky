package net.sgiu.racky

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import org.json.JSONObject

/**
 * Racky's Android activity. Besides the Tauri webview it handles "Share to Racky": text and links
 * shared from other apps are handed to the page (window.__rackyShare in web/src/appBridge.ts),
 * which puts them in the memo box.
 */
class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private val pending = mutableListOf<String>()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    handleShare(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleShare(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    pending.forEach { deliver(it, 0) }
    pending.clear()
  }

  private fun handleShare(intent: Intent?) {
    if (intent?.action != Intent.ACTION_SEND) return
    val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: ""
    intent.action = null // handle once, not again when the activity is recreated
    val json = JSONObject().put("text", text).put("subject", subject).toString()
    if (webView == null) pending.add(json) else deliver(json, 0)
  }

  /** Wait until the page has loaded Racky's bridge, then pass the shared text in. */
  private fun deliver(json: String, attempt: Int) {
    val view = webView ?: return
    view.post {
      view.evaluateJavascript("typeof window.__rackyShare") { kind ->
        if (kind == "\"function\"") view.evaluateJavascript("window.__rackyShare($json)", null)
        else if (attempt < 60) view.postDelayed({ deliver(json, attempt + 1) }, 500)
      }
    }
  }
}
