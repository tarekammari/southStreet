package tech.zayd1.kovo

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    companion object {
        @Volatile var visible = false
        var current: MainActivity? = null
    }

    private lateinit var web: WebView
    private val site = Uri.parse(BuildConfig.SITE)
    private var pendingPermission: PermissionRequest? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var inCall = false

    private val askMedia = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
        val req = pendingPermission ?: return@registerForActivityResult
        pendingPermission = null
        val ok = req.resources.filter {
            (it == PermissionRequest.RESOURCE_AUDIO_CAPTURE && res[Manifest.permission.RECORD_AUDIO] != false && has(Manifest.permission.RECORD_AUDIO)) ||
                (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE && res[Manifest.permission.CAMERA] != false && has(Manifest.permission.CAMERA))
        }
        if (ok.isEmpty()) req.deny() else req.grant(ok.toTypedArray())
    }
    private val askNotif = registerForActivityResult(ActivityResultContracts.RequestPermission()) { fullScreenCheck() }
    private val pickFile = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        fileCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        fileCallback = null
    }

    private fun has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = this
        window.statusBarColor = Color.WHITE
        web = WebView(this)
        setContentView(web)
        CookieManager.getInstance().setAcceptCookie(true)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            allowFileAccess = false
            allowContentAccess = false
            userAgentString = "$userAgentString KovoAndroid/${BuildConfig.VERSION_NAME}"
        }
        web.addJavascriptInterface(Bridge(), "KovoAndroid")
        web.setDownloadListener { url, _, _, _, _ -> openOutside(Uri.parse(url)) }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val u = req.url
                if (u.host != site.host) { openOutside(u); return true }
                // The app update (an APK) is downloaded and installed by Android, outside the app.
                if (u.path?.startsWith("/download/") == true) { openOutside(u); return true }
                // Google does not allow its sign-in page inside apps: open it in the browser; it comes back
                // to the app with a one-time link (kovo://auth?t=…).
                if (u.path == "/auth/google") { openOutside(u.buildUpon().appendQueryParameter("app", "1").build()); return true }
                return false
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val need = mutableListOf<String>()
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && !has(Manifest.permission.RECORD_AUDIO)) need += Manifest.permission.RECORD_AUDIO
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && !has(Manifest.permission.CAMERA)) need += Manifest.permission.CAMERA
                    if (need.isEmpty()) {
                        request.grant(request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }.toTypedArray())
                    } else { pendingPermission = request; askMedia.launch(need.toTypedArray()) }
                }
            }
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                pickFile.launch(params.acceptTypes.firstOrNull { it.isNotBlank() } ?: "image/*")
                return true
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.kovoBack ? window.kovoBack() : false") { handled ->
                    if (handled != "true") { if (web.canGoBack()) web.goBack() else moveTaskToBack(true) }
                }
            }
        })
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(urlFor(intent) ?: BuildConfig.SITE)
        askNotifications()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        urlFor(intent)?.let { web.loadUrl(it) }
    }

    /** Where to go for a launch: sign-in hand-back, sign-in / invite link, Answer, or a chat. */
    private fun urlFor(i: Intent?): String? {
        i ?: return null
        i.getStringExtra("answer")?.let { id ->
            setShowWhenLocked(true); setTurnScreenOn(true)
            return "${BuildConfig.SITE}/?answer=${Uri.encode(id)}"
        }
        i.getStringExtra("chat")?.let { return "${BuildConfig.SITE}/?chat=${Uri.encode(it)}" }
        val d = i.data ?: return null
        if (d.scheme == "kovo" && d.host == "auth") {
            val t = d.getQueryParameter("t") ?: return null
            return "${BuildConfig.SITE}/auth/link?t=${Uri.encode(t)}"
        }
        if (d.scheme == "https" && d.host == site.host) return d.toString()
        return null
    }

    private fun openOutside(u: Uri) {
        try { CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, u) }
        catch (_: Exception) { try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) { } }
    }

    private fun askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) askNotif.launch(Manifest.permission.POST_NOTIFICATIONS)
        else fullScreenCheck()
    }

    // Android 14+: the full-screen ringing screen needs the user's OK once.
    private fun fullScreenCheck() {
        if (Build.VERSION.SDK_INT < 34) return
        val nm = getSystemService(NotificationManager::class.java)
        val prefs = getSharedPreferences(KovoApp.PREFS, MODE_PRIVATE)
        if (nm.canUseFullScreenIntent() || prefs.getBoolean("fsi_asked", false)) return
        prefs.edit().putBoolean("fsi_asked", true).apply()
        AlertDialog.Builder(this)
            .setTitle(R.string.fsi_title).setMessage(R.string.fsi_text)
            .setPositiveButton(R.string.fsi_open) { _, _ ->
                try { startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName"))) } catch (_: Exception) { }
            }
            .setNegativeButton(R.string.later, null).show()
    }

    fun sendTokenToPage(token: String) = runOnUiThread {
        web.evaluateJavascript("window.kovoPushToken && window.kovoPushToken(${JSONObject.quote(token)})", null)
    }

    override fun onResume() {
        super.onResume(); visible = true
        web.onResume()
        Calls.stop(this, "")      // KOVO is open: its own screen handles a ringing call
    }

    override fun onPause() {
        visible = false
        // During a call the page must keep running (sound, video) with the screen off.
        if (!inCall) web.onPause()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }

    override fun onDestroy() {
        if (current === this) current = null
        stopService(Intent(this, CallService::class.java))
        web.destroy()
        super.onDestroy()
    }

    /** window.KovoAndroid in the page. */
    inner class Bridge {
        @JavascriptInterface fun pushToken(): String = KovoApp.token(this@MainActivity)
        @JavascriptInterface fun pushReady(): Boolean = KovoApp.pushConfigured()
        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
        @JavascriptInterface fun setRingtone(id: String) = KovoApp.setRing(this@MainActivity, id)
        @JavascriptInterface fun callState(active: Boolean, video: Boolean) = runOnUiThread {
            inCall = active
            val svc = Intent(this@MainActivity, CallService::class.java).putExtra("video", video)
            if (active) { ContextCompat.startForegroundService(this@MainActivity, svc); CallAudio.start(this@MainActivity) }
            else { stopService(svc); CallAudio.stop(this@MainActivity); setShowWhenLocked(false); setTurnScreenOn(false) }
        }
        @JavascriptInterface fun setSpeaker(on: Boolean) = runOnUiThread { CallAudio.speaker(this@MainActivity, on) }
    }
}
