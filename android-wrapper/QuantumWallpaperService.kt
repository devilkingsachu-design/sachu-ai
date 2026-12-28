package com.sachu.assistant

import android.Manifest
import android.app.KeyguardManager
import android.app.Presentation
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.service.wallpaper.WallpaperService
import android.util.Log
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.content.ContextCompat
import java.io.ByteArrayInputStream
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Lock-Screen-Only Quantum Core Live Wallpaper.
 * - Renders the exact Three.js 3D holographic core (?wallpaper=1) + live Steps, Calories,
 *   Distance & Battery telemetry HUD ONLY on the Lock Screen (KeyguardManager.isKeyguardLocked)
 *   or while previewing inside Android's wallpaper picker.
 * - Shows a minimal dark #050508 background and pauses heavy rendering & gyro when unlocked
 *   on the Home Screen to save battery.
 * - Never launches MainActivity on tap or swipe; forwards drag gestures smoothly to Three.js.
 */
class QuantumWallpaperService : WallpaperService() {

    override fun onCreateEngine(): Engine = QuantumCoreEngine()

    companion object {
        private const val TAG = "SachuWallpaper"
        private const val ASSET_HOST = "appassets.androidplatform.net"
        private const val WALLPAPER_URL = "https://$ASSET_HOST/index.html?wallpaper=1"
        private const val BG_COLOR = "#050508"
    }

