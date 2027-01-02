package com.sachu.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException

/**
 * Hardware-accelerated WebView host for the built SACHU AI web app.
 * Serves local assets over https://appassets.androidplatform.net/ so ES modules,
 * Web Speech, camera/mic permissions, and device-local localStorage work reliably.
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var androidBridge: AndroidBridge
    private lateinit var errorOverlay: LinearLayout
    private lateinit var errorTextView: TextView
    private val errorLog = StringBuilder()
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var webPageLoaded = false
    private var pendingWakeTriggered = false
    private var pendingWakeIsLocked = false
    private var pendingStartEarpieceCall = false
    private var unlockReceiverRegistered = false
    private val batteryStatusReceiver = BatteryStatusReceiver()
    private var batteryStatusReceiverRegistered = false
    private var urgentAlertReceiverRegistered = false

    private val urgentAlertReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != ACTION_URGENT_ALERT) return
            val json = (intent.getStringExtra("alert_json")
                ?: context?.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
                    ?.getString(AndroidBridge.KEY_LATEST_URGENT_ALERT_JSON, ""))
                .orEmpty()
                .trim()
            if (json.isEmpty()) return
            if (this@MainActivity::webView.isInitialized && webPageLoaded) {
                val quoted = JSONObject.quote(json)
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.onSachuUrgentAlert && window.onSachuUrgentAlert($quoted);",
                        null
                    )
                }
            }
        }
    }

    private val userPresentReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_USER_PRESENT) {
                Log.i(TAG, "Device unlocked (ACTION_USER_PRESENT) — lifting Sachu AI lock guard.")
                pendingWakeIsLocked = false
                if (this@MainActivity::webView.isInitialized && webPageLoaded) {
                    runOnUiThread {
                        webView.evaluateJavascript("window.onDeviceUnlocked && window.onDeviceUnlocked();", null)
                    }
                }
            }
        }
    }

    private val baseRuntimePermissions = arrayOf(
        Manifest.permission.RECORD_AUDIO,
        Manifest.permission.CAMERA,
        Manifest.permission.READ_CONTACTS,
        Manifest.permission.WRITE_CONTACTS,
        Manifest.permission.READ_SMS,
        Manifest.permission.SEND_SMS,
        Manifest.permission.CALL_PHONE,
        Manifest.permission.READ_CALL_LOG,
        Manifest.permission.ANSWER_PHONE_CALLS,
        Manifest.permission.READ_PHONE_STATE,
        Manifest.permission.MODIFY_AUDIO_SETTINGS,
        Manifest.permission.READ_CALENDAR,
        Manifest.permission.WRITE_CALENDAR,
        Manifest.permission.ACCESS_FINE_LOCATION,
        Manifest.permission.ACCESS_COARSE_LOCATION
    )

    companion object {
        private const val TAG = "SachuWebView"
        private const val ASSET_HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://$ASSET_HOST/index.html"
        private const val BG_COLOR = "#050508"
        private const val REQ_PERMISSIONS = 1001
        private const val REQ_FILE_CHOOSER = 1002
        const val REQ_CALL_REDIRECTION_ROLE = 1003
        const val ACTION_URGENT_ALERT = "com.sachu.assistant.URGENT_ALERT"
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        configureLockScreenWakeFlags()

        // Ensure hardware volume buttons control assistant speech volume immediately
        volumeControlStream = AudioManager.STREAM_MUSIC

        requestCorePermissions()
        registerUnlockReceiver()
        registerUrgentAlertReceiver()
        BatteryStatusReceiver.warmUpTts(this)
        registerBatteryStatusReceiver()
        captureWakeIntent(intent)

        val rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor(BG_COLOR))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor(BG_COLOR))

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true // Permanent device-local localStorage for user API keys
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = true
                allowContentAccess = true
                @Suppress("DEPRECATION")
                allowFileAccessFromFileURLs = true
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = true
                cacheMode = WebSettings.LOAD_DEFAULT
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }

            androidBridge = AndroidBridge(this@MainActivity, this)
            addJavascriptInterface(androidBridge, "AndroidBridge")
            addJavascriptInterface(androidBridge, "Android")
            addJavascriptInterface(androidBridge, "SachuBridge")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest?
                ): WebResourceResponse? {
                    val uri = request?.url ?: return super.shouldInterceptRequest(view, request)
                    if (uri.host != ASSET_HOST) {
                        return super.shouldInterceptRequest(view, request)
                    }
                    return serveLocalAsset(uri.path ?: "/")
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    if (uri.host == ASSET_HOST || uri.scheme == "file" || uri.scheme == "about") {
                        return false
                    }
                    val scheme = uri.scheme?.lowercase().orEmpty()
                    if (scheme == "http" || scheme == "https") {
                        return try {
                            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(intent)
                            true
                        } catch (e: Exception) {
                            Log.w(TAG, "Failed to open external URL $uri: ${e.message}")
                            true
                        }
                    }
                    return try {
                        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(intent)
                        true
                    } catch (_: Exception) {
                        false
                    }
                }

                @Deprecated("Deprecated in Java")
                override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                    val raw = url?.trim().orEmpty()
                    if (raw.isEmpty()) return false
                    val uri = Uri.parse(raw)
                    if (uri.host == ASSET_HOST || uri.scheme == "file" || uri.scheme == "about") {
                        return false
                    }
                    val scheme = uri.scheme?.lowercase().orEmpty()
                    if (scheme == "http" || scheme == "https") {
                        return try {
                            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(intent)
                            true
                        } catch (_: Exception) {
                            true
                        }
                    }
                    return false
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    webPageLoaded = true
                    val powerOn = AndroidBridge.isMasterPowerOn(this@MainActivity)
                    view?.evaluateJavascript(
                        "window.onMasterPowerChanged && window.onMasterPowerChanged($powerOn);",
                        null
                    )
                    if (!powerOn) {
                        pendingWakeTriggered = false
                        if (pendingStartEarpieceCall) {
                            deliverEarpieceCallToWeb()
                            pendingStartEarpieceCall = false
                        }
                        return
                    }
                    if (pendingStartEarpieceCall) {
                        deliverEarpieceCallToWeb()
                        pendingStartEarpieceCall = false
                        pendingWakeTriggered = false
                    } else if (pendingWakeTriggered) {
                        deliverWakeStateToWeb(pendingWakeIsLocked)
                        pendingWakeTriggered = false
                    } else if (isKeyguardCurrentlyLocked()) {
                        view?.evaluateJavascript(
                            "window.onWakeTriggered && window.onWakeTriggered(true);",
                            null
                        )
                    }
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?
                ) {
                    val failingUrl = request?.url?.toString() ?: "unknown"
                    val isMainFrame = request?.isForMainFrame == true
                    val code = error?.errorCode ?: -1
                    val desc = error?.description?.toString() ?: "Unknown error"

                    // Ignore offline Google Fonts / favicon errors so offline mode stays clean
                    if (!isMainFrame && isNonCriticalExternalUrl(failingUrl)) {
                        Log.w(TAG, "Non-critical resource failed ($code): $failingUrl — $desc")
                        return
                    }

                    val msg = "Load error ($code) [${if (isMainFrame) "MAIN" else "RES"}]: $desc\nURL: $failingUrl"
                    Log.e(TAG, msg)
                    showDiagnosticError(msg)
                }

                override fun onReceivedHttpError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    errorResponse: WebResourceResponse?
                ) {
                    val failingUrl = request?.url?.toString() ?: "unknown"
                    val isMainFrame = request?.isForMainFrame == true
                    val status = errorResponse?.statusCode ?: 0
                    if (!isMainFrame && isNonCriticalExternalUrl(failingUrl)) {
                        return
                    }
                    if (isMainFrame || failingUrl.contains(ASSET_HOST)) {
                        val msg = "HTTP $status [${if (isMainFrame) "MAIN" else "ASSET"}]: $failingUrl"
                        Log.e(TAG, msg)
                        showDiagnosticError(msg)
                    }
                }

                override fun onRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?
                ): Boolean {
                    val crashed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        detail?.didCrash() == true
                    } else {
                        false
                    }
                    val msg = "WebView renderer stopped (didCrash=$crashed)."
                    Log.e(TAG, msg)
                    showDiagnosticError(msg)
                    return true
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    runOnUiThread {
                        val requested = request.resources ?: emptyArray()
                        val toGrant = mutableSetOf<String>()
                        toGrant.addAll(requested)
                        if (requested.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
                            toGrant.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                        }
                        if (requested.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                            toGrant.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                            if (ContextCompat.checkSelfPermission(
                                    this@MainActivity,
                                    Manifest.permission.CAMERA
                                ) != PackageManager.PERMISSION_GRANTED
                            ) {
                                ActivityCompat.requestPermissions(
                                    this@MainActivity,
                                    arrayOf(Manifest.permission.CAMERA),
                                    REQ_PERMISSIONS
                                )
                            }
                        }
                        try {
                            request.grant(toGrant.toTypedArray())
                        } catch (e: Exception) {
                            Log.e(TAG, "Permission grant failed: ${e.message}")
                            request.grant(requested)
                        }
                    }
                }

                override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                    if (consoleMessage != null) {
                        val level = consoleMessage.messageLevel()
                        val formatted = "[${level.name}] ${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})"
                        when (level) {
                            ConsoleMessage.MessageLevel.ERROR -> {
                                Log.e(TAG, formatted)
                                if (!isNonCriticalExternalUrl(consoleMessage.message())) {
                                    showDiagnosticError(formatted)
                                }
                            }
                            ConsoleMessage.MessageLevel.WARNING -> Log.w(TAG, formatted)
                            else -> Log.d(TAG, formatted)
                        }
                    }
                    return true
                }

                override fun onShowFileChooser(
                    view: WebView?,
                    callback: ValueCallback<Array<Uri>>?,
                    params: FileChooserParams?
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    return try {
                        val intent = params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                        }
                        startActivityForResult(intent, REQ_FILE_CHOOSER)
                        true
                    } catch (_: Exception) {
                        filePathCallback = null
                        false
                    }
                }
            }
        }

        errorOverlay = buildErrorOverlay()
        rootLayout.addView(webView)
        rootLayout.addView(errorOverlay)
        setContentView(rootLayout)

        loadAppEntryPoint()

        // If launched by WakeWordService while locked (and Master Power is ON), speak security notice right away
        val prefs = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
        val masterPowerOn = prefs.getBoolean(WakeWordService.KEY_MASTER_POWER_ON, true)
        if (masterPowerOn && pendingWakeTriggered && pendingWakeIsLocked) {
            androidBridge.speak("Sachu AI is online. Please unlock your phone to continue.")
        }

        // Ensure persistent WakeWordService is running ONLY if Master Power is ON & Always-On Wake Word enabled
        if (masterPowerOn &&
            prefs.getBoolean("wake_word_enabled", false) &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        ) {
            WakeWordService.startService(this)
        }

        // Execute Android 15 lock-screen scheduled call if launched via AlarmManager
        handleScheduledCallIntent(intent)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent == null) return
        setIntent(intent)
        val isScheduledCallIntent = intent.action == AndroidBridge.ACTION_EXECUTE_SCHEDULED_CALL
        val isEarpieceCallIntent =
            intent.getBooleanExtra(SecretDialerReceiver.EXTRA_START_EARPIECE_AI_CALL, false)
        if (!isEarpieceCallIntent && !isScheduledCallIntent && !AndroidBridge.isMasterPowerOn(this)) return
        configureLockScreenWakeFlags()
        if (isScheduledCallIntent) {
            handleScheduledCallIntent(intent)
            return
        }
        captureWakeIntent(intent)
        if (pendingStartEarpieceCall && webPageLoaded && this::webView.isInitialized) {
            deliverEarpieceCallToWeb()
            pendingStartEarpieceCall = false
            return
        }
        if (pendingWakeTriggered) {
            val isLocked = pendingWakeIsLocked
            if (isLocked && this::androidBridge.isInitialized) {
                androidBridge.speak("Sachu AI is online. Please unlock your phone to continue.")
            }
            if (webPageLoaded && this::webView.isInitialized) {
                deliverWakeStateToWeb(isLocked)
                pendingWakeTriggered = false
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun handleScheduledCallIntent(src: Intent?) {
        if (src?.action != AndroidBridge.ACTION_EXECUTE_SCHEDULED_CALL) return
        val phoneNumber = src.getStringExtra(AndroidBridge.EXTRA_CALL_NUMBER)?.trim().orEmpty()
        val contactName = src.getStringExtra(AndroidBridge.EXTRA_CALL_NAME)?.trim().orEmpty()
            .ifEmpty { phoneNumber }
        // Clear action so duplicate lifecycle replays never re-dial
        src.action = ""
        if (phoneNumber.isEmpty()) return

        configureLockScreenWakeFlags()
        Log.i(TAG, "Executing scheduled call to $contactName ($phoneNumber)")

        if (this::androidBridge.isInitialized) {
            androidBridge.speak("Calling $contactName as scheduled")
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED) {
            try {
                val dialIntent = Intent(Intent.ACTION_CALL, Uri.parse("tel:${Uri.encode(phoneNumber)}")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(dialIntent)
            } catch (e: Exception) {
                Log.e(TAG, "Scheduled call dial failed: ${e.message}")
            }
        } else {
            Log.w(TAG, "Scheduled call skipped: CALL_PHONE permission missing.")
        }
    }

    private fun configureLockScreenWakeFlags() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun isKeyguardCurrentlyLocked(): Boolean {
        val kg = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        return kg?.isKeyguardLocked == true
    }

    private fun captureWakeIntent(src: Intent?) {
        if (src?.getBooleanExtra(FloatingHologramService.EXTRA_ANALYZE_SCREEN, false) == true) {
            runOnUiThread {
                if (this::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "window.onActionPlanStatus && window.onActionPlanStatus({phase:'analyze_screen_request'});",
                        null
                    )
                }
            }
        }
        if (src?.getBooleanExtra(SecretDialerReceiver.EXTRA_START_EARPIECE_AI_CALL, false) == true) {
            pendingStartEarpieceCall = true
            FloatingHologramService.startEarpieceCall(this)
            Log.i(TAG, "Secret dialer earpiece AI call intent received; started FloatingHologramService")
        }
        if (src?.getBooleanExtra(WakeWordService.EXTRA_WAKE_TRIGGERED, false) == true) {
            pendingWakeTriggered = true
            pendingWakeIsLocked = src.getBooleanExtra(
                WakeWordService.EXTRA_IS_LOCKED,
                isKeyguardCurrentlyLocked()
            ) || isKeyguardCurrentlyLocked()
            Log.i(TAG, "Wake intent received: isLocked=$pendingWakeIsLocked")
        }
    }

    private fun deliverWakeStateToWeb(isLocked: Boolean) {
        runOnUiThread {
            if (!this::webView.isInitialized) return@runOnUiThread
            webView.evaluateJavascript(
                "window.onWakeTriggered && window.onWakeTriggered($isLocked);",
                null
            )
        }
    }

    private fun deliverEarpieceCallToWeb() {
        runOnUiThread {
            if (!this::webView.isInitialized) return@runOnUiThread
            webView.evaluateJavascript(
                "window.onStartEarpieceAiCall && window.onStartEarpieceAiCall();",
                null
            )
        }
    }

    private fun registerUnlockReceiver() {
        if (unlockReceiverRegistered) return
        val filter = IntentFilter(Intent.ACTION_USER_PRESENT)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(userPresentReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(userPresentReceiver, filter)
            }
            unlockReceiverRegistered = true
        } catch (e: Exception) {
            Log.w(TAG, "Failed to register ACTION_USER_PRESENT receiver: ${e.message}")
        }
    }

    private fun registerBatteryStatusReceiver() {
        if (batteryStatusReceiverRegistered) return
        try {
            val filter = BatteryStatusReceiver.buildIntentFilter()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(batteryStatusReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(batteryStatusReceiver, filter)
            }
            batteryStatusReceiverRegistered = true
            Log.i(TAG, "Registered dynamic BatteryStatusReceiver in MainActivity.")
        } catch (e: Exception) {
            Log.w(TAG, "Failed to register BatteryStatusReceiver in MainActivity: ${e.message}")
        }
    }

    private fun registerUrgentAlertReceiver() {
        if (urgentAlertReceiverRegistered) return
        try {
            val filter = IntentFilter(ACTION_URGENT_ALERT)
            ContextCompat.registerReceiver(
                this,
                urgentAlertReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
            urgentAlertReceiverRegistered = true
        } catch (e: Exception) {
            Log.w(TAG, "Failed to register URGENT_ALERT receiver: ${e.message}")
        }
    }

    private fun loadAppEntryPoint() {
        errorLog.clear()
        errorOverlay.visibility = View.GONE
        if (assetExists("index.html") || assetExists("www/index.html")) {
            webView.loadUrl(START_URL)
        } else {
            val topLevelAssets = try {
                assets.list("")?.joinToString(", ") ?: "(none)"
            } catch (e: Exception) {
                "error: ${e.message}"
            }
            val msg = "Missing web bundle: index.html was not found in Android assets/.\nTop-level assets: $topLevelAssets"
            Log.e(TAG, msg)
            showDiagnosticError(msg)
        }
    }

    private fun assetExists(path: String): Boolean {
        return try {
            assets.open(path).use { true }
        } catch (_: IOException) {
            false
        }
    }

    private fun serveLocalAsset(rawPath: String): WebResourceResponse {
        val trimmed = rawPath.trimStart('/').substringBefore('?').substringBefore('#')
        val requested = if (trimmed.isEmpty()) "index.html" else trimmed
        if (requested.contains("..")) {
            return notFoundResponse("Blocked path: $requested")
        }

        val candidates = listOf(requested, "www/$requested")
        for (candidate in candidates) {
            try {
                val stream = assets.open(candidate)
                val mime = resolveMimeType(candidate)
                val encoding = if (mime.startsWith("text/") || mime == "application/javascript" || mime == "application/json" || mime == "image/svg+xml") {
                    "UTF-8"
                } else {
                    null
                }
                val headers = mapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Cache-Control" to "no-cache"
                )
                return WebResourceResponse(mime, encoding, 200, "OK", headers, stream)
            } catch (_: IOException) {
                // Try next candidate
            }
        }

        Log.w(TAG, "Local asset not found: $requested")
        return notFoundResponse("Asset not found: $requested")
    }

    private fun notFoundResponse(message: String): WebResourceResponse {
        return WebResourceResponse(
            "text/plain",
            "UTF-8",
            404,
            "Not Found",
            mapOf("Access-Control-Allow-Origin" to "*"),
            ByteArrayInputStream(message.toByteArray(Charsets.UTF_8))
        )
    }

    private fun resolveMimeType(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "ico" -> "image/x-icon"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            "ttf" -> "font/ttf"
            "wasm" -> "application/wasm"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "txt" -> "text/plain"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
    }

    private fun isNonCriticalExternalUrl(url: String): Boolean {
        return url.contains("fonts.googleapis.com") ||
            url.contains("fonts.gstatic.com") ||
            url.endsWith("favicon.ico")
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    private fun buildErrorOverlay(): LinearLayout {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#E8050508"))
            setPadding(dp(20), dp(48), dp(20), dp(24))
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        val title = TextView(this).apply {
            text = "SACHU AI — WebView Diagnostics"
            setTextColor(Color.parseColor("#67E8F9"))
            textSize = 18f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, 0, 0, dp(12))
        }

        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            setBackgroundColor(Color.parseColor("#11131A"))
            setPadding(dp(12), dp(12), dp(12), dp(12))
        }

        errorTextView = TextView(this).apply {
            setTextColor(Color.parseColor("#FCA5A5"))
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
        }
        scroll.addView(errorTextView)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            setPadding(0, dp(16), 0, 0)
        }

        val retryBtn = Button(this).apply {
            text = "Retry"
            setOnClickListener { loadAppEntryPoint() }
        }

        val dismissBtn = Button(this).apply {
            text = "Dismiss"
            setOnClickListener { errorOverlay.visibility = View.GONE }
        }

        btnRow.addView(retryBtn)
        btnRow.addView(dismissBtn)

        container.addView(title)
        container.addView(scroll)
        container.addView(btnRow)
        return container
    }

    private fun showDiagnosticError(message: String) {
        runOnUiThread {
            if (!this::errorOverlay.isInitialized || !this::errorTextView.isInitialized) return@runOnUiThread
            if (errorLog.length > 6000) {
                errorLog.delete(0, errorLog.length - 4000)
            }
            if (errorLog.isNotEmpty()) {
                errorLog.append("\n\n---\n\n")
            }
            errorLog.append(message)
            errorTextView.text = errorLog.toString()
            errorOverlay.visibility = View.VISIBLE
        }
    }

    private fun requestCorePermissions() {
        val core = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CAMERA
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            core.add(Manifest.permission.ACTIVITY_RECOGNITION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            core.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = core.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, missing.toTypedArray(), REQ_PERMISSIONS)
        }
    }

    fun requestAllRuntimePermissions() {
        val list = baseRuntimePermissions.toMutableList()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            list.add(Manifest.permission.ACTIVITY_RECOGNITION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            list.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            list.add(Manifest.permission.POST_NOTIFICATIONS)
            list.add(Manifest.permission.READ_MEDIA_IMAGES)
        }
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.S_V2) {
            list.add(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
            list.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }

        val missing = list.distinct().filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            runOnUiThread {
                ActivityCompat.requestPermissions(this, missing.toTypedArray(), REQ_PERMISSIONS)
            }
        }
    }

    fun requestBackgroundLocationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val hasForeground = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
        if (!hasForeground) {
            runOnUiThread {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    ),
                    REQ_PERMISSIONS
                )
            }
            return
        }
        if (ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            runOnUiThread {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
                    REQ_PERMISSIONS
                )
            }
        }
    }

    fun hasAllCoreRuntimePermissions(): Boolean {
        val required = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CAMERA,
            Manifest.permission.READ_CONTACTS,
            Manifest.permission.READ_SMS,
            Manifest.permission.CALL_PHONE,
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.READ_CALENDAR,
            Manifest.permission.ACCESS_FINE_LOCATION
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            required.add(Manifest.permission.ACTIVITY_RECOGNITION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            required.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            required.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        return required.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE_CHOOSER) {
            val result = if (resultCode == RESULT_OK && data != null) {
                WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            } else {
                null
            }
            filePathCallback?.onReceiveValue(result)
            filePathCallback = null
        } else if (requestCode == REQ_CALL_REDIRECTION_ROLE) {
            if (resultCode == RESULT_OK) {
                Toast.makeText(
                    this,
                    "Sachu AI is now set as your Call Redirecting App.",
                    Toast.LENGTH_SHORT
                ).show()
            } else {
                Toast.makeText(
                    this,
                    "Dialer interception role not enabled. Accessibility backup remains active.",
                    Toast.LENGTH_SHORT
                ).show()
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (this::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onResume() {
        super.onResume()
        if (this::webView.isInitialized) {
            webView.onResume()
            webView.resumeTimers()
        }
    }

    override fun onPause() {
        // Deliberately do NOT call webView.onPause() or webView.pauseTimers()
        // so background multi-step automation never freezes when external apps are open.
        super.onPause()
    }

    override fun onDestroy() {
        if (unlockReceiverRegistered) {
            try {
                unregisterReceiver(userPresentReceiver)
            } catch (_: Exception) {
                // ignore
            }
            unlockReceiverRegistered = false
        }
        if (batteryStatusReceiverRegistered) {
            try {
                unregisterReceiver(batteryStatusReceiver)
            } catch (_: Exception) {
                // ignore
            }
            batteryStatusReceiverRegistered = false
        }
        if (urgentAlertReceiverRegistered) {
            try {
                unregisterReceiver(urgentAlertReceiver)
            } catch (_: Exception) {
                // ignore
            }
            urgentAlertReceiverRegistered = false
        }
        if (!WakeWordService.isRunning) {
            BatteryStatusReceiver.releaseTts()
        }
        if (this::androidBridge.isInitialized) {
            androidBridge.release()
        }
        if (this::webView.isInitialized) {
            webView.destroy()
        }
        super.onDestroy()
    }
}
