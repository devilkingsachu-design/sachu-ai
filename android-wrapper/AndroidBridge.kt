package com.sachu.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.WallpaperManager
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.hardware.camera2.CameraManager
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.ContactsContract
import android.provider.Settings
import android.provider.Telephony
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.telecom.TelecomManager
import android.telephony.SmsManager
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.widget.Toast
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Full-access native JavaScript bridge exposed to the SACHU AI web app as `window.AndroidBridge`.
 */
class AndroidBridge(private val context: Context) : TextToSpeech.OnInitListener {

    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs by lazy { context.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE) }
    private val fitnessPrefs by lazy {
        context.getSharedPreferences("sachu_fitness_prefs", Context.MODE_PRIVATE)
    }

    @Volatile
    private var tts: TextToSpeech? = null
    @Volatile
    private var ttsReady = false
    @Volatile
    private var ttsSpeaking = false
    @Volatile
    private var pendingSpeech: String? = null

    init {
        mainHandler.post {
            try {
                tts = TextToSpeech(context.applicationContext, this)
            } catch (e: Exception) {
                Log.e("SachuTTS", "Failed to initialize TextToSpeech: ${e.message}")
            }
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            tts?.apply {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                setAudioAttributes(attrs)
                setPitch(0.85f)
                setSpeechRate(0.95f)
                setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {
                        ttsSpeaking = true
                    }

                    override fun onDone(utteranceId: String?) {
                        ttsSpeaking = false
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        ttsSpeaking = false
                    }

                    override fun onError(utteranceId: String?, errorCode: Int) {
                        ttsSpeaking = false
                        Log.e("SachuTTS", "TTS playback error code=$errorCode")
                    }
                })
            }
            val queued = pendingSpeech
            pendingSpeech = null
            if (!queued.isNullOrBlank()) {
                speakInternal(queued)
            }
        } else {
            ttsReady = false
            Log.e("SachuTTS", "TextToSpeech init failed with status=$status")
        }
    }

    // --- 0. Native Android TextToSpeech (deep authoritative Sachu AI tone) ---

    @JavascriptInterface
    fun speak(text: String) {
        val cleaned = text.replace(Regex("[*_`#>\\[\\]]"), "").trim()
        if (cleaned.isEmpty()) return
        mainHandler.post {
            if (!ttsReady || tts == null) {
                pendingSpeech = cleaned
                if (tts == null) {
                    try {
                        tts = TextToSpeech(context.applicationContext, this)
                    } catch (e: Exception) {
                        Log.e("SachuTTS", "Failed to restart TextToSpeech: ${e.message}")
                    }
                }
                return@post
            }
            speakInternal(cleaned)
        }
    }

    private fun speakInternal(cleaned: String) {
        val engine = tts ?: return
        try {
            val isTamil = Regex("[\\u0B80-\\u0BFF]").containsMatchIn(cleaned)
            val targetLocale = if (isTamil) {
                Locale("ta", "IN")
            } else {
                val ukResult = engine.isLanguageAvailable(Locale.UK)
                if (ukResult >= TextToSpeech.LANG_AVAILABLE) Locale.UK else Locale.US
            }
            val langResult = engine.setLanguage(targetLocale)
            if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                engine.setLanguage(Locale.getDefault())
            }
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            engine.setAudioAttributes(attrs)
            engine.setPitch(0.85f)
            engine.setSpeechRate(0.95f)
            ttsSpeaking = true
            val utteranceId = "sachu_${System.currentTimeMillis()}"
            engine.speak(cleaned, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
        } catch (e: Exception) {
            ttsSpeaking = false
            Log.e("SachuTTS", "speak() failed: ${e.message}")
        }
    }

    @JavascriptInterface
    fun stopSpeaking() {
        pendingSpeech = null
        ttsSpeaking = false
        mainHandler.post {
            try {
                tts?.stop()
            } catch (_: Exception) {
                // Ignore stop race
            }
        }
    }

    @JavascriptInterface
    fun isSpeaking(): Boolean {
        return ttsSpeaking || (try { tts?.isSpeaking == true } catch (_: Exception) { false })
    }

    fun release() {
        pendingSpeech = null
        ttsSpeaking = false
        mainHandler.post {
            try {
                tts?.stop()
                tts?.shutdown()
            } catch (_: Exception) {
                // Ignore shutdown errors
            }
            tts = null
            ttsReady = false
        }
    }

    // --- 1. Native Gemini HTTP Bridge (strictly pinned to HTTPS generativelanguage.googleapis.com) ---

    @JavascriptInterface
    fun httpPost(url: String, jsonBody: String): String {
        var connection: HttpURLConnection? = null
        return try {
            val parsedUrl = URL(url)
            if (!parsedUrl.protocol.equals("https", ignoreCase = true) ||
                !parsedUrl.host.equals("generativelanguage.googleapis.com", ignoreCase = true)
            ) {
                return buildErrorJson(
                    403,
                    "Native HTTP bridge only allows HTTPS calls to generativelanguage.googleapis.com."
                )
            }

            connection = (parsedUrl.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 20_000
                readTimeout = 60_000
                doOutput = true
                doInput = true
                useCaches = false
                instanceFollowRedirects = false
                setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                setRequestProperty("Accept", "application/json")
            }

            connection.outputStream.use { output ->
                output.write(jsonBody.toByteArray(Charsets.UTF_8))
                output.flush()
            }

            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.let { input ->
                BufferedReader(InputStreamReader(input, Charsets.UTF_8)).use { it.readText() }
            }.orEmpty()

            if (body.isNotBlank()) body
            else if (code in 200..299) "{}"
            else buildErrorJson(code, "Request failed with HTTP $code.")
        } catch (e: Exception) {
            buildErrorJson(0, e.message ?: "Native HTTP request failed.")
        } finally {
            connection?.disconnect()
        }
    }

    // --- 2. All-Access Permission Hub ---

    @JavascriptInterface
    fun getPermissionStatusJson(): String {
        val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        val enabledListeners = Settings.Secure.getString(
            context.contentResolver,
            "enabled_notification_listeners"
        ).orEmpty()

        val allFilesGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            hasPermission(Manifest.permission.READ_EXTERNAL_STORAGE) &&
                hasPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }

        val overlayGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
        val writeSettingsGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.System.canWrite(context)
        val batteryExempt = Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
            (powerManager?.isIgnoringBatteryOptimizations(context.packageName) == true)
        val dndAccess = Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
            (notificationManager?.isNotificationPolicyAccessGranted == true)
        val runtimeGranted = (context as? MainActivity)?.hasAllCoreRuntimePermissions() ?: false

        return JSONObject().apply {
            put("accessibility", SachuAccessibilityService.instance != null)
            put("notifications", enabledListeners.contains(context.packageName))
            put("allFiles", allFilesGranted)
            put("writeSettings", writeSettingsGranted)
            put("overlay", overlayGranted)
            put("batteryOptimization", batteryExempt)
            put("dndPolicy", dndAccess)
            put("runtime", runtimeGranted)
        }.toString()
    }

    @JavascriptInterface
    fun setDefaultAssistant() {
        launchSettingsIntent(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
    }

    @JavascriptInterface
    fun toggleFloatingOrb(enable: Boolean) {
        prefs.edit().putBoolean("floating_orb_enabled", enable).apply()
        if (enable && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(context)) {
            Toast.makeText(
                context,
                "Grant 'Display over other apps' permission for the Floating Orb.",
                Toast.LENGTH_LONG
            ).show()
            openPackageSettings(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
            return
        }

        val serviceIntent = Intent(context, FloatingOrbService::class.java)
        if (enable) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent)
            } else {
                context.startService(serviceIntent)
            }
        } else {
            context.stopService(serviceIntent)
        }
    }

    @JavascriptInterface
    fun setWakeWordEnabled(enable: Boolean) {
        prefs.edit().putBoolean("wake_word_enabled", enable).apply()
    }

    @JavascriptInterface
    fun setLiveWallpaper() {
        try {
            val intent = Intent(WallpaperManager.ACTION_CHANGE_LIVE_WALLPAPER).apply {
                putExtra(
                    WallpaperManager.EXTRA_LIVE_WALLPAPER_COMPONENT,
                    ComponentName(context, QuantumWallpaperService::class.java)
                )
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (_: Exception) {
            Toast.makeText(context, "Live wallpapers are not supported on this launcher.", Toast.LENGTH_SHORT).show()
        }
    }

    @JavascriptInterface
    fun setWallpaperFitnessHud(enable: Boolean) {
        fitnessPrefs.edit().putBoolean("show_fitness_hud", enable).apply()
    }

    @JavascriptInterface
    fun getWallpaperFitnessHud(): Boolean {
        return fitnessPrefs.getBoolean("show_fitness_hud", true)
    }

    @JavascriptInterface
    fun getFitnessTelemetry(): String {
        val todayKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val savedDate = fitnessPrefs.getString("last_date", "").orEmpty()
        val todaySteps = if (savedDate == todayKey) {
            fitnessPrefs.getLong("today_steps", 0L).coerceAtLeast(0L)
        } else {
            0L
        }
        val activeKcal = Math.round(todaySteps * 0.04).toInt()
        return JSONObject().apply {
            put("steps", todaySteps)
            put("calories", activeKcal)
        }.toString()
    }

    @JavascriptInterface
    fun openAccessibilitySettings() {
        launchSettingsIntent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
    }

    @JavascriptInterface
    fun openNotificationAccessSettings() {
        launchSettingsIntent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
    }

    @JavascriptInterface
    fun openAllFilesAccessSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            openPackageSettings(
                Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION
            )
        } else {
            requestAllRuntimePermissions()
        }
    }

    @JavascriptInterface
    fun openWriteSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            openPackageSettings(Settings.ACTION_MANAGE_WRITE_SETTINGS)
        }
    }

    @JavascriptInterface
    fun requestIgnoreBatteryOptimizations() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            openPackageSettings(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS
            )
        }
    }

    @JavascriptInterface
    fun requestAllRuntimePermissions() {
        (context as? MainActivity)?.requestAllRuntimePermissions()
    }

    // --- 3. Accessibility UI Pilot ---

    @JavascriptInterface
    fun performSystemAction(action: String): Boolean {
        return SachuAccessibilityService.instance?.performGlobalNavigation(action) ?: false
    }

    @JavascriptInterface
    fun runPilotAction(json: String): String {
        val service = SachuAccessibilityService.instance
            ?: return JSONObject().apply {
                put("ok", false)
                put("error", "Enable Sachu AI in Accessibility settings first.")
            }.toString()
        return service.runPilotSteps(json)
    }

    // --- 4. Notifications, Mail, SMS, Contacts, Calls & Calendar ---

    @JavascriptInterface
    fun getRecentNotifications(): String {
        val service = SachuNotificationListenerService.instance
            ?: return "[]"
        return service.getNotificationsJson()
    }

    @JavascriptInterface
    fun replyToNotification(key: String, text: String): String {
        val service = SachuNotificationListenerService.instance
            ?: return statusJson(false, "Notification Listener is not enabled.")
        val ok = service.replyToNotification(key, text)
        return statusJson(ok, if (ok) "Reply sent." else "Unable to send reply for that notification.")
    }

    @JavascriptInterface
    fun getRecentSms(limit: Int): String {
        if (!hasPermission(Manifest.permission.READ_SMS)) return "[]"
        val max = limit.coerceIn(1, 50)
        val array = JSONArray()
        return try {
            val cursor = context.contentResolver.query(
                Telephony.Sms.Inbox.CONTENT_URI,
                arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
                null,
                null,
                "${Telephony.Sms.DATE} DESC"
            )
            cursor?.use {
                var count = 0
                while (it.moveToNext() && count < max) {
                    array.put(
                        JSONObject().apply {
                            put("id", it.getString(0))
                            put("sender", it.getString(1) ?: "Unknown")
                            put("body", it.getString(2).orEmpty())
                            put("timestamp", it.getLong(3))
                        }
                    )
                    count++
                }
            }
            array.toString()
        } catch (_: Exception) {
            "[]"
        }
    }

    @JavascriptInterface
    fun sendSms(number: String, body: String): String {
        if (!hasPermission(Manifest.permission.SEND_SMS)) {
            return statusJson(false, "SEND_SMS permission is required.")
        }
        val cleanNumber = number.trim()
        val cleanBody = body.trim()
        if (cleanNumber.isEmpty() || cleanBody.isEmpty()) {
            return statusJson(false, "Phone number and message text are required.")
        }
        return try {
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            val parts = smsManager.divideMessage(cleanBody)
            if (parts.size > 1) {
                smsManager.sendMultipartTextMessage(cleanNumber, null, parts, null, null)
            } else {
                smsManager.sendTextMessage(cleanNumber, null, cleanBody, null, null)
            }
            statusJson(true, "SMS sent to $cleanNumber.")
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to send SMS.")
        }
    }

    @JavascriptInterface
    fun getContactsJson(): String {
        if (!hasPermission(Manifest.permission.READ_CONTACTS)) return "[]"
        val array = JSONArray()
        return try {
            val cursor = context.contentResolver.query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                arrayOf(
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                ),
                null,
                null,
                "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC"
            )
            cursor?.use {
                var count = 0
                while (it.moveToNext() && count < 100) {
                    array.put(
                        JSONObject().apply {
                            put("name", it.getString(0).orEmpty())
                            put("number", it.getString(1).orEmpty())
                        }
                    )
                    count++
                }
            }
            array.toString()
        } catch (_: Exception) {
            "[]"
        }
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun callContact(numberOrName: String): String {
        if (!hasPermission(Manifest.permission.CALL_PHONE)) {
            return statusJson(false, "CALL_PHONE permission is required.")
        }
        val query = numberOrName.trim()
        if (query.isEmpty()) return statusJson(false, "Contact name or number is required.")
        val targetNumber = if (query.any { it.isDigit() }) query else resolveContactNumber(query)
            ?: return statusJson(false, "Could not find contact '$query'.")

        return try {
            val intent = Intent(Intent.ACTION_CALL, Uri.parse("tel:${Uri.encode(targetNumber)}")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            statusJson(true, "Calling $targetNumber.")
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Call failed.")
        }
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun controlCall(action: String): String {
        val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            ?: return statusJson(false, "Telecom service unavailable.")
        if (!hasPermission(Manifest.permission.ANSWER_PHONE_CALLS)) {
            return statusJson(false, "ANSWER_PHONE_CALLS permission is required.")
        }
        return try {
            when (action.lowercase()) {
                "answer", "accept" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        telecom.acceptRingingCall()
                        statusJson(true, "Answered incoming call.")
                    } else {
                        statusJson(false, "Requires Android 8.0+.")
                    }
                }
                "reject", "end", "hangup" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        val ended = telecom.endCall()
                        statusJson(ended, if (ended) "Call ended." else "No active call to end.")
                    } else {
                        statusJson(false, "Requires Android 9.0+.")
                    }
                }
                else -> statusJson(false, "Unknown call action '$action'.")
            }
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Call control failed.")
        }
    }

    @JavascriptInterface
    fun getUpcomingEventsJson(days: Int): String {
        if (!hasPermission(Manifest.permission.READ_CALENDAR)) return "[]"
        val now = System.currentTimeMillis()
        val end = now + days.coerceIn(1, 30) * 86_400_000L
        val array = JSONArray()
        return try {
            val cursor = context.contentResolver.query(
                CalendarContract.Events.CONTENT_URI,
                arrayOf(
                    CalendarContract.Events.TITLE,
                    CalendarContract.Events.DTSTART,
                    CalendarContract.Events.EVENT_LOCATION
                ),
                "${CalendarContract.Events.DTSTART} >= ? AND ${CalendarContract.Events.DTSTART} <= ?",
                arrayOf(now.toString(), end.toString()),
                "${CalendarContract.Events.DTSTART} ASC"
            )
            cursor?.use {
                var count = 0
                while (it.moveToNext() && count < 20) {
                    array.put(
                        JSONObject().apply {
                            put("title", it.getString(0) ?: "Untitled Event")
                            put("start", it.getLong(1))
                            put("location", it.getString(2).orEmpty())
                        }
                    )
                    count++
                }
            }
            array.toString()
        } catch (_: Exception) {
            "[]"
        }
    }

    // --- 5. Storage & App Manager ---

    @JavascriptInterface
    fun scanUnwantedFiles(): String {
        val root = Environment.getExternalStorageDirectory()
        val rootCanonical = try {
            root.canonicalPath
        } catch (_: Exception) {
            return "[]"
        }

        val candidates = JSONArray()
        val sizeByName = mutableMapOf<String, File>()
        val tempExts = setOf("tmp", "temp", "log", "bak", "cache")
        val maxResults = 100
        val largeThreshold = 50L * 1024L * 1024L

        fun scanDir(dir: File, depth: Int) {
            if (depth > 4 || candidates.length() >= maxResults) return
            val children = dir.listFiles() ?: return
            for (file in children) {
                if (candidates.length() >= maxResults) return
                val name = file.name
                if (name.startsWith(".") || name.equals("Android", ignoreCase = true)) continue
                if (file.isDirectory) {
                    scanDir(file, depth + 1)
                    continue
                }
                val canonical = try {
                    file.canonicalPath
                } catch (_: Exception) {
                    continue
                }
                if (!canonical.startsWith(rootCanonical + File.separator)) continue

                val ext = file.extension.lowercase()
                val size = file.length()
                val sig = "${name.lowercase()}:$size"
                val category = when {
                    ext == "apk" -> "apk"
                    ext in tempExts -> "junk"
                    sizeByName.containsKey(sig) && size > 0 -> "duplicate"
                    size >= largeThreshold -> "large"
                    else -> null
                }
                sizeByName.putIfAbsent(sig, file)

                if (category != null) {
                    candidates.put(
                        JSONObject().apply {
                            put("path", canonical)
                            put("name", name)
                            put("sizeBytes", size)
                            put("category", category)
                        }
                    )
                }
            }
        }

        val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        val documents = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
        if (downloads.exists()) scanDir(downloads, 0)
        if (documents.exists()) scanDir(documents, 0)
        if (candidates.length() < maxResults && root.exists()) scanDir(root, 0)

        return candidates.toString()
    }

    @JavascriptInterface
    fun deleteFiles(pathsJson: String): String {
        val rootCanonical = try {
            Environment.getExternalStorageDirectory().canonicalPath
        } catch (e: Exception) {
            return statusJson(false, e.message ?: "Unable to resolve storage root.")
        }

        val deleted = JSONArray()
        val failed = JSONArray()
        return try {
            val array = JSONArray(pathsJson)
            for (i in 0 until array.length()) {
                val rawPath = array.optString(i)
                val target = File(rawPath)
                val canonical = try {
                    target.canonicalPath
                } catch (_: Exception) {
                    failed.put(rawPath)
                    continue
                }
                if (!canonical.startsWith(rootCanonical + File.separator) || !target.exists() || !target.isFile) {
                    failed.put(rawPath)
                    continue
                }
                if (target.delete()) deleted.put(canonical) else failed.put(canonical)
            }
            JSONObject().apply {
                put("ok", deleted.length() > 0)
                put("deletedCount", deleted.length())
                put("failedCount", failed.length())
                put("deleted", deleted)
                put("failed", failed)
            }.toString()
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to delete selected files.")
        }
    }

    @JavascriptInterface
    fun getInstalledApps(): String {
        val pm = context.packageManager
        val launchIntent = Intent(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        val resolveInfos = pm.queryIntentActivities(launchIntent, 0)
        val entries = mutableListOf<JSONObject>()
        val seen = mutableSetOf<String>()
        for (info in resolveInfos) {
            val pkg = info.activityInfo.packageName
            if (!seen.add(pkg)) continue
            val label = try {
                info.loadLabel(pm).toString()
            } catch (_: Exception) {
                pkg
            }
            val appInfo = info.activityInfo.applicationInfo
            val isSystem = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            val iconDataUrl = try {
                drawableToBase64Png(info.loadIcon(pm), 96)
            } catch (_: Exception) {
                ""
            }
            entries.add(
                JSONObject().apply {
                    put("name", label)
                    put("packageName", pkg)
                    put("isSystem", isSystem)
                    if (iconDataUrl.isNotEmpty()) put("icon", iconDataUrl)
                }
            )
        }
        entries.sortBy { it.optString("name").lowercase(Locale.getDefault()) }
        val array = JSONArray()
        for (item in entries) {
            array.put(item)
        }
        return array.toString()
    }

    private fun drawableToBase64Png(drawable: Drawable, sizePx: Int): String {
        val bitmap = if (drawable is BitmapDrawable && drawable.bitmap != null && !drawable.bitmap.isRecycled) {
            Bitmap.createScaledBitmap(drawable.bitmap, sizePx, sizePx, true)
        } else {
            val bmp = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bmp)
            drawable.setBounds(0, 0, canvas.width, canvas.height)
            drawable.draw(canvas)
            bmp
        }
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 90, out)
        val base64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        return "data:image/png;base64,$base64"
    }

    @JavascriptInterface
    fun launchApp(packageName: String): Boolean {
        return try {
            val intent = context.packageManager.getLaunchIntentForPackage(packageName.trim()) ?: return false
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun openDefaultLauncherSettings() {
        launchSettingsIntent(Settings.ACTION_HOME_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
    }

    @JavascriptInterface
    fun uninstallApp(packageName: String): Boolean {
        val pkg = packageName.trim()
        if (pkg.isEmpty() || pkg == context.packageName) return false
        return try {
            val intent = Intent(Intent.ACTION_DELETE, Uri.parse("package:$pkg")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    // --- 6. System, Hardware, Clipboard & Maps ---

    @JavascriptInterface
    fun setSystemSetting(type: String, value: String): String {
        return try {
            when (type.lowercase()) {
                "brightness" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.System.canWrite(context)) {
                        return statusJson(false, "Modify System Settings permission is required for brightness.")
                    }
                    val pct = value.toIntOrNull()?.coerceIn(0, 100) ?: 50
                    val level = (pct * 255) / 100
                    Settings.System.putInt(
                        context.contentResolver,
                        Settings.System.SCREEN_BRIGHTNESS_MODE,
                        Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
                    )
                    Settings.System.putInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, level)
                    statusJson(true, "Brightness set to $pct%.")
                }
                "volume_media", "volume", "volume_ring", "volume_alarm" -> {
                    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                    val stream = when (type.lowercase()) {
                        "volume_ring" -> AudioManager.STREAM_RING
                        "volume_alarm" -> AudioManager.STREAM_ALARM
                        else -> AudioManager.STREAM_MUSIC
                    }
                    val maxVol = audio.getStreamMaxVolume(stream)
                    val pct = value.toIntOrNull()?.coerceIn(0, 100) ?: 50
                    val target = (pct * maxVol) / 100
                    audio.setStreamVolume(stream, target, AudioManager.FLAG_SHOW_UI)
                    statusJson(true, "Volume set to $pct%.")
                }
                "dnd" -> {
                    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !nm.isNotificationPolicyAccessGranted) {
                        launchSettingsIntent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
                        return statusJson(false, "Grant Do Not Disturb access in settings first.")
                    }
                    val on = value.equals("on", true) || value.equals("true", true)
                    nm.setInterruptionFilter(
                        if (on) NotificationManager.INTERRUPTION_FILTER_PRIORITY
                        else NotificationManager.INTERRUPTION_FILTER_ALL
                    )
                    statusJson(true, if (on) "Do Not Disturb enabled." else "Do Not Disturb disabled.")
                }
                "flashlight" -> {
                    val cam = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
                    val camId = cam.cameraIdList.firstOrNull()
                        ?: return statusJson(false, "No camera flash found.")
                    val on = value.equals("on", true) || value.equals("true", true)
                    cam.setTorchMode(camId, on)
                    statusJson(true, if (on) "Flashlight turned on." else "Flashlight turned off.")
                }
                "wifi_panel" -> {
                    val action = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        Settings.Panel.ACTION_WIFI
                    } else {
                        Settings.ACTION_WIFI_SETTINGS
                    }
                    launchSettingsIntent(action)
                    statusJson(true, "Opened Wi-Fi panel.")
                }
                "bluetooth_panel" -> {
                    launchSettingsIntent(Settings.ACTION_BLUETOOTH_SETTINGS)
                    statusJson(true, "Opened Bluetooth settings.")
                }
                "alarm" -> {
                    val parts = value.split(":")
                    val hour = parts.getOrNull(0)?.toIntOrNull() ?: 7
                    val minute = parts.getOrNull(1)?.toIntOrNull() ?: 0
                    val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                        putExtra(AlarmClock.EXTRA_HOUR, hour.coerceIn(0, 23))
                        putExtra(AlarmClock.EXTRA_MINUTES, minute.coerceIn(0, 59))
                        putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(intent)
                    statusJson(true, "Alarm set for %02d:%02d.".format(hour, minute))
                }
                else -> statusJson(false, "Unknown setting type '$type'.")
            }
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to update setting '$type'.")
        }
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun getDeviceStatusJson(): String {
        val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL
        val batteryPct = if (level >= 0 && scale > 0) (level * 100) / scale else -1

        val locationObj = JSONObject()
        if (hasPermission(Manifest.permission.ACCESS_FINE_LOCATION) ||
            hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
        ) {
            val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            val loc = lm?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                ?: lm?.getLastKnownLocation(LocationManager.GPS_PROVIDER)
            if (loc != null) {
                locationObj.put("lat", loc.latitude)
                locationObj.put("lng", loc.longitude)
            }
        }

        val freeStorageGb = try {
            val stat = android.os.StatFs(Environment.getDataDirectory().path)
            val freeBytes = stat.availableBlocksLong * stat.blockSizeLong
            Math.round((freeBytes / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0
        } catch (_: Exception) {
            -1.0
        }

        val networkType = try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && cm != null) {
                val caps = cm.getNetworkCapabilities(cm.activeNetwork)
                when {
                    caps == null -> "Offline"
                    caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                    caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> "Cellular"
                    caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
                    else -> "Online"
                }
            } else {
                "Online"
            }
        } catch (_: Exception) {
            "Online"
        }

        return JSONObject().apply {
            put("batteryPct", batteryPct)
            put("charging", charging)
            if (freeStorageGb >= 0) put("freeStorageGb", freeStorageGb)
            put("networkType", networkType)
            put("location", locationObj)
        }.toString()
    }

    @JavascriptInterface
    fun navigateTo(place: String): String {
        val dest = place.trim()
        if (dest.isEmpty()) return statusJson(false, "Destination is required.")
        return try {
            val navIntent = Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=${Uri.encode(dest)}")).apply {
                setPackage("com.google.android.apps.maps")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(navIntent)
            statusJson(true, "Starting Google Maps navigation to $dest.")
        } catch (_: Exception) {
            try {
                val geoIntent = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=${Uri.encode(dest)}")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(geoIntent)
                statusJson(true, "Opening maps for $dest.")
            } catch (e: Exception) {
                statusJson(false, e.message ?: "Unable to launch maps.")
            }
        }
    }

    @JavascriptInterface
    fun getClipboardText(): String {
        return try {
            val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cb?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    // --- Helpers ---

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }

    private fun resolveContactNumber(nameQuery: String): String? {
        if (!hasPermission(Manifest.permission.READ_CONTACTS)) return null
        val cursor = context.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            arrayOf(
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                ContactsContract.CommonDataKinds.Phone.NUMBER
            ),
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?",
            arrayOf("%$nameQuery%"),
            null
        )
        cursor?.use {
            if (it.moveToFirst()) return it.getString(1)
        }
        return null
    }

    private fun launchSettingsIntent(primaryAction: String, fallbackAction: String? = null) {
        try {
            val intent = Intent(primaryAction).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            context.startActivity(intent)
        } catch (_: Exception) {
            if (fallbackAction != null) {
                val fallback = Intent(fallbackAction).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                context.startActivity(fallback)
            }
        }
    }

    private fun openPackageSettings(primaryAction: String, fallbackAction: String? = null) {
        try {
            val intent = Intent(primaryAction, Uri.parse("package:${context.packageName}")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (_: Exception) {
            if (fallbackAction != null) {
                launchSettingsIntent(fallbackAction)
            }
        }
    }

    private fun statusJson(ok: Boolean, message: String): String {
        return JSONObject().apply {
            put("ok", ok)
            put("message", message)
        }.toString()
    }

    private fun buildErrorJson(code: Int, message: String): String {
        val errorObj = JSONObject().apply {
            if (code > 0) put("code", code)
            put("message", message)
            put("status", "BRIDGE_ERROR")
        }
        return JSONObject().put("error", errorObj).toString()
    }
}