    private inner class QuantumCoreEngine : Engine(), SensorEventListener {
        private val fitnessPrefs by lazy {
            getSharedPreferences("sachu_fitness_prefs", Context.MODE_PRIVATE)
        }
        private val sensorManager by lazy {
            getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        }
        private val stepSensor by lazy {
            sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
        }
        private val gyroSensor by lazy {
            sensorManager?.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
        }
        private val displayManager by lazy {
            getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        }
        private val keyguardManager by lazy {
            getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        }

        private val dateFormatter = SimpleDateFormat("yyyy-MM-dd", Locale.US)

        private var virtualDisplay: VirtualDisplay? = null
        private var presentation: WallpaperPresentation? = null
        private var visible = false
        private var isLockedOrPreview = false
        private var receiverRegistered = false
        private var stepSensorRegistered = false
        private var gyroSensorRegistered = false
        private var lastGyroTimestampNs = 0L

        private var todaySteps = 0L
        private var activeKcal = 0.0
        private var distanceKm = 0.0
        private var batteryPct = -1

        private val lockStateReceiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                when (intent?.action) {
                    Intent.ACTION_USER_PRESENT -> {
                        // Device unlocked onto Home Screen — hide 3D core & pause rendering
                        updateLockscreenState(forceUnlocked = true)
                    }
                    Intent.ACTION_SCREEN_OFF -> {
                        // Screen turned off — pause heavy animation & gyro until woken
                        isLockedOrPreview = false
                        unregisterGyroSensor()
                        presentation?.setLockscreenMode(false)
                    }
                    Intent.ACTION_SCREEN_ON -> {
                        updateLockscreenState(forceUnlocked = false)
                    }
                    Intent.ACTION_BATTERY_CHANGED -> {
                        extractBatteryFromIntent(intent)
                        pushTelemetryToWebView()
                    }
                }
            }
        }

        override fun onCreate(surfaceHolder: SurfaceHolder) {
            super.onCreate(surfaceHolder)
            registerReceivers()
            refreshBatteryLevel()
            refreshFitnessFromPrefs()
        }

        override fun onSurfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
            super.onSurfaceChanged(holder, format, width, height)
            if (width <= 0 || height <= 0) return
            releaseDisplay()
            createWallpaperPresentation(holder, width, height)
            refreshBatteryLevel()
            refreshFitnessFromPrefs()
            updateLockscreenState(forceUnlocked = false)
        }

        override fun onVisibilityChanged(visible: Boolean) {
            this.visible = visible
            if (visible) {
                registerReceivers()
                registerStepSensor()
                refreshBatteryLevel()
                refreshFitnessFromPrefs()
                updateLockscreenState(forceUnlocked = false)
            } else {
                unregisterGyroSensor()
                unregisterStepSensor()
                presentation?.setLockscreenMode(false)
            }
        }

        override fun onSurfaceDestroyed(holder: SurfaceHolder) {
            super.onSurfaceDestroyed(holder)
            visible = false
            unregisterGyroSensor()
            unregisterStepSensor()
            releaseDisplay()
        }

        override fun onDestroy() {
            visible = false
            unregisterGyroSensor()
            unregisterStepSensor()
            unregisterReceivers()
            releaseDisplay()
            super.onDestroy()
        }

        override fun onTouchEvent(event: MotionEvent) {
            // Strictly forward drag gestures to rotate the 3D hologram; NEVER launch Sachu AI on tap
            if (isLockedOrPreview && visible) {
                presentation?.dispatchTouchToWebView(event)
            }
            super.onTouchEvent(event)
        }

        private fun updateLockscreenState(forceUnlocked: Boolean) {
            val locked = if (forceUnlocked) false else (keyguardManager?.isKeyguardLocked == true)
            // Show the full 3D core on the Lock Screen and inside Android's Wallpaper Picker preview
            val shouldRender = visible && (isPreview || locked)
            isLockedOrPreview = shouldRender

            presentation?.setLockscreenMode(shouldRender)
            if (shouldRender) {
                registerGyroSensor()
                pushTelemetryToWebView()
            } else {
                unregisterGyroSensor()
            }
        }

        private fun registerReceivers() {
            if (receiverRegistered) return
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_USER_PRESENT)
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_BATTERY_CHANGED)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    registerReceiver(lockStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
                } else {
                    registerReceiver(lockStateReceiver, filter)
                }
                receiverRegistered = true
            } catch (e: Exception) {
                Log.w(TAG, "Unable to register lock state receiver: ${e.message}")
            }
        }

        private fun unregisterReceivers() {
            if (!receiverRegistered) return
            try {
                unregisterReceiver(lockStateReceiver)
            } catch (_: Exception) {
                // Ignore
            }
            receiverRegistered = false
        }

        private fun createWallpaperPresentation(holder: SurfaceHolder, width: Int, height: Int) {
            try {
                val surface = holder.surface
                if (surface == null || !surface.isValid) return
                val densityDpi = resources.displayMetrics.densityDpi
                val vd = displayManager.createVirtualDisplay(
                    "SachuQuantumCoreVD",
                    width,
                    height,
                    densityDpi,
                    surface,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION
                )
                virtualDisplay = vd
                val pres = WallpaperPresentation(this@QuantumWallpaperService, vd.display) {
                    pushTelemetryToWebView()
                    pres_applyInitialState()
                }
                pres.show()
                presentation = pres
            } catch (e: Exception) {
                Log.e(TAG, "Failed to create VirtualDisplay WebView wallpaper: ${e.message}")
                releaseDisplay()
            }
        }

        private fun pres_applyInitialState() {
            presentation?.setLockscreenMode(isLockedOrPreview)
            pushTelemetryToWebView()
        }

        private fun releaseDisplay() {
            try {
                presentation?.destroyWebView()
                presentation?.dismiss()
            } catch (_: Exception) {
                // Ignore teardown errors
            }
            presentation = null
            try {
                virtualDisplay?.release()
            } catch (_: Exception) {
                // Ignore release errors
            }
            virtualDisplay = null
        }

        private fun hasActivityRecognitionPermission(): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContextCompat.checkSelfPermission(
                    this@QuantumWallpaperService,
                    Manifest.permission.ACTIVITY_RECOGNITION
                ) == PackageManager.PERMISSION_GRANTED
            } else {
                true
            }
        }

        private fun registerStepSensor() {
            if (stepSensorRegistered) return
            val sensor = stepSensor ?: return
            if (!hasActivityRecognitionPermission()) return
            try {
                stepSensorRegistered = sensorManager?.registerListener(
                    this,
                    sensor,
                    SensorManager.SENSOR_DELAY_UI
                ) == true
            } catch (_: Exception) {
                stepSensorRegistered = false
            }
        }

        private fun unregisterStepSensor() {
            if (!stepSensorRegistered) return
            try {
                sensorManager?.unregisterListener(this, stepSensor)
            } catch (_: Exception) {
                // Ignore
            }
            stepSensorRegistered = false
        }

        private fun registerGyroSensor() {
            if (gyroSensorRegistered) return
            val sensor = gyroSensor ?: return
            lastGyroTimestampNs = 0L
            try {
                gyroSensorRegistered = sensorManager?.registerListener(
                    this,
                    sensor,
                    SensorManager.SENSOR_DELAY_UI
                ) == true
            } catch (_: Exception) {
                gyroSensorRegistered = false
            }
        }

        private fun unregisterGyroSensor() {
            if (!gyroSensorRegistered) return
            lastGyroTimestampNs = 0L
            try {
                sensorManager?.unregisterListener(this, gyroSensor)
            } catch (_: Exception) {
                // Ignore
            }
            gyroSensorRegistered = false
        }

        private fun refreshBatteryLevel() {
            try {
                val batteryIntent = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                extractBatteryFromIntent(batteryIntent)
            } catch (_: Exception) {
                batteryPct = -1
            }
        }

        private fun extractBatteryFromIntent(intent: Intent?) {
            val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
            batteryPct = if (level >= 0 && scale > 0) (level * 100) / scale else -1
        }

        private fun refreshFitnessFromPrefs() {
            val todayKey = dateFormatter.format(Date())
            val savedDate = fitnessPrefs.getString("last_date", "").orEmpty()
            todaySteps = if (savedDate == todayKey) {
                fitnessPrefs.getLong("today_steps", 0L).coerceAtLeast(0L)
            } else {
                0L
            }
            activeKcal = todaySteps * 0.04
            distanceKm = todaySteps * 0.00076
        }

        private fun pushTelemetryToWebView() {
            if (!isLockedOrPreview) return
            presentation?.pushTelemetry(todaySteps, activeKcal, distanceKm, batteryPct)
        }

        override fun onSensorChanged(event: SensorEvent?) {
            if (event == null) return
            when (event.sensor.type) {
                Sensor.TYPE_STEP_COUNTER -> {
                    val totalSinceBoot = event.values.firstOrNull()?.toLong() ?: return
                    val todayKey = dateFormatter.format(Date())
                    val savedDate = fitnessPrefs.getString("last_date", "").orEmpty()
                    var baseline = fitnessPrefs.getLong("baseline_steps", -1L)
                    val priorTodaySteps = if (savedDate == todayKey) {
                        fitnessPrefs.getLong("today_steps", 0L).coerceAtLeast(0L)
                    } else {
                        0L
                    }

                    if (savedDate != todayKey || baseline < 0L) {
                        // Midnight rollover (or initial sample) resets today's step counter to 0
                        baseline = totalSinceBoot
                        todaySteps = 0L
                    } else if (totalSinceBoot < baseline) {
                        // Device rebooted mid-day; preserve earlier steps from today
                        baseline = totalSinceBoot - priorTodaySteps
                        todaySteps = priorTodaySteps
                    } else {
                        todaySteps = (totalSinceBoot - baseline).coerceAtLeast(0L)
                    }

                    activeKcal = todaySteps * 0.04
                    distanceKm = todaySteps * 0.00076
                    fitnessPrefs.edit()
                        .putString("last_date", todayKey)
                        .putLong("baseline_steps", baseline)
                        .putLong("today_steps", todaySteps)
                        .apply()

                    pushTelemetryToWebView()
                }
                Sensor.TYPE_GYROSCOPE -> {
                    if (!isLockedOrPreview || !visible) return
                    val ts = event.timestamp
                    if (lastGyroTimestampNs != 0L) {
                        val dt = ((ts - lastGyroTimestampNs) * 1e-9).toFloat().coerceIn(0f, 0.08f)
                        val rx = (event.values[0] * dt * 0.35f).coerceIn(-0.08f, 0.08f)
                        val ry = (event.values[1] * dt * 0.35f).coerceIn(-0.08f, 0.08f)
                        if (kotlin.math.abs(rx) > 0.0004f || kotlin.math.abs(ry) > 0.0004f) {
                            presentation?.applyGyroDelta(rx, ry)
                        }
                    }
                    lastGyroTimestampNs = ts
                }
            }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
            // No-op
        }
    }

    private inner class WallpaperPresentation(
        outerContext: Context,
        display: android.view.Display,
        private val onPageReady: () -> Unit
    ) : Presentation(outerContext, display) {

        private var webView: WebView? = null
        private var homeDarkCover: View? = null

        @SuppressLint("SetJavaScriptEnabled")
        override fun onCreate(savedInstanceState: Bundle?) {
            super.onCreate(savedInstanceState)

            window?.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED)
            window?.setBackgroundDrawable(null)

            val root = FrameLayout(context).apply {
                setBackgroundColor(Color.parseColor(BG_COLOR))
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            }

            val wv = WebView(context).apply {
                layoutParams = FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(Color.parseColor(BG_COLOR))
                isVerticalScrollBarEnabled = false
                isHorizontalScrollBarEnabled = false
                overScrollMode = View.OVER_SCROLL_NEVER

                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    allowFileAccess = true
                    allowContentAccess = true
                    @Suppress("DEPRECATION")
                    allowFileAccessFromFileURLs = true
                    @Suppress("DEPRECATION")
                    allowUniversalAccessFromFileURLs = true
                    cacheMode = WebSettings.LOAD_DEFAULT
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    mediaPlaybackRequiresUserGesture = false
                }

                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): WebResourceResponse? {
                        val uri = request?.url ?: return super.shouldInterceptRequest(view, request)
                        if (uri.host != ASSET_HOST) {
                            return super.shouldInterceptRequest(view, request)
                        }
                        return serveLocalAsset(context, uri.path ?: "/")
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        onPageReady()
                    }
                }
            }

            // Solid minimal #050508 cover shown when unlocked on the Home Screen
            val cover = View(context).apply {
                layoutParams = FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(Color.parseColor(BG_COLOR))
                visibility = View.GONE
            }

            root.addView(wv)
            root.addView(cover)
            setContentView(root)

            webView = wv
            homeDarkCover = cover
            wv.loadUrl(WALLPAPER_URL)
        }

        fun setLockscreenMode(active: Boolean) {
            val wv = webView ?: return
            val cover = homeDarkCover
            wv.post {
                if (active) {
                    cover?.visibility = View.GONE
                    wv.onResume()
                    wv.resumeTimers()
                    wv.evaluateJavascript("window.setLockscreenActive && window.setLockscreenActive(true);", null)
                } else {
                    cover?.visibility = View.VISIBLE
                    wv.evaluateJavascript("window.setLockscreenActive && window.setLockscreenActive(false);", null)
                    wv.onPause()
                }
            }
        }

        fun pushTelemetry(steps: Long, calories: Double, distanceKm: Double, battery: Int) {
            val wv = webView ?: return
            val calStr = String.format(Locale.US, "%.2f", calories)
            val distStr = String.format(Locale.US, "%.4f", distanceKm)
            val js = "window.updateLockscreenTelemetry && window.updateLockscreenTelemetry({steps:$steps,calories:$calStr,distanceKm:$distStr,battery:$battery});"
            wv.post {
                wv.evaluateJavascript(js, null)
            }
        }

        fun applyGyroDelta(rx: Float, ry: Float) {
            val wv = webView ?: return
            val rxStr = String.format(Locale.US, "%.5f", rx)
            val ryStr = String.format(Locale.US, "%.5f", ry)
            wv.post {
                wv.evaluateJavascript(
                    "window.applyLockscreenGyro && window.applyLockscreenGyro($rxStr,$ryStr);",
                    null
                )
            }
        }

        fun dispatchTouchToWebView(event: MotionEvent) {
            val wv = webView ?: return
            val copy = MotionEvent.obtain(event)
            wv.post {
                try {
                    wv.dispatchTouchEvent(copy)
                } finally {
                    copy.recycle()
                }
            }
        }

        fun destroyWebView() {
            try {
                webView?.loadUrl("about:blank")
                webView?.destroy()
            } catch (_: Exception) {
                // Ignore
            }
            webView = null
            homeDarkCover = null
        }

        private fun serveLocalAsset(ctx: Context, rawPath: String): WebResourceResponse {
            val trimmed = rawPath.trimStart('/').substringBefore('?').substringBefore('#')
            val requested = if (trimmed.isEmpty()) "index.html" else trimmed
            if (requested.contains("..")) {
                return WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    404,
                    "Not Found",
                    mapOf("Access-Control-Allow-Origin" to "*"),
                    ByteArrayInputStream("Blocked".toByteArray(Charsets.UTF_8))
                )
            }
            val candidates = listOf(requested, "www/$requested")
            for (candidate in candidates) {
                try {
                    val stream = ctx.assets.open(candidate)
                    val mime = resolveMimeType(candidate)
                    val encoding = if (
                        mime.startsWith("text/") ||
                        mime == "application/javascript" ||
                        mime == "application/json" ||
                        mime == "image/svg+xml"
                    ) "UTF-8" else null
                    val headers = mapOf(
                        "Access-Control-Allow-Origin" to "*",
                        "Cache-Control" to "no-cache"
                    )
                    return WebResourceResponse(mime, encoding, 200, "OK", headers, stream)
                } catch (_: IOException) {
                    // Try next candidate
                }
            }
            return WebResourceResponse(
                "text/plain",
                "UTF-8",
                404,
                "Not Found",
                mapOf("Access-Control-Allow-Origin" to "*"),
                ByteArrayInputStream("Asset not found: $requested".toByteArray(Charsets.UTF_8))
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
    }
}
