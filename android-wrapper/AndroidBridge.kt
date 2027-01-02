package com.sachu.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlarmManager
import android.app.PendingIntent
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.WallpaperManager
import android.app.role.RoleManager
import android.app.usage.UsageStatsManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.ContentValues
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
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.ToneGenerator
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.ParcelFileDescriptor
import android.os.StatFs
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Settings
import android.provider.Telephony
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.telecom.TelecomManager
import android.telephony.SmsManager
import android.telephony.TelephonyManager
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.function.Consumer

/**
 * Full-access native JavaScript bridge exposed to the SACHU AI web app as `window.AndroidBridge`.
 */
class AndroidBridge(
    private val context: Context,
    webView: WebView? = null
) : TextToSpeech.OnInitListener {

    companion object {
        const val LOCKED_ERROR_MESSAGE = "LOCKED: Please unlock your device first."
        const val POWER_OFF_ERROR_MESSAGE = "SYSTEM OFFLINE: Master Power is turned off."
        const val KEY_MASTER_POWER_ON = "master_power_on"
        const val KEY_ELEVENLABS_API_KEY = "elevenlabs_api_key"
        const val KEY_ELEVENLABS_VOICE_ID = "elevenlabs_voice_id"
        const val KEY_USER_HONORIFIC = "user_honorific"
        const val KEY_VOICE_LANGUAGE = "voice_language"
        const val KEY_OPENROUTER_API_KEY = "openrouter_api_key"
        const val KEY_MEMORY_VAULT_JSON = "memory_vault_json"
        const val KEY_LATEST_URGENT_ALERT_JSON = "latest_urgent_alert_json"
        const val KEY_WHATSAPP_AUTO_REPLY_ENABLED = "whatsapp_auto_reply_enabled"
        const val KEY_WHATSAPP_AUTO_REPLY_WHITELIST_JSON = "whatsapp_auto_reply_whitelist_json"
        const val CALL_EVENT_DEBOUNCE_MS = 10_000L
        const val ACTION_EXECUTE_SCHEDULED_CALL = "com.sachu.assistant.ACTION_EXECUTE_SCHEDULED_CALL"
        const val EXTRA_CALL_NAME = "EXTRA_CALL_NAME"
        const val EXTRA_CALL_NUMBER = "EXTRA_CALL_NUMBER"
        const val VOICE_ID_MALE = "TDTTIZEngvvWARkECefs"
        const val VOICE_ID_FEMALE = "weA4Q36twV5kwSaTEL0Q"
        const val VOICE_ID_TAMIL_RAJAN = "NsQE1nARp8lz1QelRCh9"
        const val ELEVENLABS_MODEL_ID = "eleven_multilingual_v2"
        const val UTTERANCE_WA_VOICE_NOTE = "wa_voice_note"

        private val speechExecutor: ExecutorService = Executors.newSingleThreadExecutor()
        private val callDebounceLock = Any()

        @Volatile
        private var sharedMediaPlayer: MediaPlayer? = null

        @Volatile
        var isPhoneCallActive: Boolean = false

        @Volatile
        var lastCallEventAtMs: Long = 0L

        @Volatile
        private var savedAudioModeBeforeCall: Int = AudioManager.MODE_NORMAL

        @Volatile
        private var wasAudioSuspendedForCall: Boolean = false

        fun tryAcquireCallEventDebounce(minGapMs: Long = CALL_EVENT_DEBOUNCE_MS): Boolean {
            synchronized(callDebounceLock) {
                val now = android.os.SystemClock.elapsedRealtime()
                if (lastCallEventAtMs != 0L && (now - lastCallEventAtMs) in 0 until minGapMs) {
                    return false
                }
                lastCallEventAtMs = now
                return true
            }
        }

        fun isTelephonyOrAudioCallActive(context: Context): Boolean {
            if (isPhoneCallActive) return true
            try {
                val am = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                if (am != null && (
                        am.mode == AudioManager.MODE_IN_CALL ||
                            am.mode == AudioManager.MODE_RINGTONE
                        )
                ) {
                    return true
                }
            } catch (_: Exception) {
                // ignore
            }
            try {
                if (ContextCompat.checkSelfPermission(
                        context.applicationContext,
                        Manifest.permission.READ_PHONE_STATE
                    ) == PackageManager.PERMISSION_GRANTED
                ) {
                    val tm = context.applicationContext.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
                    @Suppress("DEPRECATION")
                    val callState = tm?.callState ?: TelephonyManager.CALL_STATE_IDLE
                    if (callState == TelephonyManager.CALL_STATE_RINGING ||
                        callState == TelephonyManager.CALL_STATE_OFFHOOK
                    ) {
                        return true
                    }
                }
            } catch (_: Exception) {
                // ignore
            }
            return false
        }

        fun suspendAudioForPhoneCall(context: Context) {
            isPhoneCallActive = true
            releaseSharedMediaPlayer()
            try {
                val am = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                if (am != null && !wasAudioSuspendedForCall) {
                    savedAudioModeBeforeCall = am.mode
                    wasAudioSuspendedForCall = true
                    @Suppress("DEPRECATION")
                    am.abandonAudioFocus(null)
                }
            } catch (_: Exception) {
                // ignore
            }
            WakeWordService.pauseForPhoneCall(context.applicationContext)
            SachuNotificationListenerService.pauseForPhoneCall()
        }

        fun restoreAudioAfterPhoneCall(context: Context) {
            isPhoneCallActive = false
            try {
                val am = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                if (am != null && wasAudioSuspendedForCall) {
                    wasAudioSuspendedForCall = false
                    if (am.mode == AudioManager.MODE_IN_COMMUNICATION || am.mode == AudioManager.MODE_RINGTONE) {
                        am.mode = AudioManager.MODE_NORMAL
                    }
                    savedAudioModeBeforeCall = AudioManager.MODE_NORMAL
                    @Suppress("DEPRECATION")
                    am.abandonAudioFocus(null)
                }
            } catch (_: Exception) {
                wasAudioSuspendedForCall = false
            }
            WakeWordService.resumeAfterPhoneCall(context.applicationContext)
        }

        fun getVoiceLanguage(context: Context): String {
            return try {
                val prefs = context.applicationContext.getSharedPreferences(
                    CallRejectActionReceiver.PREFS_NAME,
                    Context.MODE_PRIVATE
                )
                val raw = prefs.getString(KEY_VOICE_LANGUAGE, "en").orEmpty().trim().lowercase(Locale.ROOT)
                if (raw == "ta" || raw == "tamil" || raw == "tanglish") "ta" else "en"
            } catch (_: Exception) {
                "en"
            }
        }

        fun isTamilTanglishMode(context: Context): Boolean {
            return getVoiceLanguage(context) == "ta"
        }

        fun resolveVoiceIdForSpeech(context: Context, isCallRejection: Boolean = false): String {
            val isFemale = getActiveHonorificLabel(context) == "Ma'am"
            if (isCallRejection) {
                return if (isFemale) VOICE_ID_FEMALE else VOICE_ID_MALE
            }
            if (isTamilTanglishMode(context)) {
                return VOICE_ID_TAMIL_RAJAN
            }
            return if (isFemale) VOICE_ID_FEMALE else VOICE_ID_MALE
        }

        fun releaseSharedMediaPlayer() {
            val player = sharedMediaPlayer
            sharedMediaPlayer = null
            if (player != null) {
                try {
                    player.setOnCompletionListener(null)
                    player.setOnErrorListener(null)
                    if (player.isPlaying) {
                        player.stop()
                    }
                } catch (_: Exception) {
                    // ignore stop race
                }
                try {
                    player.release()
                } catch (_: Exception) {
                    // ignore release race
                }
            }
        }

        fun fetchElevenLabsAudioBytesStatic(text: String, apiKey: String, voiceId: String): ByteArray? {
            val models = arrayOf(ELEVENLABS_MODEL_ID, "eleven_flash_v2_5", "eleven_turbo_v2_5")
            val safeVoiceId = Uri.encode(voiceId)
            for (modelId in models) {
                var conn: HttpURLConnection? = null
                try {
                    val endpoint = URL("https://api.elevenlabs.io/v1/text-to-speech/$safeVoiceId")
                    if (!endpoint.protocol.equals("https", ignoreCase = true) ||
                        !endpoint.host.equals("api.elevenlabs.io", ignoreCase = true)
                    ) {
                        return null
                    }
                    conn = (endpoint.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 10_000
                        readTimeout = 20_000
                        doOutput = true
                        doInput = true
                        useCaches = false
                        instanceFollowRedirects = false
                        setRequestProperty("xi-api-key", apiKey)
                        setRequestProperty("Accept", "audio/mpeg")
                        setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                    }
                    val payload = JSONObject().apply {
                        put("text", text)
                        put("model_id", modelId)
                        put(
                            "voice_settings",
                            JSONObject().apply {
                                put("stability", 0.45)
                                put("similarity_boost", 0.80)
                            }
                        )
                    }.toString()
                    conn.outputStream.use { out ->
                        out.write(payload.toByteArray(Charsets.UTF_8))
                        out.flush()
                    }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        val bytes = conn.inputStream.use { it.readBytes() }
                        if (bytes.isNotEmpty()) return bytes
                    } else if (code == 401 || code == 402 || code == 429) {
                        Log.w("SachuVoice", "ElevenLabs stopped (HTTP $code) — falling back to native TTS")
                        return null
                    } else {
                        Log.w("SachuVoice", "ElevenLabs model $modelId returned HTTP $code")
                    }
                } catch (e: Exception) {
                    Log.w("SachuVoice", "ElevenLabs fetch failed ($modelId): ${e.message}")
                } finally {
                    conn?.disconnect()
                }
            }
            return null
        }

        private fun applyOfflineTamilMaleVoice(tts: TextToSpeech) {
            try {
                val taLocale = Locale("ta", "IN")
                val tamilMaleVoice = tts.voices.orEmpty().firstOrNull { v ->
                    v.locale?.language.equals("ta", ignoreCase = true) &&
                        !v.isNetworkConnectionRequired &&
                        !v.name.lowercase(Locale.ROOT).contains("female") &&
                        !v.name.lowercase(Locale.ROOT).contains("woman")
                } ?: tts.voices.orEmpty().firstOrNull { v ->
                    v.locale?.language.equals("ta", ignoreCase = true)
                }
                if (tamilMaleVoice != null) {
                    tts.voice = tamilMaleVoice
                } else {
                    val res = tts.setLanguage(taLocale)
                    if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.language = Locale.ENGLISH
                    }
                }
            } catch (e: Exception) {
                Log.w("SachuVoice", "Tamil voice lookup failed: ${e.message}")
            }
            tts.setPitch(0.85f)
            tts.setSpeechRate(0.95f)
        }

        private fun speakOrSynthesizeOfflineTts(
            appCtx: Context,
            cleaned: String,
            isCallRejection: Boolean,
            outputFileOrNull: File?,
            audioUsage: Int,
            onComplete: ((Boolean) -> Unit)?
        ) {
            val mainHandler = Handler(Looper.getMainLooper())
            val isTamilMode = !isCallRejection && (
                isTamilTanglishMode(appCtx) ||
                    Regex("[\\u0B80-\\u0BFF]").containsMatchIn(cleaned)
                )

            mainHandler.post {
                var oneShotTts: TextToSpeech? = null
                oneShotTts = TextToSpeech(appCtx) { status ->
                    val tts = oneShotTts ?: return@TextToSpeech
                    if (status != TextToSpeech.SUCCESS) {
                        Log.w("SachuVoice", "Offline TTS init failed: status=$status")
                        try { tts.shutdown() } catch (_: Exception) {}
                        onComplete?.invoke(false)
                        return@TextToSpeech
                    }

                    try {
                        val attrs = AudioAttributes.Builder()
                            .setUsage(audioUsage)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                        tts.setAudioAttributes(attrs)
                    } catch (_: Exception) {
                        // ignore audio attributes race
                    }

                    if (isTamilMode) {
                        applyOfflineTamilMaleVoice(tts)
                    } else {
                        CallRejectActionReceiver.applySachuVoiceProfile(appCtx, tts)
                    }

                    val utteranceId = "sachu_helper_${System.currentTimeMillis()}"
                    tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(id: String?) {}

                        override fun onDone(id: String?) {
                            if (id == utteranceId) {
                                val delayMs = if (outputFileOrNull != null) 650L else 50L
                                mainHandler.postDelayed({
                                    val ok = outputFileOrNull == null ||
                                        (outputFileOrNull.exists() && outputFileOrNull.length() > 100L)
                                    try { tts.shutdown() } catch (_: Exception) {}
                                    onComplete?.invoke(ok)
                                }, delayMs)
                            }
                        }

                        @Deprecated("Deprecated in Java")
                        override fun onError(id: String?) {
                            if (id == utteranceId) {
                                mainHandler.post {
                                    try { tts.shutdown() } catch (_: Exception) {}
                                    onComplete?.invoke(false)
                                }
                            }
                        }

                        override fun onError(id: String?, errorCode: Int) {
                            if (id == utteranceId) {
                                mainHandler.post {
                                    try { tts.shutdown() } catch (_: Exception) {}
                                    onComplete?.invoke(false)
                                }
                            }
                        }
                    })

                    if (outputFileOrNull != null) {
                        val padded = cleaned + CallRejectActionReceiver.TRAILING_SILENCE_PADDING
                        val params = Bundle().apply {
                            putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId)
                        }
                        val res = tts.synthesizeToFile(padded, params, outputFileOrNull, utteranceId)
                        if (res == TextToSpeech.ERROR) {
                            try { tts.shutdown() } catch (_: Exception) {}
                            onComplete?.invoke(false)
                        }
                    } else {
                        val params = Bundle().apply {
                            putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId)
                            putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                        }
                        val res = tts.speak(cleaned, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
                        if (res == TextToSpeech.ERROR) {
                            try { tts.shutdown() } catch (_: Exception) {}
                            onComplete?.invoke(false)
                        }
                    }
                }
            }
        }

        /**
         * Unified ElevenLabs + Offline Native TTS speech & synthesis helper.
         * - Respects `voice_language` (`"en"` or `"ta"`) and `honorific` (`"Sir"` / `"Ma'am"`),
         *   unless `isCallRejection = true`, in which case English (`Sir` / `Ma'am`) is strictly enforced.
         * - Uses `eleven_multilingual_v2` via ElevenLabs REST API when `elevenlabs_api_key` is set and online.
         * - Automatically falls back to offline native Android TTS on missing key, offline, or non-200 HTTP.
         */
        fun speakOrSynthesizeWithSachuVoice(
            context: Context,
            text: String,
            isCallRejection: Boolean = false,
            outputFileOrNull: File? = null,
            audioUsage: Int = AudioAttributes.USAGE_MEDIA,
            onComplete: ((Boolean) -> Unit)? = null
        ) {
            val appCtx = context.applicationContext
            val mainHandler = Handler(Looper.getMainLooper())
            if (!isMasterPowerOn(appCtx) && !isCallRejection) {
                mainHandler.post { onComplete?.invoke(false) }
                return
            }
            val cleaned = text.replace(Regex("[*_`#>\\[\\]]"), "").trim()
            if (cleaned.isEmpty()) {
                mainHandler.post { onComplete?.invoke(false) }
                return
            }

            speechExecutor.execute {
                val prefs = appCtx.getSharedPreferences(CallRejectActionReceiver.PREFS_NAME, Context.MODE_PRIVATE)
                val apiKey = prefs.getString(KEY_ELEVENLABS_API_KEY, "").orEmpty().trim()
                val voiceId = resolveVoiceIdForSpeech(appCtx, isCallRejection)

                if (apiKey.isNotEmpty() && checkNetworkAvailable(appCtx)) {
                    val audioBytes = fetchElevenLabsAudioBytesStatic(cleaned, apiKey, voiceId)
                    if (audioBytes != null && audioBytes.isNotEmpty()) {
                        if (outputFileOrNull != null) {
                            try {
                                outputFileOrNull.parentFile?.mkdirs()
                                FileOutputStream(outputFileOrNull).use { out ->
                                    out.write(audioBytes)
                                    out.flush()
                                }
                                mainHandler.post { onComplete?.invoke(true) }
                                return@execute
                            } catch (e: Exception) {
                                Log.w("SachuVoice", "Failed writing ElevenLabs file: ${e.message}")
                            }
                        } else {
                            val tempFile = try {
                                File(appCtx.cacheDir, "sachu_el_${System.currentTimeMillis()}.mp3").also { f ->
                                    FileOutputStream(f).use { out ->
                                        out.write(audioBytes)
                                        out.flush()
                                    }
                                }
                            } catch (e: Exception) {
                                Log.w("SachuVoice", "Failed writing ElevenLabs temp MP3: ${e.message}")
                                null
                            }
                            if (tempFile != null) {
                                mainHandler.post {
                                    releaseSharedMediaPlayer()
                                    try {
                                        val attrs = AudioAttributes.Builder()
                                            .setUsage(audioUsage)
                                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                            .build()
                                        val player = MediaPlayer().apply {
                                            setAudioAttributes(attrs)
                                            setDataSource(tempFile.absolutePath)
                                            setVolume(1.0f, 1.0f)
                                            setOnCompletionListener {
                                                releaseSharedMediaPlayer()
                                                tempFile.delete()
                                                onComplete?.invoke(true)
                                            }
                                            setOnErrorListener { _, _, _ ->
                                                releaseSharedMediaPlayer()
                                                tempFile.delete()
                                                speakOrSynthesizeOfflineTts(
                                                    appCtx,
                                                    cleaned,
                                                    isCallRejection,
                                                    null,
                                                    audioUsage,
                                                    onComplete
                                                )
                                                true
                                            }
                                            prepare()
                                            start()
                                        }
                                        sharedMediaPlayer = player
                                        return@post
                                    } catch (e: Exception) {
                                        Log.w("SachuVoice", "MediaPlayer failed for ElevenLabs: ${e.message}")
                                        releaseSharedMediaPlayer()
                                        tempFile.delete()
                                        speakOrSynthesizeOfflineTts(
                                            appCtx,
                                            cleaned,
                                            isCallRejection,
                                            null,
                                            audioUsage,
                                            onComplete
                                        )
                                    }
                                }
                                return@execute
                            }
                        }
                    }
                }

                // Fallback to offline native Android TextToSpeech
                speakOrSynthesizeOfflineTts(
                    appCtx,
                    cleaned,
                    isCallRejection,
                    outputFileOrNull,
                    audioUsage,
                    onComplete
                )
            }
        }

        /**
         * Normalizes a raw contact phone value into ONE clean dialable number (max 13 chars).
         * Prevents dialing concatenated multi-number strings (e.g., 28+ digits).
         */
        fun normalizeSinglePhoneNumber(raw: String): String? {
            val firstChunk = raw.trim()
                .split(Regex("[,;\\n\\r|/]+"))
                .firstOrNull { chunk -> chunk.count { it.isDigit() } >= 10 }
                ?: return null
            val stripped = firstChunk.replace(Regex("[^+0-9]"), "")
            val hasLeadingPlus = stripped.startsWith("+")
            val digits = stripped.replace("+", "")
            if (digits.length < 10) return null

            val normalized = when {
                hasLeadingPlus && digits.length in 10..12 -> "+$digits"
                digits.length == 10 -> "+91$digits"
                digits.length == 11 && digits.startsWith("0") -> "+91${digits.drop(1)}"
                digits.length == 12 && digits.startsWith("91") -> "+$digits"
                else -> "+91${digits.takeLast(10)}"
            }
            return if (isDialablePhoneLength(normalized)) normalized else null
        }

        fun isDialablePhoneLength(number: String): Boolean {
            return number.length in 10..14 && number.all { it.isDigit() || it == '+' }
        }

        private val CALL_MESSAGE_SEPARATOR_REGEX = Regex(
            "\\b(?:and\\s+tell|and\\s+inform|and\\s+say|and\\s+ask|to\\s+tell|to\\s+inform|to\\s+say|to\\s+ask|tell\\s+(?:him|her|them)|inform\\s+(?:him|her|them)|say\\s+to\\s+(?:him|her|them)|let\\s+(?:him|her|them)\\s+know|ask\\s+(?:him|her|them)|let\\s+know|tell|inform|say)\\b",
            RegexOption.IGNORE_CASE
        )

        data class ParsedCallCommand(
            val contactName: String,
            val rawMessage: String?,
            val spokenMessage: String?,
            val isRelay: Boolean
        )

        fun rewriteFirstPersonToThirdPerson(rawMessage: String, honorific: String): String {
            val lowerH = honorific.trim().lowercase(Locale.ROOT)
            val isFemale = lowerH == "ma'am" || lowerH == "maam" || lowerH == "madam"
            val subj = if (isFemale) "she" else "he"
            val poss = if (isFemale) "her" else "his"
            val obj = if (isFemale) "her" else "him"
            return rawMessage.trim()
                .replace(Regex("[.!?]+$"), "")
                .replace(Regex("\\bI['’]m\\b", RegexOption.IGNORE_CASE), "$subj's")
                .replace(Regex("\\bI\\s+am\\b", RegexOption.IGNORE_CASE), "$subj is")
                .replace(Regex("\\bI['’]ll\\b", RegexOption.IGNORE_CASE), "$subj'll")
                .replace(Regex("\\bI['’]ve\\b", RegexOption.IGNORE_CASE), "$subj has")
                .replace(Regex("\\bI['’]d\\b", RegexOption.IGNORE_CASE), "$subj'd")
                .replace(Regex("\\bI\\s+don['’]t\\b", RegexOption.IGNORE_CASE), "$subj doesn't")
                .replace(Regex("\\bI\\s+do\\s+not\\b", RegexOption.IGNORE_CASE), "$subj does not")
                .replace(Regex("\\bI\\s+can['’]t\\b", RegexOption.IGNORE_CASE), "$subj cannot")
                .replace(Regex("\\bI\\s+won['’]t\\b", RegexOption.IGNORE_CASE), "$subj won't")
                .replace(Regex("\\bI\\s+want\\b", RegexOption.IGNORE_CASE), "$subj wants")
                .replace(Regex("\\bI\\s+need\\b", RegexOption.IGNORE_CASE), "$subj needs")
                .replace(Regex("\\bI\\s+will\\b", RegexOption.IGNORE_CASE), "$subj will")
                .replace(Regex("\\bI\\b"), subj)
                .replace(Regex("\\bi\\b"), subj)
                .replace(Regex("\\bmy\\b", RegexOption.IGNORE_CASE), poss)
                .replace(Regex("\\bme\\b", RegexOption.IGNORE_CASE), obj)
                .replace(Regex("\\s{2,}"), " ")
                .trim()
        }

        fun formatRelaySpokenMessage(rawMessage: String, honorific: String): String {
            val lowerH = honorific.trim().lowercase(Locale.ROOT)
            val isFemale = lowerH == "ma'am" || lowerH == "maam" || lowerH == "madam"
            val label = if (isFemale) "Ma'am" else "Sir"
            val pronounCap = if (isFemale) "She" else "He"
            val formatted = rewriteFirstPersonToThirdPerson(rawMessage, label)
            return "Hello, this is Sachu AI speaking on behalf of $label. $pronounCap wanted me to inform you that $formatted."
        }

        /**
         * Splits a call request into ONLY contactName (before first message separator)
         * and spokenMessage (after separator) so full sentences are never searched as contacts.
         */
        fun parseCallRelayCommand(input: String, honorific: String = "Sir"): ParsedCallCommand? {
            val trimmed = input.trim()
            if (trimmed.isEmpty()) return null
            val body = trimmed.replace(Regex("^call\\s+", RegexOption.IGNORE_CASE), "").trim()
            if (body.isEmpty()) return null
            val match = CALL_MESSAGE_SEPARATOR_REGEX.find(body)
            if (match == null) {
                val cleanContact = body.replace(Regex("[.!?]+$"), "").trim()
                if (cleanContact.isEmpty()) return null
                return ParsedCallCommand(cleanContact, null, null, false)
            }
            val contactName = body.substring(0, match.range.first)
                .trim()
                .replace(Regex("[,:.\\s-]+$"), "")
                .replace(Regex("\\b(?:and|to)\\s*$", RegexOption.IGNORE_CASE), "")
                .replace(Regex("[,:.\\s-]+$"), "")
                .trim()
            var rawMsg = body.substring(match.range.last + 1).trim()
                .replace(Regex("^[\\s,:;-]+"), "")
            var prev = ""
            while (rawMsg != prev) {
                prev = rawMsg
                rawMsg = rawMsg.replace(Regex("^(?:that|him|her|them)\\b[\\s,]*", RegexOption.IGNORE_CASE), "").trim()
            }
            rawMsg = rawMsg.replace(Regex("[.!?]+$"), "").trim()
            if (contactName.isEmpty()) return null
            if (rawMsg.isEmpty()) return ParsedCallCommand(contactName, null, null, false)
            return ParsedCallCommand(
                contactName = contactName,
                rawMessage = rawMsg,
                spokenMessage = formatRelaySpokenMessage(rawMsg, honorific),
                isRelay = true
            )
        }

        fun enableSpeakerphoneOnAudioManager(context: Context) {
            try {
                val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
                am.mode = AudioManager.MODE_IN_COMMUNICATION
                am.isMicrophoneMute = false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val speaker = am.availableCommunicationDevices
                        .firstOrNull { it.type == android.media.AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                    if (speaker != null) {
                        am.setCommunicationDevice(speaker)
                    }
                }
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = true
                val maxVoice = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
                val maxAlarm = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
                val maxMusic = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                am.setStreamVolume(AudioManager.STREAM_VOICE_CALL, maxVoice, 0)
                am.setStreamVolume(AudioManager.STREAM_ALARM, maxAlarm, 0)
                am.setStreamVolume(AudioManager.STREAM_MUSIC, maxMusic, 0)
            } catch (e: Exception) {
                Log.w("SachuTTS", "enableSpeakerphoneOnAudioManager failed: ${e.message}")
            }
        }

        @Volatile
        var pendingDeleteFile: String? = null

        @Volatile
        var pendingDeleteName: String? = null

        @Volatile
        var pendingDeleteSize: String? = null

        @Volatile
        private var activeInstance: WeakReference<AndroidBridge>? = null

        fun speakFromService(context: Context, text: String) {
            trySpeakFromService(context, text)
        }

        fun trySpeakFromService(context: Context, text: String): Boolean {
            if (!isMasterPowerOn(context)) return false
            val bridge = activeInstance?.get() ?: return false
            return try {
                bridge.speak(text)
                true
            } catch (_: Exception) {
                false
            }
        }

        fun stopSpeakingFromService(context: Context) {
            val bridge = activeInstance?.get() ?: return
            try {
                bridge.stopSpeaking()
            } catch (_: Exception) {
                // ignore stop race
            }
        }

        fun startVoiceListeningFromService(context: Context) {
            if (!isMasterPowerOn(context)) return
            val bridge = activeInstance?.get() ?: return
            bridge.mainHandler.post {
                try {
                    bridge.startNativeListening()
                } catch (_: Exception) {
                    // ignore mic start race
                }
            }
        }

        fun dispatchUniversalReplyFromService(
            context: Context,
            senderName: String,
            replyText: String
        ): Boolean {
            if (!isMasterPowerOn(context)) return false
            val cleanSender = senderName.trim()
            val cleanReply = replyText.trim()
            if (cleanReply.isEmpty()) return false

            // 1. Prefer active AndroidBridge (handles both RemoteInput AND direct WhatsApp auto-send fallback)
            val bridge = activeInstance?.get()
            if (bridge != null) {
                return try {
                    val raw = bridge.replyToUniversalNotification(cleanSender, cleanReply)
                    JSONObject(raw).optBoolean("ok", false)
                } catch (_: Exception) {
                    false
                }
            }

            // 2. Headless background path (screen off or MainActivity destroyed):
            //    use SachuNotificationListenerService directly via RemoteInput / accessibility fallback.
            val listener = SachuNotificationListenerService.instance ?: return false
            val res = listener.replyToUniversalNotification(cleanSender, cleanReply)
            return res.ok
        }

        fun speakRelayAtMaxVolume(context: Context, text: String) {
            if (!isMasterPowerOn(context)) return
            val bridge = activeInstance?.get() ?: return
            val cleaned = text.replace(Regex("[*_`#>\\[\\]]"), "").trim()
            if (cleaned.isEmpty()) return
            bridge.fallbackRelayToNativeTts(cleaned)
        }

        fun sendWhatsAppVoiceNoteFromService(
            context: Context,
            contactName: String,
            spokenMessage: String
        ): Pair<Boolean, String> {
            if (!isMasterPowerOn(context)) return false to POWER_OFF_ERROR_MESSAGE
            val bridge = activeInstance?.get()
                ?: return false to "AndroidBridge is not active to synthesize voice notes."
            val resJson = bridge.sendWhatsAppVoiceNote(contactName, spokenMessage)
            return try {
                val obj = JSONObject(resJson)
                obj.optBoolean("ok", false) to obj.optString("message", "Voice note request dispatched.")
            } catch (_: Exception) {
                false to resJson
            }
        }

        @SuppressLint("MissingPermission")
        fun executeAiRejectAndReply(context: Context, callerNumber: String, callerName: String) {
            if (!isMasterPowerOn(context)) return
            if (!tryAcquireCallEventDebounce(CALL_EVENT_DEBOUNCE_MS)) {
                Log.i("AIRejectReply", "Ignoring duplicate AI Reject & Reply trigger within 10s debounce window.")
                return
            }

            // 1. Immediately reject the call via TelecomManager.endCall()
            try {
                val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? android.telecom.TelecomManager
                if (telecom != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    val ended = telecom.endCall()
                    Log.i("AIRejectReply", "TelecomManager.endCall() result: $ended for $callerName ($callerNumber)")
                }
            } catch (e: Exception) {
                Log.e("AIRejectReply", "Failed to end incoming call: ${e.message}")
            }

            // 2. Resolve callerName from ContactsContract using PhoneLookup.CONTENT_FILTER_URI
            val resolvedName = resolveCallerNameFromContacts(context, callerNumber)
            val digitsOnly = callerNumber.replace(Regex("[^0-9]"), "")
            val clean10Digits = if (digitsOnly.length >= 10) digitsOnly.takeLast(10) else digitsOnly
            val searchQuery = if (!resolvedName.isNullOrBlank() && !resolvedName.all { it.isDigit() || it == '+' || it == ' ' || it == '-' }) {
                resolvedName.trim()
            } else if (callerName.isNotBlank() && callerName != callerNumber && callerName.any { it.isLetter() }) {
                callerName.trim()
            } else {
                clean10Digits
            }

            // 3. Format exact greeting matching active Sir / Ma'am honorific
            val isFemale = getActiveHonorificLabel(context) == "Ma'am"
            val honorificLabel = if (isFemale) "Ma'am" else "Sir"

            val messageText = if (isFemale) {
                CallRejectActionReceiver.REJECT_MESSAGE_MAAM
            } else {
                CallRejectActionReceiver.REJECT_MESSAGE_SIR
            }

            val appContext = context.applicationContext

            val hasWhatsApp = try {
                appContext.packageManager.getLaunchIntentForPackage("com.whatsapp") != null ||
                    appContext.packageManager.getLaunchIntentForPackage("com.whatsapp.w4b") != null
            } catch (_: Exception) {
                false
            }

            if (!hasWhatsApp || clean10Digits.isEmpty()) {
                fallbackToSendSms(appContext, clean10Digits, messageText)
                val confirmSpoken = if (isTamilTanglishMode(appContext)) {
                    "Call reject பண்ணிட்டேன் $honorificLabel, $searchQuery-க்கு English-ல SMS reply அனுப்பியாச்சு."
                } else {
                    "Call rejected and AI reply sent to $searchQuery, $honorificLabel."
                }
                speakOrSynthesizeWithSachuVoice(appContext, confirmSpoken, isCallRejection = false)
                return
            }

            val audioDir = File(appContext.cacheDir, "sachu_audio").apply { mkdirs() }
            val tempAudioFile = File(audioDir, "sachu_reject_${System.currentTimeMillis()}.tmp").apply {
                if (!exists()) createNewFile()
            }

            // Strictly English (isCallRejection = true) using ElevenLabs Villain/Female voice or English offline TTS
            speakOrSynthesizeWithSachuVoice(
                context = appContext,
                text = messageText,
                isCallRejection = true,
                outputFileOrNull = tempAudioFile,
                audioUsage = AudioAttributes.USAGE_MEDIA
            ) { synthOk ->
                if (!synthOk || !tempAudioFile.exists() || tempAudioFile.length() <= 100L) {
                    Log.e("AIRejectReply", "Call reject voice generation failed; fallback to SMS")
                    tempAudioFile.delete()
                    fallbackToSendSms(appContext, clean10Digits, messageText)
                    return@speakOrSynthesizeWithSachuVoice
                }

                val finalExt = try {
                    val header = ByteArray(4)
                    java.io.FileInputStream(tempAudioFile).use { it.read(header) }
                    if (header[0] == 'R'.code.toByte() && header[1] == 'I'.code.toByte()) "wav" else "mp3"
                } catch (_: Exception) {
                    "mp3"
                }
                val shareFile = File(audioDir, "sachu_voice_${System.currentTimeMillis()}.$finalExt")
                val readyFile = if (tempAudioFile.renameTo(shareFile)) shareFile else tempAudioFile

                try {
                    val uri = FileProvider.getUriForFile(
                        appContext,
                        "${appContext.packageName}.fileprovider",
                        readyFile
                    )

                    SachuAccessibilityService.pendingVoiceContact = searchQuery
                    SachuAccessibilityService.pendingVoiceStage = 1
                    SachuAccessibilityService.fallbackSmsNumber = clean10Digits
                    SachuAccessibilityService.fallbackSmsMessage = messageText

                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = if (finalExt == "wav") "audio/wav" else "audio/mpeg"
                        setPackage("com.whatsapp")
                        putExtra(Intent.EXTRA_STREAM, uri)
                        clipData = ClipData.newUri(appContext.contentResolver, "Sachu Voice", uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    appContext.startActivity(shareIntent)
                    SachuAccessibilityService.instance?.scheduleCleanVoiceAutoSend()
                } catch (e: Exception) {
                    Log.e("AIRejectReply", "Failed to launch WhatsApp share intent: ${e.message}")
                    fallbackToSendSms(appContext, clean10Digits, messageText)
                }
            }

            val confirmSpoken = if (isTamilTanglishMode(appContext)) {
                "Call reject பண்ணிட்டேன் $honorificLabel, $searchQuery-க்கு English-ல AI reply அனுப்பியாச்சு."
            } else {
                "Call rejected and AI reply sent to $searchQuery, $honorificLabel."
            }
            speakOrSynthesizeWithSachuVoice(appContext, confirmSpoken, isCallRejection = false)
        }

        fun resolveCallerNameFromContacts(context: Context, number: String): String? {
            if (number.isBlank()) return null
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
                return null
            }
            return try {
                val uri = Uri.withAppendedPath(
                    ContactsContract.PhoneLookup.CONTENT_FILTER_URI,
                    Uri.encode(number)
                )
                val projection = arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME)
                context.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val name = cursor.getString(0)?.trim()
                        if (!name.isNullOrEmpty()) name else null
                    } else null
                }
            } catch (e: Exception) {
                null
            }
        }

        fun fallbackToSendSms(context: Context, number: String, text: String) {
            val clean = number.replace(Regex("[^0-9+]"), "").trim()
            if (clean.isEmpty()) return
            try {
                val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    context.getSystemService(SmsManager::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    SmsManager.getDefault()
                }
                smsManager?.sendTextMessage(clean, null, text, null, null)
                Log.i("AIRejectReply", "Sent SMS fallback to $clean")
            } catch (e: Exception) {
                Log.e("AIRejectReply", "Failed to send SMS fallback: ${e.message}")
            }
        }

        fun getActiveHonorificLabel(context: Context): String {
            return CallRejectActionReceiver.getSavedHonorific(context)
        }

        fun isSpeakingFromService(): Boolean {
            return activeInstance?.get()?.isSpeaking() == true
        }

        fun notifyEarpieceCallEndedFromService() {
            activeInstance?.get()?.let { bridge ->
                bridge.privateEarpieceCallMode = false
                bridge.privateSpeakerphoneOn = false
                bridge.emitEarpieceCallEndedToWeb()
            }
        }

        fun listenForOrderConfirmation(context: Context) {
            if (!isMasterPowerOn(context)) return
            activeInstance?.get()?.startOrderConfirmationListeningInternal()
        }

        fun stopOrderConfirmation() {
            activeInstance?.get()?.stopOrderConfirmationListeningInternal()
        }

        fun isMasterPowerOn(context: Context): Boolean {
            return try {
                context.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
                    .getBoolean(KEY_MASTER_POWER_ON, true)
            } catch (_: Exception) {
                true
            }
        }

        fun isDeviceLocked(context: Context): Boolean {
            return try {
                val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
                keyguard?.isKeyguardLocked == true
            } catch (_: Exception) {
                false
            }
        }

        fun checkNetworkAvailable(context: Context): Boolean {
            return try {
                val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                    ?: return false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val network = cm.activeNetwork ?: return false
                    val caps = cm.getNetworkCapabilities(network) ?: return false
                    val hasTransport = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                    val hasInternet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    hasTransport && hasInternet
                } else {
                    @Suppress("DEPRECATION")
                    cm.activeNetworkInfo?.isConnected == true
                }
            } catch (_: Exception) {
                false
            }
        }

        fun isAllFilesPermissionGranted(context: Context): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Environment.isExternalStorageManager()
            } else {
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.READ_EXTERNAL_STORAGE
                ) == PackageManager.PERMISSION_GRANTED &&
                    ContextCompat.checkSelfPermission(
                        context,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE
                    ) == PackageManager.PERMISSION_GRANTED
            }
        }

        fun isAccessibilityServiceEnabled(context: Context): Boolean {
            if (SachuAccessibilityService.instance != null) return true
            return try {
                val enabledServices = Settings.Secure.getString(
                    context.contentResolver,
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
                ).orEmpty()
                if (enabledServices.isBlank()) return false
                val normalized = enabledServices.lowercase(Locale.ROOT)
                val component = ComponentName(context, SachuAccessibilityService::class.java)
                val fullName = component.flattenToString().lowercase(Locale.ROOT)
                val shortName = component.flattenToShortString().lowercase(Locale.ROOT)
                val pkgName = context.packageName.lowercase(Locale.ROOT)
                normalized.contains(fullName) ||
                    normalized.contains(shortName) ||
                    normalized.contains(pkgName)
            } catch (_: Exception) {
                false
            }
        }

        fun formatFileSize(bytes: Long): String {
            return when {
                bytes < 1024L -> "$bytes B"
                bytes < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
                bytes < 1024L * 1024L * 1024L -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
                else -> String.format(Locale.US, "%.2f GB", bytes / (1024.0 * 1024.0 * 1024.0))
            }
        }

        private fun matchesCategory(file: File, category: String): Boolean {
            val ext = file.extension.lowercase(Locale.ROOT)
            return when (category.trim().lowercase(Locale.ROOT)) {
                "video", "videos", "movie", "movies" ->
                    ext in setOf("mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "m4v")
                "audio", "music", "song", "songs" ->
                    ext in setOf("mp3", "wav", "m4a", "flac", "aac", "ogg")
                "document", "documents", "doc", "pdf" ->
                    ext in setOf("pdf", "doc", "docx", "txt", "ppt", "pptx", "xls", "xlsx")
                "image", "images", "photo", "photos" ->
                    ext in setOf("jpg", "jpeg", "png", "webp", "gif")
                "apk" -> ext == "apk"
                else -> true
            }
        }

        fun prepareDeleteRecentFileStatic(
            context: Context,
            category: String,
            folder: String = "Download"
        ): String {
            if (!isMasterPowerOn(context)) {
                return POWER_OFF_ERROR_MESSAGE
            }
            if (isDeviceLocked(context)) {
                return LOCKED_ERROR_MESSAGE
            }
            val allFilesOk = isAllFilesPermissionGranted(context)
            val accessibilityOk = isAccessibilityServiceEnabled(context)
            val missing = mutableListOf<String>()
            if (!allFilesOk) missing.add("All Files Storage Manager")
            if (!accessibilityOk) missing.add("Accessibility Service")

            if (!allFilesOk) {
                val missingArr = JSONArray().apply { missing.forEach { put(it) } }
                val missingLabel = missing.joinToString(" and ")
                val msg = "Missing required permission: $missingLabel. Open settings to grant All Files Storage Manager permission so I can scan your Downloads folder."
                return JSONObject().apply {
                    put("ok", false)
                    put("found", false)
                    put("needsPermission", true)
                    put("accessibilityEnabled", accessibilityOk)
                    put("allFilesEnabled", false)
                    put("missingPermissions", missingArr)
                    put("message", msg)
                    put("speak", msg)
                }.toString()
            }

            val rootCanonical = try {
                Environment.getExternalStorageDirectory().canonicalPath
            } catch (e: Exception) {
                val msg = "Unable to resolve device storage root."
                return JSONObject().apply {
                    put("ok", false)
                    put("found", false)
                    put("message", msg)
                    put("speak", msg)
                }.toString()
            }

            val targetDir = when (folder.trim().lowercase(Locale.ROOT)) {
                "download", "downloads", "" ->
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                "movies", "movie" ->
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES)
                "dcim" ->
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM)
                "documents", "document" ->
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
                else ->
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            }

            if (!targetDir.exists() || !targetDir.isDirectory) {
                val msg = "Downloads folder could not be accessed."
                return JSONObject().apply {
                    put("ok", false)
                    put("found", false)
                    put("message", msg)
                    put("speak", msg)
                }.toString()
            }

            var newestFile: File? = null
            var newestModified = -1L

            fun scan(dir: File, depth: Int) {
                if (depth > 2) return
                val children = dir.listFiles() ?: return
                for (entry in children) {
                    if (entry.name.startsWith(".")) continue
                    if (entry.isDirectory) {
                        scan(entry, depth + 1)
                        continue
                    }
                    if (!entry.isFile || !matchesCategory(entry, category)) continue
                    val canonical = try { entry.canonicalPath } catch (_: Exception) { continue }
                    if (!canonical.startsWith(rootCanonical + File.separator)) continue
                    val mod = entry.lastModified()
                    if (mod > newestModified) {
                        newestModified = mod
                        newestFile = entry
                    }
                }
            }

            scan(targetDir, 0)

            val found = newestFile
            if (found == null) {
                pendingDeleteFile = null
                pendingDeleteName = null
                pendingDeleteSize = null
                val catLabel = if (category.equals("any", true)) "file" else category.lowercase(Locale.ROOT)
                val msg = "No recently downloaded $catLabel was found in ${targetDir.name}."
                return JSONObject().apply {
                    put("ok", false)
                    put("found", false)
                    put("accessibilityEnabled", accessibilityOk)
                    put("allFilesEnabled", true)
                    put("missingPermissions", JSONArray().apply { if (!accessibilityOk) put("Accessibility Service") })
                    put("message", msg)
                    put("speak", msg)
                }.toString()
            }

            val canonical = found.canonicalPath
            val sizeBytes = found.length()
            val formattedSize = formatFileSize(sizeBytes)
            pendingDeleteFile = canonical
            pendingDeleteName = found.name
            pendingDeleteSize = formattedSize

            val speakMsg = "I found ${found.name} ($formattedSize). Deleting files requires All Files Storage permission and your verbal confirmation. Say 'Permission granted' to delete it."
            val missingArr = JSONArray().apply { if (!accessibilityOk) put("Accessibility Service") }

            return JSONObject().apply {
                put("ok", true)
                put("found", true)
                put("path", canonical)
                put("fileName", found.name)
                put("size", formattedSize)
                put("sizeBytes", sizeBytes)
                put("category", category)
                put("allFilesEnabled", true)
                put("accessibilityEnabled", accessibilityOk)
                put("missingPermissions", missingArr)
                put("message", speakMsg)
                put("speak", speakMsg)
            }.toString()
        }

        @Volatile
        var lastCapturedPhotoUri: Uri? = null

        @Volatile
        var lastCapturedPhotoLens: String = "rear"

        @Volatile
        private var pendingCaptureLatch: CountDownLatch? = null

        fun beginCaptureWait(): CountDownLatch {
            val latch = CountDownLatch(1)
            pendingCaptureLatch = latch
            return latch
        }

        fun hasPendingCaptureWait(): Boolean = pendingCaptureLatch != null

        fun notifyPhotoCaptured(uri: Uri?, lensLabel: String): Boolean {
            if (uri != null) {
                lastCapturedPhotoUri = uri
            }
            if (lensLabel.isNotBlank()) {
                lastCapturedPhotoLens = lensLabel
            }
            val latch = pendingCaptureLatch
            pendingCaptureLatch = null
            latch?.countDown()
            return latch != null
        }

        fun bringMainActivityToFront(context: Context) {
            try {
                val intent = Intent(context, MainActivity::class.java).apply {
                    addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                            Intent.FLAG_ACTIVITY_SINGLE_TOP
                    )
                }
                context.startActivity(intent)
            } catch (e: Exception) {
                Log.w("SachuBridge", "bringMainActivityToFront failed: ${e.message}")
            }
        }

        data class ContactCandidate(
            val name: String,
            val number: String,
            val formattedNumber: String,
            val score: Int
        )

        fun cleanContactText(raw: String): String {
            return raw
                .replace(Regex("[^\\p{L}\\p{N}\\s]"), " ")
                .replace(Regex("\\s+"), " ")
                .trim()
        }

        fun levenshteinDistance(aRaw: String, bRaw: String): Int {
            val a = aRaw.lowercase(Locale.ROOT)
            val b = bRaw.lowercase(Locale.ROOT)
            if (a == b) return 0
            if (a.isEmpty()) return b.length
            if (b.isEmpty()) return a.length
            val prev = IntArray(b.length + 1) { it }
            val curr = IntArray(b.length + 1)
            for (i in 1..a.length) {
                curr[0] = i
                for (j in 1..b.length) {
                    val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                    curr[j] = minOf(
                        curr[j - 1] + 1,
                        prev[j] + 1,
                        prev[j - 1] + cost
                    )
                }
                System.arraycopy(curr, 0, prev, 0, prev.size)
            }
            return prev[b.length]
        }

        fun formatDisplayPhoneNumber(raw: String): String {
            val trimmed = raw.trim()
            val digits = trimmed.replace(Regex("[^0-9]"), "")
            return when {
                digits.length == 12 && digits.startsWith("91") ->
                    "+91 ${digits.substring(2, 7)} ${digits.substring(7)}"
                digits.length == 10 ->
                    "${digits.substring(0, 5)} ${digits.substring(5)}"
                else -> trimmed
            }
        }

        private fun scoreContactMatch(cleanDisplayName: String, cleanQuery: String): Int {
            if (cleanDisplayName.isEmpty() || cleanQuery.isEmpty()) return 0
            val nameLower = cleanDisplayName.lowercase(Locale.ROOT)
            val queryLower = cleanQuery.lowercase(Locale.ROOT)

            // 1. Exact Match (100 pts)
            if (nameLower == queryLower) return 100

            val words = nameLower.split(Regex("\\s+")).filter { it.isNotEmpty() }

            // 2. Exact Whole-Word Match (85 pts)
            if (words.any { it == queryLower }) return 85

            // 3. Starts-With Match (65 pts) — only if length difference <= 3
            if (nameLower.startsWith(queryLower) && (nameLower.length - queryLower.length) <= 3) {
                return 65
            }

            // 4. Close Phonetic / Spelling Match (50 pts) — Levenshtein distance <= 2 on whole words
            if (queryLower.length >= 3) {
                val wordMatch = words.any { word ->
                    kotlin.math.abs(word.length - queryLower.length) <= 2 &&
                        levenshteinDistance(word, queryLower) <= 2
                }
                if (wordMatch) return 50
                if (queryLower.contains(' ') &&
                    kotlin.math.abs(nameLower.length - queryLower.length) <= 2 &&
                    levenshteinDistance(nameLower, queryLower) <= 2
                ) {
                    return 50
                }
            }

            return 0
        }

        fun resolveContactsRankedStatic(context: Context, queryName: String): List<ContactCandidate> {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
                return emptyList()
            }
            val cleanedQuery = cleanContactText(SachuNotificationListenerService.cleanSenderTitle(queryName))
            if (cleanedQuery.isEmpty()) return emptyList()

            val bestByNormalizedNumber = LinkedHashMap<String, ContactCandidate>()
            try {
                context.contentResolver.query(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    arrayOf(
                        ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                        ContactsContract.CommonDataKinds.Phone.NUMBER
                    ),
                    null,
                    null,
                    "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC"
                )?.use { cursor ->
                    while (cursor.moveToNext()) {
                        val rawName = cursor.getString(0)?.trim().orEmpty()
                        val rawNum = cursor.getString(1)?.trim().orEmpty()
                        if (rawName.isEmpty() || rawNum.isEmpty()) continue
                        val normalizedNum = normalizeSinglePhoneNumber(rawNum) ?: continue
                        val cleanDisplayName = cleanContactText(rawName)
                        val score = scoreContactMatch(cleanDisplayName, cleanedQuery)
                        if (score <= 0) continue
                        val dedupKey = normalizedNum.replace(Regex("[^0-9]"), "").let {
                            if (it.length >= 10) it.takeLast(10) else it
                        }
                        val candidate = ContactCandidate(
                            name = rawName,
                            number = normalizedNum,
                            formattedNumber = formatDisplayPhoneNumber(normalizedNum),
                            score = score
                        )
                        val existing = bestByNormalizedNumber[dedupKey]
                        if (existing == null || candidate.score > existing.score) {
                            bestByNormalizedNumber[dedupKey] = candidate
                        }
                    }
                }
            } catch (e: Exception) {
                Log.e("SachuBridge", "resolveContactsRankedStatic failed: ${e.message}")
            }

            return bestByNormalizedNumber.values
                .sortedWith(compareByDescending<ContactCandidate> { it.score }.thenBy { it.name.lowercase(Locale.ROOT) })
        }

        fun resolveContactNumberStatic(context: Context, nameQuery: String): String? {
            return resolveContactsRankedStatic(context, nameQuery).firstOrNull()?.number
        }

        fun sendSmsFromService(context: Context, target: String, body: String): Pair<Boolean, String> {
            if (!isMasterPowerOn(context)) return false to POWER_OFF_ERROR_MESSAGE
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
                return false to "SEND_SMS permission is required."
            }
            val cleanTarget = target.trim()
            val cleanBody = body.trim()
            if (cleanTarget.isEmpty() || cleanBody.isEmpty()) {
                return false to "Recipient and message text are required for SMS."
            }
            val resolvedNumber = if (cleanTarget.any { it.isDigit() } && !cleanTarget.any { it.isLetter() }) {
                normalizeSinglePhoneNumber(cleanTarget)
            } else {
                resolveContactNumberStatic(context, cleanTarget)
            } ?: return false to "Could not find a phone number for '$cleanTarget'."

            return try {
                val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    context.getSystemService(SmsManager::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    SmsManager.getDefault()
                }
                val parts = smsManager.divideMessage(cleanBody)
                if (parts.size > 1) {
                    smsManager.sendMultipartTextMessage(resolvedNumber, null, parts, null, null)
                } else {
                    smsManager.sendTextMessage(resolvedNumber, null, cleanBody, null, null)
                }
                true to "SMS sent to $cleanTarget ($resolvedNumber)."
            } catch (e: Exception) {
                false to (e.message ?: "Failed to send SMS.")
            }
        }

        fun tryWhatsAppDeepLinkFromService(
            context: Context,
            contactName: String,
            messageText: String
        ): Pair<Boolean, String>? {
            if (!isMasterPowerOn(context)) return false to POWER_OFF_ERROR_MESSAGE
            val cleanName = contactName.trim()
            val cleanMsg = messageText.trim()
            if (cleanName.isEmpty() || cleanMsg.isEmpty()) {
                return false to "Contact name and message text are required for WhatsApp."
            }
            val bridge = activeInstance?.get() ?: return null
            val cleanDigits = bridge.resolveCleanWhatsAppDigits(cleanName) ?: return null
            val targetPkg = bridge.resolveWhatsAppTargetPackage()
            SachuAccessibilityService.armWhatsAppAutoSend(15_000L, cleanMsg, cleanName, targetPkg)
            return try {
                val waUri = Uri.parse("https://wa.me/$cleanDigits?text=${Uri.encode(cleanMsg)}")
                val waIntent = Intent(Intent.ACTION_VIEW, waUri).apply {
                    setPackage(targetPkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(waIntent)
                true to "Sent WhatsApp message to $cleanName."
            } catch (e: Exception) {
                SachuAccessibilityService.clearWhatsAppAutoSend()
                Log.w("SachuWA", "tryWhatsAppDeepLinkFromService failed: ${e.message}")
                null
            }
        }

        fun toggleSettingStatic(context: Context, setting: String, state: String): Pair<Boolean, String> {
            if (!isMasterPowerOn(context)) return false to POWER_OFF_ERROR_MESSAGE
            val key = setting.trim().lowercase(Locale.ROOT)
            val normState = state.trim().lowercase(Locale.ROOT)
            val turnOn = normState in setOf("on", "enable", "enabled", "true", "1", "up", "max", "high")
            val turnOff = normState in setOf("off", "disable", "disabled", "false", "0", "mute", "silent", "low")
            val resolvedBool = when {
                turnOn -> true
                turnOff -> false
                else -> true
            }

            return try {
                when {
                    key.contains("flashlight") || key.contains("torch") -> {
                        val cam = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
                        val camId = cam.cameraIdList.firstOrNull()
                            ?: return false to "No camera flash found on this device."
                        cam.setTorchMode(camId, resolvedBool)
                        true to if (resolvedBool) "Flashlight turned on." else "Flashlight turned off."
                    }
                    key == "wifi" || key == "wi-fi" -> {
                        val action = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            Settings.Panel.ACTION_WIFI
                        } else {
                            Settings.ACTION_WIFI_SETTINGS
                        }
                        context.startActivity(Intent(action).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) })
                        true to "Opened Wi-Fi control panel (${if (resolvedBool) "on" else "off"})."
                    }
                    key == "bluetooth" -> {
                        context.startActivity(
                            Intent(Settings.ACTION_BLUETOOTH_SETTINGS).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                        )
                        true to "Opened Bluetooth settings (${if (resolvedBool) "on" else "off"})."
                    }
                    key == "mobile_data" || key == "data" -> {
                        val action = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            Settings.Panel.ACTION_INTERNET_CONNECTIVITY
                        } else {
                            Settings.ACTION_DATA_ROAMING_SETTINGS
                        }
                        context.startActivity(Intent(action).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) })
                        true to "Opened Mobile Data panel."
                    }
                    key == "airplane" || key == "airplane_mode" -> {
                        context.startActivity(
                            Intent(Settings.ACTION_AIRPLANE_MODE_SETTINGS).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                        )
                        true to "Opened Airplane Mode settings."
                    }
                    key == "hotspot" -> {
                        context.startActivity(
                            Intent(Settings.ACTION_WIRELESS_SETTINGS).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                        )
                        true to "Opened Hotspot & Wireless settings."
                    }
                    key == "location" || key == "gps" -> {
                        context.startActivity(
                            Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                        )
                        true to "Opened Location settings."
                    }
                    key == "dnd" || key == "do_not_disturb" -> {
                        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !nm.isNotificationPolicyAccessGranted) {
                            context.startActivity(
                                Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS).apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                            )
                            return false to "Grant Do Not Disturb access in settings first."
                        }
                        nm.setInterruptionFilter(
                            if (resolvedBool) NotificationManager.INTERRUPTION_FILTER_PRIORITY
                            else NotificationManager.INTERRUPTION_FILTER_ALL
                        )
                        true to if (resolvedBool) "Do Not Disturb enabled." else "Do Not Disturb disabled."
                    }
                    key == "auto_rotate" || key == "rotation" -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.System.canWrite(context)) {
                            return false to "Modify System Settings permission is required for Auto-Rotate."
                        }
                        Settings.System.putInt(
                            context.contentResolver,
                            Settings.System.ACCELEROMETER_ROTATION,
                            if (resolvedBool) 1 else 0
                        )
                        true to if (resolvedBool) "Auto-Rotate enabled." else "Auto-Rotate disabled."
                    }
                    key == "brightness" -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.System.canWrite(context)) {
                            return false to "Modify System Settings permission is required for brightness."
                        }
                        val pct = normState.toIntOrNull()?.coerceIn(0, 100)
                            ?: if (turnOn) 90 else 20
                        val level = (pct * 255) / 100
                        Settings.System.putInt(
                            context.contentResolver,
                            Settings.System.SCREEN_BRIGHTNESS_MODE,
                            Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
                        )
                        Settings.System.putInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, level)
                        true to "Brightness set to $pct%."
                    }
                    key.contains("volume") || key == "mute" -> {
                        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                        val maxVol = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                        val pct = normState.toIntOrNull()?.coerceIn(0, 100)
                            ?: if (turnOff || key == "mute") 0 else 75
                        val target = (pct * maxVol) / 100
                        audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI)
                        true to "Media volume set to $pct%."
                    }
                    else -> {
                        val bridge = activeInstance?.get()
                        if (bridge != null) {
                            val raw = bridge.setSystemSetting(key, normState)
                            val obj = JSONObject(raw)
                            obj.optBoolean("ok", false) to obj.optString("message", "Updated $key.")
                        } else {
                            false to "Unsupported system setting '$setting'."
                        }
                    }
                }
            } catch (e: Exception) {
                false to (e.message ?: "Failed to toggle setting '$setting'.")
            }
        }

        fun setAlarmOrTimerStatic(
            context: Context,
            mode: String,
            secondsFromNow: Int,
            hour: Int,
            minute: Int,
            label: String
        ): Pair<Boolean, String> {
            if (!isMasterPowerOn(context)) return false to POWER_OFF_ERROR_MESSAGE
            val bridge = activeInstance?.get()
            val cleanMode = mode.trim().lowercase(Locale.ROOT).ifBlank {
                if (secondsFromNow > 0) "timer" else "alarm"
            }
            val cleanLabel = label.trim().ifBlank {
                if (cleanMode == "timer" || cleanMode == "countdown") "Sachu Timer" else "Sachu Alarm"
            }
            if (bridge != null) {
                val ok = bridge.setAlarmOrTimer(cleanMode, secondsFromNow, hour, minute, cleanLabel)
                return if (ok) {
                    val desc = if (secondsFromNow > 0 || cleanMode == "timer") {
                        "$cleanLabel set for ${secondsFromNow}s."
                    } else {
                        "$cleanLabel set for %02d:%02d.".format(hour.coerceIn(0, 23), minute.coerceIn(0, 59))
                    }
                    true to desc
                } else {
                    false to bridge.getLastAlarmError().ifBlank { "Unable to set $cleanMode." }
                }
            }

            if (secondsFromNow > 0 || cleanMode == "timer" || cleanMode == "countdown") {
                if (secondsFromNow <= 0) return false to "Timer duration must be greater than zero seconds."
                val (ok, msg) = ReminderReceiver.scheduleCountdownAlarm(
                    context = context,
                    id = "cnt_${System.currentTimeMillis()}",
                    secondsFromNow = secondsFromNow,
                    label = cleanLabel
                )
                return ok to msg
            }

            return try {
                val alarmIntent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                    putExtra(AlarmClock.EXTRA_HOUR, hour.coerceIn(0, 23))
                    putExtra(AlarmClock.EXTRA_MINUTES, minute.coerceIn(0, 59))
                    putExtra(AlarmClock.EXTRA_MESSAGE, cleanLabel)
                    putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(alarmIntent)
                true to "$cleanLabel set for %02d:%02d.".format(hour.coerceIn(0, 23), minute.coerceIn(0, 59))
            } catch (e: Exception) {
                false to (e.message ?: "Failed to set alarm.")
            }
        }
    }

    private val webViewRef: WeakReference<WebView>? = webView?.let { WeakReference(it) }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val prefs by lazy { context.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE) }
    private val fitnessPrefs by lazy {
        context.getSharedPreferences("sachu_fitness_prefs", Context.MODE_PRIVATE)
    }

    @Volatile
    private var tts: TextToSpeech? = null
    @Volatile
    private var isTtsReady = false
    @Volatile
    private var pendingSpeech: String? = null
    @Volatile
    private var pendingSpeechVoiceMode: String = ""
    @Volatile
    private var cachedMaleVoice: Voice? = null
    @Volatile
    private var cachedFemaleVoice: Voice? = null
    @Volatile
    private var currentHonorific: String = "Sir"
    @Volatile
    private var ttsSpeaking = false
    @Volatile
    private var relayAudioPlaying = false
    @Volatile
    private var relayMediaPlayer: MediaPlayer? = null
    @Volatile
    private var privateEarpieceCallMode = false
    @Volatile
    private var privateSpeakerphoneOn = false
    @Volatile
    private var waVoiceSynthesizing = false
    @Volatile
    private var pfdVoice: ParcelFileDescriptor? = null
    @Volatile
    private var currentAudioFile: File? = null
    @Volatile
    private var currentVoiceContact: String = ""
    @Volatile
    private var pendingWaVoiceFile: File? = null
    @Volatile
    private var pendingWaVoiceJid: String? = null
    @Volatile
    private var pendingWaVoiceContact: String = ""
    @Volatile
    private var pendingWaVoiceQueuedText: String? = null
    @Volatile
    private var waVoiceSynthesisToken: Long = 0L
    @Volatile
    private var waVoiceFallbackRunnable: Runnable? = null
    private val pendingSpeechQueue = ArrayDeque<Pair<String, Boolean>>()

    @Volatile
    private var speechRecognizer: SpeechRecognizer? = null
    @Volatile
    private var nativeListeningActive = false
    @Volatile
    private var nativeListeningDeliveredFinal = false
    @Volatile
    private var nativeListeningTriedOnlineFallback = false
    @Volatile
    private var awaitingOrderVoiceConfirmation = false
    @Volatile
    private var orderConfirmRetryCount = 0

    init {
        activeInstance = WeakReference(this)
        currentHonorific = if (isFemaleHonorific()) "Ma'am" else "Sir"
        mainHandler.post {
            initTtsOnce()
        }
    }

    private fun initTtsOnce() {
        if (tts != null) return
        try {
            tts = TextToSpeech(context.applicationContext) { status ->
                onInit(status)
            }
        } catch (e: Exception) {
            Log.e("SachuTTS", "Failed to initialize TextToSpeech: ${e.message}")
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            tts?.apply {
                setAudioAttributes(buildTtsAudioAttributes())
                cacheOfflineEnglishVoices(this)
                if (isTamilTanglishMode(context) || pendingSpeechVoiceMode.equals("rajan", ignoreCase = true)) {
                    applyRajanIndianMaleVoice(this)
                } else {
                    applyHonorificVoiceSettings(this)
                }
                setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {
                        if (utteranceId != UTTERANCE_WA_VOICE_NOTE) {
                            ttsSpeaking = true
                        }
                    }

                    override fun onDone(utteranceId: String?) {
                        if (utteranceId == "sachu_pfd_voice") {
                            val file = currentAudioFile
                            val contact = currentVoiceContact
                            currentAudioFile = null
                            currentVoiceContact = ""
                            val pfdToClose = pfdVoice
                            pfdVoice = null

                            // Wait 700ms so Android flushes final WAV audio frames before closing/sharing.
                            Handler(Looper.getMainLooper()).postDelayed({
                                try { pfdToClose?.close() } catch (_: Exception) {}

                                if (file == null || !file.exists() || file.length() <= 100L) {
                                    speak("Audio file generation failed")
                                    return@postDelayed
                                }

                                try {
                                    val targetPkg = resolveWhatsAppTargetPackage()
                                    val uri = FileProvider.getUriForFile(
                                        context,
                                        "${context.packageName}.fileprovider",
                                        file
                                    )
                                    SachuAccessibilityService.pendingVoiceContact = contact
                                    SachuAccessibilityService.pendingVoiceStage = 1

                                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                        type = "audio/*"
                                        setPackage(targetPkg)
                                        putExtra(Intent.EXTRA_STREAM, uri)
                                        clipData = ClipData.newUri(context.contentResolver, "Sachu Voice", uri)
                                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                                    }
                                    context.startActivity(shareIntent)
                                    SachuAccessibilityService.instance?.scheduleCleanVoiceAutoSend()
                                } catch (e: Exception) {
                                    speak("Audio file generation failed")
                                }
                            }, 700L)
                        } else if (utteranceId == UTTERANCE_WA_VOICE_NOTE) {
                            dispatchPendingWhatsAppVoiceNote()
                        } else {
                            ttsSpeaking = false
                        }
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        if (utteranceId == "sachu_pfd_voice") {
                            try { pfdVoice?.close() } catch (_: Exception) {}
                            pfdVoice = null
                            currentAudioFile = null
                            currentVoiceContact = ""
                            speak("Audio file generation failed")
                        } else if (utteranceId == UTTERANCE_WA_VOICE_NOTE) {
                            handleWhatsAppVoiceNoteError("TTS synthesis failed.")
                        } else {
                            ttsSpeaking = false
                        }
                    }

                    override fun onError(utteranceId: String?, errorCode: Int) {
                        if (utteranceId == "sachu_pfd_voice") {
                            try { pfdVoice?.close() } catch (_: Exception) {}
                            pfdVoice = null
                            currentAudioFile = null
                            currentVoiceContact = ""
                            speak("Audio file generation failed")
                        } else if (utteranceId == UTTERANCE_WA_VOICE_NOTE) {
                            handleWhatsAppVoiceNoteError("TTS synthesis error code=$errorCode")
                        } else {
                            ttsSpeaking = false
                            Log.e("SachuTTS", "TTS playback error code=$errorCode")
                        }
                    }
                })
            }
            isTtsReady = true
            val queuedDirect = pendingSpeech
            val queuedMode = pendingSpeechVoiceMode
            pendingSpeech = null
            pendingSpeechVoiceMode = ""
            if (!queuedDirect.isNullOrBlank() && isMasterPowerOn(context)) {
                val engine = tts
                if (engine != null) {
                    try {
                        if (queuedMode.equals("rajan", ignoreCase = true) || isTamilTanglishMode(context)) {
                            applyRajanIndianMaleVoice(engine)
                        } else {
                            applyHonorificVoiceSettings(engine)
                        }
                        ttsSpeaking = true
                        engine.speak(queuedDirect, TextToSpeech.QUEUE_FLUSH, null, "sachu_${System.currentTimeMillis()}")
                    } catch (e: Exception) {
                        ttsSpeaking = false
                        Log.e("SachuTTS", "Failed to flush pendingSpeech: ${e.message}")
                    }
                }
            }
            val waText = pendingWaVoiceQueuedText
            val waFile = pendingWaVoiceFile
            val waJid = pendingWaVoiceJid.orEmpty()
            val waContact = pendingWaVoiceContact
            if (!waText.isNullOrBlank() && waFile != null) {
                val engine = tts
                if (engine != null) {
                    startVoiceNoteSynthesis(engine, waText, waFile, waJid, waContact)
                    return
                }
            }
            drainPendingSpeechQueue()
        } else {
            isTtsReady = false
            Log.e("SachuTTS", "TextToSpeech init failed with status=$status")
        }
    }

    // --- 0. Unified ElevenLabs Voice Sync & Native Android TextToSpeech Fallback ---

    private fun cacheOfflineEnglishVoices(engine: TextToSpeech) {
        try {
            val maleIds = listOf(
                "en-in-x-end",
                "en-in-x-ene",
                "en-gb-x-gbb",
                "en-gb-x-gbd",
                "en-us-x-iom",
                "en-us-x-iol",
                "male",
                "man"
            )
            val femaleIds = listOf(
                "en-in-x-ena",
                "en-in-x-enc",
                "en-gb-x-gba",
                "en-gb-x-gbc",
                "en-us-x-iog",
                "en-us-x-sfg",
                "female",
                "woman"
            )
            val offlineEnglish = engine.voices.orEmpty().filter { v ->
                v.locale?.language.equals("en", ignoreCase = true) && !v.isNetworkConnectionRequired
            }

            fun pickBest(ids: List<String>, exclude: List<String>): Voice? {
                for (token in ids) {
                    val match = offlineEnglish.firstOrNull { v ->
                        val lower = v.name.lowercase(Locale.ROOT)
                        lower.contains(token) && exclude.none { lower.contains(it) }
                    }
                    if (match != null) return match
                }
                return null
            }

            cachedMaleVoice = pickBest(maleIds, exclude = listOf("female", "woman"))
            cachedFemaleVoice = pickBest(femaleIds, exclude = listOf("male"))
                ?: offlineEnglish.firstOrNull { v ->
                    v.name != cachedMaleVoice?.name && !v.name.lowercase(Locale.ROOT).contains("male")
                }

            Log.i(
                "SachuTTS",
                "Cached offline voices -> male=${cachedMaleVoice?.name}, female=${cachedFemaleVoice?.name}"
            )
        } catch (e: Exception) {
            Log.w("SachuTTS", "Failed to cache offline TTS voices: ${e.message}")
        }
    }

    private fun applyRajanIndianMaleVoice(engine: TextToSpeech) {
        try {
            engine.language = Locale("en", "IN")
            val voices = engine.voices.orEmpty()
            val indianVoices = voices.filter { v ->
                v.locale?.country.equals("IN", ignoreCase = true)
            }
            val preferredMale = indianVoices.firstOrNull { v ->
                val lower = v.name.lowercase(Locale.ROOT)
                !lower.contains("female") && !lower.contains("woman") &&
                    (lower.contains("end") || lower.contains("ene") || lower.contains("male"))
            } ?: indianVoices.firstOrNull { v ->
                val lower = v.name.lowercase(Locale.ROOT)
                !lower.contains("female") && !lower.contains("woman")
            } ?: indianVoices.firstOrNull()
            if (preferredMale != null) {
                engine.voice = preferredMale
            }
        } catch (e: Exception) {
            Log.w("SachuTTS", "Failed to apply Rajan en-IN male voice: ${e.message}")
        }
        engine.setPitch(0.85f)
        engine.setSpeechRate(0.96f)
    }

    private fun applyHonorificVoiceSettings(engine: TextToSpeech) {
        if (isTamilTanglishMode(context)) {
            applyRajanIndianMaleVoice(engine)
            return
        }
        val isFemale = currentHonorific == "Ma'am" || isFemaleHonorific()
        if (isFemale) {
            cachedFemaleVoice?.let { engine.voice = it }
            engine.setPitch(1.08f)
            engine.setSpeechRate(1.00f)
        } else {
            cachedMaleVoice?.let { engine.voice = it }
            engine.setPitch(0.72f)
            engine.setSpeechRate(0.92f)
        }
    }

    @JavascriptInterface
    fun setHonorific(honorific: String) {
        val normalizedHonorific = honorific.trim().lowercase(Locale.ROOT)
        val isFemale = normalizedHonorific == "ma'am" ||
            normalizedHonorific == "maam" ||
            normalizedHonorific == "madam"
        val canonicalHonorific = if (isFemale) "Ma'am" else "Sir"
        currentHonorific = canonicalHonorific
        prefs.edit()
            .putString(CallRejectActionReceiver.KEY_HONORIFIC, canonicalHonorific)
            .putString(KEY_USER_HONORIFIC, canonicalHonorific)
            .apply()
        val resolvedVoiceId = resolveVoiceIdForSpeech(context, isCallRejection = false)
        prefs.edit()
            .putString(KEY_ELEVENLABS_VOICE_ID, resolvedVoiceId)
            .apply()
        mainHandler.post {
            tts?.let { engine ->
                if (isTtsReady) {
                    applyHonorificVoiceSettings(engine)
                }
            }
        }
    }

    @JavascriptInterface
    fun setVoiceLanguage(lang: String) {
        val normalized = lang.trim().lowercase(Locale.ROOT)
        val canonicalLang = if (normalized == "ta" || normalized == "tamil" || normalized == "tanglish") {
            "ta"
        } else {
            "en"
        }
        prefs.edit()
            .putString(KEY_VOICE_LANGUAGE, canonicalLang)
            .apply()
        val resolvedVoiceId = resolveVoiceIdForSpeech(context, isCallRejection = false)
        prefs.edit()
            .putString(KEY_ELEVENLABS_VOICE_ID, resolvedVoiceId)
            .apply()
        mainHandler.post {
            tts?.let { engine ->
                if (isTtsReady) {
                    applyHonorificVoiceSettings(engine)
                }
            }
        }
    }

    @JavascriptInterface
    fun syncElevenLabsApiKey(apiKey: String) {
        prefs.edit()
            .putString(KEY_ELEVENLABS_API_KEY, apiKey.trim())
            .apply()
    }

    @JavascriptInterface
    fun syncVoiceConfig(apiKey: String, voiceId: String, honorific: String) {
        val cleanKey = apiKey.trim()
        val normalizedHonorific = honorific.trim().lowercase(Locale.ROOT)
        val isFemale = normalizedHonorific == "ma'am" ||
            normalizedHonorific == "maam" ||
            normalizedHonorific == "madam"
        val canonicalHonorific = if (isFemale) "Ma'am" else "Sir"
        currentHonorific = canonicalHonorific
        val resolvedVoiceId = voiceId.trim().ifEmpty {
            resolveVoiceIdForSpeech(context, isCallRejection = false)
        }
        prefs.edit()
            .putString(KEY_ELEVENLABS_API_KEY, cleanKey)
            .putString(KEY_ELEVENLABS_VOICE_ID, resolvedVoiceId)
            .putString(CallRejectActionReceiver.KEY_HONORIFIC, canonicalHonorific)
            .putString(KEY_USER_HONORIFIC, canonicalHonorific)
            .apply()
        mainHandler.post {
            tts?.let { engine ->
                if (isTtsReady) {
                    applyHonorificVoiceSettings(engine)
                }
            }
        }
    }

    @JavascriptInterface
    fun syncGeminiApiKey(apiKey: String) {
        prefs.edit()
            .putString(SachuNotificationListenerService.KEY_GEMINI_API_KEY, apiKey.trim())
            .apply()
    }

    @JavascriptInterface
    fun syncOpenRouterApiKey(apiKey: String) {
        prefs.edit()
            .putString(KEY_OPENROUTER_API_KEY, apiKey.trim())
            .apply()
    }

    @JavascriptInterface
    fun syncApiKeys(openRouterKey: String, geminiKey: String) {
        prefs.edit()
            .putString(KEY_OPENROUTER_API_KEY, openRouterKey.trim())
            .putString(SachuNotificationListenerService.KEY_GEMINI_API_KEY, geminiKey.trim())
            .commit()
    }

    @JavascriptInterface
    fun syncMemoryVault(memoriesJson: String) {
        val cleanJson = memoriesJson.trim().ifEmpty { "[]" }
        prefs.edit()
            .putString(KEY_MEMORY_VAULT_JSON, cleanJson)
            .commit()
    }

    @JavascriptInterface
    fun consumeLatestUrgentAlert(): String {
        val raw = prefs.getString(KEY_LATEST_URGENT_ALERT_JSON, "").orEmpty().trim()
        if (raw.isNotEmpty()) {
            prefs.edit().remove(KEY_LATEST_URGENT_ALERT_JSON).commit()
        }
        return raw
    }

    @JavascriptInterface
    fun setWhatsAppAutoReplyConfig(enabled: Boolean, numbersJson: String) {
        val cleanJson = numbersJson.trim().ifEmpty { "[]" }
        prefs.edit()
            .putBoolean(KEY_WHATSAPP_AUTO_REPLY_ENABLED, enabled)
            .putString(KEY_WHATSAPP_AUTO_REPLY_WHITELIST_JSON, cleanJson)
            .apply()
    }

    @JavascriptInterface
    fun getWhatsAppAutoReplyConfigJson(): String {
        val enabled = prefs.getBoolean(KEY_WHATSAPP_AUTO_REPLY_ENABLED, false)
        val numbersJson = prefs.getString(KEY_WHATSAPP_AUTO_REPLY_WHITELIST_JSON, "[]") ?: "[]"
        return JSONObject().apply {
            put("enabled", enabled)
            put("numbersJson", numbersJson)
        }.toString()
    }

    @JavascriptInterface
    fun openExternalUrl(url: String) {
        val cleanUrl = url.trim()
        if (cleanUrl.isEmpty()) return
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(cleanUrl)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w("SachuBridge", "openExternalUrl failed for $cleanUrl: ${e.message}")
        }
    }

    @JavascriptInterface
    @SuppressLint("MissingPermission")
    fun getLiveLocationJson(): String {
        return try {
            val hasFine = hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)
            val hasCoarse = hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (!hasFine && !hasCoarse) {
                return JSONObject().apply {
                    put("lat", 0.0)
                    put("lng", 0.0)
                    put("area", "")
                    put("locality", "")
                    put("error", "Location permission not granted")
                }.toString()
            }

            val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
                ?: return JSONObject().apply {
                    put("lat", 0.0)
                    put("lng", 0.0)
                    put("area", "")
                    put("locality", "")
                    put("error", "LocationManager unavailable")
                }.toString()

            val maxStaleMs = 120_000L
            fun isFresh(loc: Location?): Boolean {
                if (loc == null) return false
                val age = System.currentTimeMillis() - loc.time
                return age in -60_000L until maxStaleMs
            }

            val fusedLocRef = AtomicReference<Location?>(null)
            val gpsLocRef = AtomicReference<Location?>(null)
            val netLocRef = AtomicReference<Location?>(null)
            val anyLatch = CountDownLatch(1)

            val isMainThread = Looper.myLooper() == Looper.getMainLooper()
            if (!isMainThread) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val mainExec = ContextCompat.getMainExecutor(context)
                    val cancellations = mutableListOf<CancellationSignal>()
                    val activeProviders = AtomicInteger(0)

                    fun requestModernProvider(provider: String, targetRef: AtomicReference<Location?>) {
                        val enabled = try {
                            if (provider == LocationManager.GPS_PROVIDER && !hasFine) false
                            else lm.isProviderEnabled(provider)
                        } catch (_: Exception) {
                            false
                        }
                        if (!enabled) return
                        activeProviders.incrementAndGet()
                        val signal = CancellationSignal()
                        cancellations.add(signal)
                        try {
                            lm.getCurrentLocation(
                                provider,
                                signal,
                                mainExec,
                                Consumer { loc ->
                                    if (isFresh(loc)) {
                                        targetRef.set(loc)
                                        anyLatch.countDown()
                                    } else if (activeProviders.decrementAndGet() <= 0) {
                                        anyLatch.countDown()
                                    }
                                }
                            )
                        } catch (_: Exception) {
                            if (activeProviders.decrementAndGet() <= 0) {
                                anyLatch.countDown()
                            }
                        }
                    }

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        requestModernProvider(LocationManager.FUSED_PROVIDER, fusedLocRef)
                    }
                    requestModernProvider(LocationManager.NETWORK_PROVIDER, netLocRef)
                    requestModernProvider(LocationManager.GPS_PROVIDER, gpsLocRef)

                    if (activeProviders.get() > 0) {
                        anyLatch.await(2500L, TimeUnit.MILLISECONDS)
                    }
                    cancellations.forEach { sig ->
                        try { sig.cancel() } catch (_: Exception) {}
                    }
                } else {
                    @Suppress("DEPRECATION")
                    val gpsListener = object : LocationListener {
                        override fun onLocationChanged(location: Location) {
                            if (isFresh(location)) {
                                gpsLocRef.set(location)
                                anyLatch.countDown()
                            }
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                        override fun onProviderEnabled(provider: String) {}
                        override fun onProviderDisabled(provider: String) {}
                    }
                    @Suppress("DEPRECATION")
                    val netListener = object : LocationListener {
                        override fun onLocationChanged(location: Location) {
                            if (isFresh(location)) {
                                netLocRef.set(location)
                                anyLatch.countDown()
                            }
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                        override fun onProviderEnabled(provider: String) {}
                        override fun onProviderDisabled(provider: String) {}
                    }

                    val gpsEnabled = try {
                        hasFine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                    } catch (_: Exception) {
                        false
                    }
                    val netEnabled = try {
                        lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
                    } catch (_: Exception) {
                        false
                    }

                    if (gpsEnabled) {
                        try {
                            @Suppress("DEPRECATION")
                            lm.requestSingleUpdate(LocationManager.GPS_PROVIDER, gpsListener, Looper.getMainLooper())
                        } catch (_: Exception) {}
                    }
                    if (netEnabled) {
                        try {
                            @Suppress("DEPRECATION")
                            lm.requestSingleUpdate(LocationManager.NETWORK_PROVIDER, netListener, Looper.getMainLooper())
                        } catch (_: Exception) {}
                    }

                    if (gpsEnabled || netEnabled) {
                        anyLatch.await(2500L, TimeUnit.MILLISECONDS)
                    }
                    try { lm.removeUpdates(gpsListener) } catch (_: Exception) {}
                    try { lm.removeUpdates(netListener) } catch (_: Exception) {}
                }
            }

            var bestLoc = listOfNotNull(fusedLocRef.get(), gpsLocRef.get(), netLocRef.get())
                .filter { isFresh(it) }
                .maxByOrNull { it.time }

            if (bestLoc == null) {
                val fusedLast = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try { lm.getLastKnownLocation(LocationManager.FUSED_PROVIDER) } catch (_: Exception) { null }
                } else null
                val gpsLast = try { lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) } catch (_: Exception) { null }
                val netLast = try { lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { null }
                bestLoc = listOfNotNull(fusedLast, gpsLast, netLast)
                    .filter { isFresh(it) }
                    .maxByOrNull { it.time }
            }

            if (bestLoc == null) {
                return JSONObject().apply {
                    put("lat", 0.0)
                    put("lng", 0.0)
                    put("area", "")
                    put("locality", "")
                    put("error", "Live GPS fix unavailable. Please turn on Location/GPS and try again.")
                }.toString()
            }

            val lat = bestLoc.latitude
            val lng = bestLoc.longitude
            val fullLocalityString = try {
                val gcd = Geocoder(context, Locale.getDefault())
                @Suppress("DEPRECATION")
                val adds = gcd.getFromLocation(lat, lng, 1)
                if (!adds.isNullOrEmpty()) {
                    val add = adds[0]
                    val parts = listOfNotNull(
                        add.subLocality?.takeIf { it.isNotBlank() },
                        add.locality?.takeIf { it.isNotBlank() },
                        add.subAdminArea?.takeIf { it.isNotBlank() },
                        add.adminArea?.takeIf { it.isNotBlank() },
                        add.postalCode?.takeIf { it.isNotBlank() }
                    ).distinct()
                    if (parts.isNotEmpty()) {
                        parts.joinToString(", ")
                    } else {
                        add.getAddressLine(0)?.takeIf { it.isNotBlank() }
                            ?: String.format(Locale.US, "%.5f, %.5f", lat, lng)
                    }
                } else {
                    String.format(Locale.US, "%.5f, %.5f", lat, lng)
                }
            } catch (_: Exception) {
                String.format(Locale.US, "%.5f, %.5f", lat, lng)
            }

            JSONObject().apply {
                put("lat", lat)
                put("lng", lng)
                put("area", fullLocalityString)
                put("locality", fullLocalityString)
                put("accuracy", bestLoc.accuracy)
                put("time", bestLoc.time)
                put("provider", bestLoc.provider ?: "")
            }.toString()
        } catch (e: Exception) {
            JSONObject().apply {
                put("lat", 0.0)
                put("lng", 0.0)
                put("area", "")
                put("locality", "")
                put("error", "GPS error: ${e.message ?: "unknown"}")
            }.toString()
        }
    }

    @JavascriptInterface
    fun getCurrentLocation(): String = getLiveLocationJson()

    @JavascriptInterface
    fun saveAndSharePdf(fileName: String, base64Data: String): String {
        val raw = base64Data.trim()
        if (raw.isEmpty()) {
            return statusJson(false, "PDF data is empty.")
        }
        val cleanBase64 = if (raw.contains(",")) raw.substringAfter(",") else raw
        val pdfBytes = try {
            Base64.decode(cleanBase64, Base64.DEFAULT)
        } catch (e: Exception) {
            Log.e("SachuPDF", "Failed to decode PDF Base64: ${e.message}")
            return statusJson(false, "Could not decode generated PDF.")
        }
        if (pdfBytes.isEmpty()) {
            return statusJson(false, "Decoded PDF is empty.")
        }

        val sanitizedBase = fileName
            .replace(Regex("[^a-zA-Z0-9._-]"), "_")
            .trim('_')
            .removeSuffix(".pdf")
            .take(48)
        val safeName = if (sanitizedBase.isNotEmpty()) {
            "${sanitizedBase}_${System.currentTimeMillis()}.pdf"
        } else {
            "SachuAI_${System.currentTimeMillis()}.pdf"
        }

        return try {
            var shareUri: Uri? = null

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                    put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    resolver.openOutputStream(uri)?.use { out ->
                        out.write(pdfBytes)
                        out.flush()
                    }
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                    shareUri = uri
                }
            } else {
                @Suppress("DEPRECATION")
                val downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                downloadsDir.mkdirs()
                val downloadFile = File(downloadsDir, safeName)
                downloadFile.writeBytes(pdfBytes)

                val cacheDir = File(context.cacheDir, "sachu_pdfs").apply { mkdirs() }
                val cacheFile = File(cacheDir, safeName)
                cacheFile.writeBytes(pdfBytes)
                shareUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    cacheFile
                )
            }

            if (shareUri == null) {
                val cacheDir = File(context.cacheDir, "sachu_pdfs").apply { mkdirs() }
                val fallbackFile = File(cacheDir, safeName)
                fallbackFile.writeBytes(pdfBytes)
                shareUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    fallbackFile
                )
            }

            val finalShareUri = shareUri
            mainHandler.post {
                Toast.makeText(context, "Saved PDF to Downloads", Toast.LENGTH_SHORT).show()
                try {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "application/pdf"
                        putExtra(Intent.EXTRA_STREAM, finalShareUri)
                        putExtra(Intent.EXTRA_TITLE, safeName)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    val chooser = Intent.createChooser(shareIntent, "Share PDF").apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(chooser)
                } catch (e: Exception) {
                    Log.w("SachuPDF", "Failed to open PDF share sheet: ${e.message}")
                }
            }

            JSONObject().apply {
                put("ok", true)
                put("fileName", safeName)
                put("message", "Saved PDF to Downloads")
            }.toString()
        } catch (e: Exception) {
            Log.e("SachuPDF", "saveAndSharePdf failed: ${e.message}")
            statusJson(false, e.message ?: "Failed to save PDF.")
        }
    }

    private fun isFemaleHonorific(): Boolean {
        return CallRejectActionReceiver.getSavedHonorific(context) == "Ma'am"
    }

    private fun getFallbackTtsPitch(): Float {
        return if (currentHonorific == "Ma'am" || isFemaleHonorific()) 1.08f else 0.72f
    }

    private fun getActiveVoiceId(): String {
        return resolveVoiceIdForSpeech(context, isCallRejection = false)
    }

    private fun maxMusicVolume() {
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val maxMusic = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            am.setStreamVolume(AudioManager.STREAM_MUSIC, maxMusic, 0)
        } catch (e: Exception) {
            Log.w("SachuTTS", "Unable to maximize STREAM_MUSIC volume: ${e.message}")
        }
    }

    @JavascriptInterface
    fun speak(text: String) {
        speakTextInternal(text, maxVolume = false)
    }

    @JavascriptInterface
    fun speakNativeTts(text: String, voiceMode: String) {
        if (!isMasterPowerOn(context)) return
        val cleanText = text
            .replace(Regex("<SACHU_ANIMATION\\b[^>]*>[\\s\\S]*?</SACHU_ANIMATION>", RegexOption.IGNORE_CASE), " ")
            .replace(Regex("```[\\s\\S]*?```"), " ")
            .replace(Regex("[*_`#>~\\[\\]|]"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
        if (cleanText.isEmpty()) return
        val mode = voiceMode.trim().lowercase(Locale.ROOT)
        mainHandler.post {
            if (!isMasterPowerOn(context)) return@post
            if (!isTtsReady || tts == null || waVoiceSynthesizing) {
                pendingSpeech = cleanText
                pendingSpeechVoiceMode = mode
                if (!isTtsReady || tts == null) {
                    initTtsOnce()
                }
                return@post
            }
            try {
                val engine = tts ?: return@post
                if (mode == "rajan" || isTamilTanglishMode(context)) {
                    applyRajanIndianMaleVoice(engine)
                } else {
                    applyHonorificVoiceSettings(engine)
                }
                ttsSpeaking = true
                engine.speak(cleanText, TextToSpeech.QUEUE_FLUSH, null, "sachu_${System.currentTimeMillis()}")
            } catch (e: Exception) {
                ttsSpeaking = false
                Log.e("SachuTTS", "speakNativeTts error: ${e.message}")
            }
        }
    }

    @JavascriptInterface
    fun stopNativeTts() {
        pendingSpeech = null
        pendingSpeechVoiceMode = ""
        stopSpeaking()
    }

    @JavascriptInterface
    fun speakText(text: String) {
        speakTextInternal(text, maxVolume = false)
    }

    private fun speakTextInternal(text: String, maxVolume: Boolean) {
        if (!isMasterPowerOn(context)) return
        val cleaned = text.replace(Regex("[*_`#>\\[\\]]"), "").trim()
        if (cleaned.isEmpty()) return
        mainHandler.post {
            if (maxVolume) {
                maxMusicVolume()
            }
            if (!isTtsReady || tts == null || waVoiceSynthesizing) {
                synchronized(pendingSpeechQueue) {
                    if (pendingSpeechQueue.size >= 8) {
                        pendingSpeechQueue.removeFirst()
                    }
                    pendingSpeechQueue.addLast(cleaned to maxVolume)
                }
                if (!isTtsReady || tts == null) {
                    initTtsOnce()
                }
                return@post
            }
            speakInternal(cleaned, queueMode = TextToSpeech.QUEUE_FLUSH, maxVolume = maxVolume)
        }
    }

    private fun drainPendingSpeechQueue() {
        val queued = mutableListOf<Pair<String, Boolean>>()
        synchronized(pendingSpeechQueue) {
            while (pendingSpeechQueue.isNotEmpty()) {
                queued.add(pendingSpeechQueue.removeFirst())
            }
        }
        for ((msg, maxVol) in queued) {
            if (maxVol) {
                maxMusicVolume()
            }
            speakInternal(msg, queueMode = TextToSpeech.QUEUE_ADD, maxVolume = maxVol)
        }
    }

    private fun startVoiceNoteSynthesis(
        engine: TextToSpeech,
        spokenMessage: String,
        outputFile: File,
        jid: String,
        contactName: String
    ) {
        try {
            if (cachedMaleVoice == null && cachedFemaleVoice == null) {
                cacheOfflineEnglishVoices(engine)
            }
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            engine.setAudioAttributes(attrs)
            engine.stop()
            ttsSpeaking = false

            // Always assign voice FIRST, then pitch & speechRate (setting voice resets pitch on Android)
            applyHonorificVoiceSettings(engine)

            waVoiceFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
            val token = ++waVoiceSynthesisToken

            pendingWaVoiceFile = outputFile
            pendingWaVoiceJid = jid
            pendingWaVoiceContact = contactName
            pendingWaVoiceQueuedText = null
            waVoiceSynthesizing = true

            val params = Bundle().apply {
                putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, UTTERANCE_WA_VOICE_NOTE)
            }
            val result = engine.synthesizeToFile(spokenMessage, params, outputFile, UTTERANCE_WA_VOICE_NOTE)
            if (result == TextToSpeech.ERROR) {
                handleWhatsAppVoiceNoteError("TextToSpeech.synthesizeToFile returned ERROR.")
                return
            }

            // 3-second fallback check in case UtteranceProgressListener doesn't fire on custom OEM TTS engines
            val fallbackRunnable = Runnable {
                if (!waVoiceSynthesizing || waVoiceSynthesisToken != token) return@Runnable
                if (outputFile.exists() && outputFile.length() > 100L) {
                    Log.w("SachuTTS", "TTS onDone did not fire within 3s; dispatching WAV via fallback (${outputFile.length()} bytes).")
                    dispatchPendingWhatsAppVoiceNote()
                } else {
                    mainHandler.postDelayed({
                        if (!waVoiceSynthesizing || waVoiceSynthesisToken != token) return@postDelayed
                        if (outputFile.exists() && outputFile.length() > 100L) {
                            Log.w("SachuTTS", "TTS WAV ready after extended 5s fallback (${outputFile.length()} bytes).")
                            dispatchPendingWhatsAppVoiceNote()
                        } else {
                            handleWhatsAppVoiceNoteError("TTS voice synthesis timed out without generating audio data.")
                        }
                    }, 2000L)
                }
            }
            waVoiceFallbackRunnable = fallbackRunnable
            mainHandler.postDelayed(fallbackRunnable, 3000L)
        } catch (e: Exception) {
            handleWhatsAppVoiceNoteError("Voice note synthesis exception: ${e.message}")
        }
    }

    private fun handleWhatsAppVoiceNoteError(reason: String) {
        Log.e("SachuTTS", reason)
        waVoiceFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        waVoiceFallbackRunnable = null
        waVoiceSynthesizing = false
        pendingWaVoiceFile = null
        pendingWaVoiceJid = null
        pendingWaVoiceContact = ""
        pendingWaVoiceQueuedText = null
        SachuAccessibilityService.clearVoiceNoteAutoSend()
        mainHandler.post {
            drainPendingSpeechQueue()
        }
    }

    private fun dispatchPendingWhatsAppVoiceNote() {
        mainHandler.post {
            if (!waVoiceSynthesizing && pendingWaVoiceFile == null) {
                return@post
            }
            waVoiceFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
            waVoiceFallbackRunnable = null

            val file = pendingWaVoiceFile
            val jid = pendingWaVoiceJid.orEmpty()
            val contact = pendingWaVoiceContact
            waVoiceSynthesizing = false
            pendingWaVoiceFile = null
            pendingWaVoiceJid = null
            pendingWaVoiceContact = ""
            pendingWaVoiceQueuedText = null

            if (file == null || !file.exists() || file.length() <= 100L) {
                Log.e("SachuTTS", "Synthesized voice note file missing or empty.")
                SachuAccessibilityService.clearVoiceNoteAutoSend()
                drainPendingSpeechQueue()
                return@post
            }

            try {
                val targetPkg = resolveWhatsAppTargetPackage()
                val audioUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    file
                )
                try {
                    context.grantUriPermission(targetPkg, audioUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } catch (_: Exception) {
                    // FLAG_GRANT_READ_URI_PERMISSION on shareIntent still covers FileProvider
                }

                SachuAccessibilityService.armVoiceNoteAutoSend(contact, 30_000L)

                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "audio/wav"
                    setPackage(targetPkg)
                    putExtra(Intent.EXTRA_STREAM, audioUri)
                    clipData = ClipData.newRawUri("voice_note", audioUri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(shareIntent)
            } catch (e: Exception) {
                SachuAccessibilityService.clearVoiceNoteAutoSend()
                Log.e("SachuTTS", "Failed to dispatch WhatsApp voice note: ${e.message}")
            } finally {
                drainPendingSpeechQueue()
            }
        }
    }

    @JavascriptInterface
    fun sendWhatsAppVoiceNote(contactName: String, spokenMessage: String): String {
        if (!isMasterPowerOn(context)) {
            return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return statusJson(false, LOCKED_ERROR_MESSAGE)
        }
        val cleanName = SachuNotificationListenerService.cleanSenderTitle(contactName)
        val cleanMsg = spokenMessage.replace(Regex("[*_`#>\\[\\]]"), "").trim()
        if (cleanName.isEmpty() || cleanMsg.isEmpty()) {
            return statusJson(false, "Contact name and message are required for a WhatsApp voice note.")
        }

        mainHandler.post {
            val engine = tts
            if (!isTtsReady || engine == null) {
                initTtsOnce()
                speak("Audio file generation failed")
            } else {
                try {
                    val dir = File(context.cacheDir, "sachu_audio").apply { mkdirs() }
                    val audioFile = File(dir, "sachu_voice_${System.currentTimeMillis()}.wav").apply {
                        if (!exists()) createNewFile()
                    }
                    currentAudioFile = audioFile
                    currentVoiceContact = cleanName

                    val pfd = ParcelFileDescriptor.open(audioFile, ParcelFileDescriptor.MODE_READ_WRITE)
                    pfdVoice = pfd

                    CallRejectActionReceiver.applySachuVoiceProfile(context, engine)
                    val paddedMsg = cleanMsg + CallRejectActionReceiver.TRAILING_SILENCE_PADDING
                    val result = engine.synthesizeToFile(paddedMsg, Bundle(), pfd, "sachu_pfd_voice")
                    if (result == TextToSpeech.ERROR) {
                        try { pfd.close() } catch (_: Exception) {}
                        pfdVoice = null
                        currentAudioFile = null
                        currentVoiceContact = ""
                        speak("Audio file generation failed")
                    }
                } catch (e: Exception) {
                    speak("Audio file generation failed")
                }
            }
        }

        return statusJson(true, "Synthesizing voice message for $cleanName.")
    }

    @JavascriptInterface
    fun sendWhatsAppDirect(contactName: String, messageText: String): String {
        if (!isMasterPowerOn(context)) {
            return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return statusJson(false, LOCKED_ERROR_MESSAGE)
        }
        val (ok, detail) = sendWhatsAppDirectInternal(contactName, messageText)
        return statusJson(ok, detail)
    }

    private fun resolveWhatsAppTargetPackage(): String {
        return when {
            context.packageManager.getLaunchIntentForPackage("com.whatsapp") != null -> "com.whatsapp"
            context.packageManager.getLaunchIntentForPackage("com.whatsapp.w4b") != null -> "com.whatsapp.w4b"
            else -> "com.whatsapp"
        }
    }

    private fun resolveCleanWhatsAppDigits(contactName: String): String? {
        val cleanName = contactName.trim()
        if (cleanName.isEmpty()) return null
        val isNumericInput = cleanName.any { it.isDigit() } && !cleanName.any { it.isLetter() }
        val resolvedNumber = if (isNumericInput) {
            normalizeSinglePhoneNumber(cleanName)
        } else if (hasPermission(Manifest.permission.READ_CONTACTS)) {
            resolveContactNumber(cleanName)
        } else {
            null
        } ?: return null

        val rawDigits = resolvedNumber?.replace(Regex("[^0-9]"), "").orEmpty()
        val cleanDigits = when {
            rawDigits.length == 10 -> "91$rawDigits"
            rawDigits.length == 11 && rawDigits.startsWith("0") -> "91${rawDigits.drop(1)}"
            else -> rawDigits
        }
        return if (cleanDigits.length in 10..15) cleanDigits else null
    }

    private fun sendWhatsAppDirectInternal(contactName: String, messageText: String): Pair<Boolean, String> {
        val cleanName = contactName.trim()
        val cleanMsg = messageText.trim()
        if (cleanName.isEmpty() || cleanMsg.isEmpty()) {
            return false to "Contact name and message text are required for WhatsApp."
        }

        // Tier 1 (Fast Direct Path): Resolve phone number in ContactsContract and open pre-filled WhatsApp chat
        val cleanDigits = resolveCleanWhatsAppDigits(cleanName)
        val targetPkg = resolveWhatsAppTargetPackage()
        if (cleanDigits != null) {
            SachuAccessibilityService.armWhatsAppAutoSend(15_000L, cleanMsg, cleanName, targetPkg)
            try {
                val waUri = Uri.parse(
                    "https://wa.me/$cleanDigits?text=${Uri.encode(cleanMsg)}"
                )
                val waIntent = Intent(Intent.ACTION_VIEW, waUri).apply {
                    setPackage(targetPkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(waIntent)
                return true to "Opening WhatsApp chat for $cleanName and sending your message."
            } catch (e: Exception) {
                SachuAccessibilityService.clearWhatsAppAutoSend()
                Log.w("SachuWA", "Tier-1 WhatsApp deep link failed for $cleanName: ${e.message}")
            }
        }

        // Tier 2 (Accessibility UI Fallback Path): Launch WhatsApp -> Search -> open top chat -> type -> click Send
        SachuAccessibilityService.pendingAutoSendText = cleanMsg
        SachuAccessibilityService.pendingAutoSendPackage = targetPkg
        val a11y = SachuAccessibilityService.instance
        if (a11y != null) {
            return a11y.executeWhatsAppUiChainAsync(cleanName, cleanMsg)
        }

        // Secondary backup if Accessibility is disabled: try cached notification RemoteInput
        val listener = SachuNotificationListenerService.instance
        if (listener != null) {
            val res = listener.replyToUniversalNotification(cleanName, cleanMsg)
            if (res.ok) {
                SachuAccessibilityService.clearWhatsAppAutoSend()
                return true to res.detail
            }
        }

        val launchIntent = context.packageManager.getLaunchIntentForPackage(targetPkg)
        if (launchIntent != null) {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(launchIntent)
            return false to "Opened WhatsApp for $cleanName, but Enable Accessibility Service to tap Search and Send automatically."
        }

        return false to "Could not find a saved WhatsApp number for $cleanName, and Accessibility Service is not active to search inside WhatsApp."
    }

    @JavascriptInterface
    fun sendWhatsAppText(contactName: String, message: String): String {
        if (!isMasterPowerOn(context)) {
            return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return statusJson(false, LOCKED_ERROR_MESSAGE)
        }
        val (ok, detail) = sendWhatsAppTextInternal(contactName, message)
        return statusJson(ok, detail)
    }

    private fun sendWhatsAppTextInternal(
        contactName: String,
        message: String,
        skipRemoteInputFallback: Boolean = false
    ): Pair<Boolean, String> {
        val cleanName = SachuNotificationListenerService.cleanSenderTitle(contactName)
        val cleanMsg = message.trim()
        if (cleanMsg.isEmpty()) {
            return false to "Reply message cannot be empty."
        }

        val targetPkg = resolveWhatsAppTargetPackage()
        val cleanDigits = resolveCleanWhatsAppDigits(cleanName)
        if (cleanDigits != null) {
            SachuAccessibilityService.armWhatsAppAutoSend(15_000L, cleanMsg, cleanName, targetPkg)
            try {
                val waUri = Uri.parse(
                    "https://wa.me/$cleanDigits?text=${Uri.encode(cleanMsg)}"
                )
                val waIntent = Intent(Intent.ACTION_VIEW, waUri).apply {
                    setPackage(targetPkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(waIntent)
                return true to "Launched WhatsApp for $cleanName and queued auto-send."
            } catch (e: Exception) {
                SachuAccessibilityService.clearWhatsAppAutoSend()
                Log.w("SachuWA", "sendWhatsAppText deep link failed for $cleanName: ${e.message}")
            }
        }

        // Secondary backup: check notification listener if contact wasn't found in Contacts (unless already tried in Step A)
        if (!skipRemoteInputFallback) {
            val listener = SachuNotificationListenerService.instance
            if (listener != null) {
                val res = listener.replyToUniversalNotification(cleanName.ifEmpty { null }, cleanMsg)
                if (res.ok) {
                    return true to res.detail
                }
            }
        }

        // Final backup: launch WhatsApp directly via getLaunchIntentForPackage and let SachuAccessibilityService Search -> open chat -> type -> Send
        if (cleanName.isNotEmpty()) {
            SachuAccessibilityService.pendingAutoSendText = cleanMsg
            SachuAccessibilityService.pendingAutoSendPackage = targetPkg
            val a11y = SachuAccessibilityService.instance
            if (a11y != null) {
                return a11y.executeWhatsAppUiChainAsync(cleanName, cleanMsg)
            }
            val launchIntent = context.packageManager.getLaunchIntentForPackage(targetPkg)
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(launchIntent)
                return false to "Opened WhatsApp for $cleanName, but Enable Accessibility Service to automatically search and tap Send."
            }
        }

        return if (cleanName.isEmpty()) {
            false to "No contact name or incoming notification was available to reply to."
        } else {
            false to "Could not find a saved WhatsApp number or active Accessibility Service to reply to $cleanName."
        }
    }

    private fun speakInternal(
        cleaned: String,
        queueMode: Int = TextToSpeech.QUEUE_FLUSH,
        maxVolume: Boolean = false
    ) {
        val engine = tts ?: return
        try {
            if (queueMode == TextToSpeech.QUEUE_FLUSH) {
                engine.stop()
            }
            if (maxVolume && !privateEarpieceCallMode) {
                maxMusicVolume()
            }
            engine.setAudioAttributes(buildTtsAudioAttributes())

            if (cachedMaleVoice == null && cachedFemaleVoice == null) {
                cacheOfflineEnglishVoices(engine)
            }

            val isTamil = isTamilTanglishMode(context) || Regex("[\\u0B80-\\u0BFF]").containsMatchIn(cleaned)
            val isFemale = currentHonorific == "Ma'am" || isFemaleHonorific()
            if (isTamil) {
                applyOfflineTamilMaleVoice(engine)
            } else {
                // Assign voice FIRST, then pitch & speechRate (setting voice resets pitch on Android)
                if (isFemale) {
                    cachedFemaleVoice?.let { engine.voice = it }
                    engine.setPitch(1.08f)
                    engine.setSpeechRate(1.00f)
                } else {
                    cachedMaleVoice?.let { engine.voice = it }
                    engine.setPitch(0.72f)
                    engine.setSpeechRate(0.92f)
                }
            }

            ttsSpeaking = true
            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
            }
            engine.speak(cleaned, queueMode, params, "sachu_utterance")
        } catch (e: Exception) {
            ttsSpeaking = false
            Log.e("SachuTTS", "speak() failed: ${e.message}")
        }
    }

    private fun fetchElevenLabsAudioBytes(text: String, apiKey: String, voiceId: String): ByteArray? {
        return fetchElevenLabsAudioBytesStatic(text, apiKey, voiceId)
    }

    private fun boostSpeakerphoneVolume() {
        try {
            enableSpeakerphoneOnAudioManager(context)
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (am != null) {
                val maxVoice = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
                am.setStreamVolume(AudioManager.STREAM_VOICE_CALL, maxVoice, 0)
            }
        } catch (e: Exception) {
            Log.w("SachuTTS", "Unable to boost call relay volume: ${e.message}")
        }
    }

    private fun releaseRelayMediaPlayer() {
        relayAudioPlaying = false
        val player = relayMediaPlayer
        relayMediaPlayer = null
        if (player != null) {
            try {
                player.setOnCompletionListener(null)
                player.setOnErrorListener(null)
                if (player.isPlaying) {
                    player.stop()
                }
            } catch (_: Exception) {
                // ignore stop race
            }
            try {
                player.release()
            } catch (_: Exception) {
                // ignore release race
            }
        }
    }

    private fun fallbackRelayToNativeTts(cleaned: String) {
        mainHandler.post {
            boostSpeakerphoneVolume()
            if (isTtsReady && tts != null) {
                speakInternal(cleaned, queueMode = TextToSpeech.QUEUE_FLUSH, maxVolume = true)
            } else {
                synchronized(pendingSpeechQueue) {
                    if (pendingSpeechQueue.size >= 8) {
                        pendingSpeechQueue.removeFirst()
                    }
                    pendingSpeechQueue.addLast(cleaned to true)
                }
                initTtsOnce()
            }
        }
    }

    private fun speakAtMaxVolumeInternal(text: String) {
        val cleaned = text.replace(Regex("[*_`#>\\[\\]]"), "").trim()
        if (cleaned.isEmpty()) return

        val apiKey = prefs.getString(KEY_ELEVENLABS_API_KEY, "").orEmpty().trim()
        val voiceId = getActiveVoiceId()

        if (apiKey.isEmpty() || !checkNetworkAvailable(context)) {
            fallbackRelayToNativeTts(cleaned)
            return
        }

        Thread {
            val audioBytes = fetchElevenLabsAudioBytes(cleaned, apiKey, voiceId)
            if (audioBytes == null || audioBytes.isEmpty() || !isMasterPowerOn(context)) {
                if (isMasterPowerOn(context)) {
                    fallbackRelayToNativeTts(cleaned)
                }
                return@Thread
            }

            val cacheFile = try {
                File(context.cacheDir, "sachu_relay.mp3").also { file ->
                    FileOutputStream(file).use { it.write(audioBytes) }
                }
            } catch (e: Exception) {
                Log.w("SachuTTS", "Failed to write relay MP3: ${e.message}")
                fallbackRelayToNativeTts(cleaned)
                return@Thread
            }

            mainHandler.post {
                if (!isMasterPowerOn(context)) {
                    cacheFile.delete()
                    return@post
                }
                if (!privateEarpieceCallMode) {
                    boostSpeakerphoneVolume()
                }
                releaseRelayMediaPlayer()
                try {
                    val attrs = buildTtsAudioAttributes()
                    val player = MediaPlayer().apply {
                        setAudioAttributes(attrs)
                        setDataSource(cacheFile.absolutePath)
                        setVolume(1.0f, 1.0f)
                        setOnCompletionListener {
                            releaseRelayMediaPlayer()
                            cacheFile.delete()
                        }
                        setOnErrorListener { _, _, _ ->
                            releaseRelayMediaPlayer()
                            cacheFile.delete()
                            fallbackRelayToNativeTts(cleaned)
                            true
                        }
                        prepare()
                        start()
                    }
                    relayMediaPlayer = player
                    relayAudioPlaying = true
                } catch (e: Exception) {
                    Log.w("SachuTTS", "ElevenLabs MediaPlayer relay failed: ${e.message}")
                    releaseRelayMediaPlayer()
                    cacheFile.delete()
                    fallbackRelayToNativeTts(cleaned)
                }
            }
        }.start()
    }

    @JavascriptInterface
    fun stopSpeaking() {
        synchronized(pendingSpeechQueue) {
            pendingSpeechQueue.clear()
        }
        waVoiceFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        waVoiceFallbackRunnable = null
        waVoiceSynthesizing = false
        pendingWaVoiceFile = null
        pendingWaVoiceJid = null
        pendingWaVoiceContact = ""
        pendingWaVoiceQueuedText = null
        ttsSpeaking = false
        mainHandler.post {
            releaseRelayMediaPlayer()
            try {
                tts?.stop()
            } catch (_: Exception) {
                // Ignore stop race
            }
        }
    }

    @JavascriptInterface
    fun isSpeaking(): Boolean {
        return relayAudioPlaying || ttsSpeaking || (try { tts?.isSpeaking == true } catch (_: Exception) { false })
    }

    // --- 0a. Secret "77777" Private Earpiece Voice-Call Audio Routing ---

    private fun buildTtsAudioAttributes(): AudioAttributes {
        return AudioAttributes.Builder()
            .setUsage(
                if (privateEarpieceCallMode) {
                    AudioAttributes.USAGE_VOICE_COMMUNICATION
                } else {
                    AudioAttributes.USAGE_MEDIA
                }
            )
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
    }

    private fun applyCommunicationRoute(audioManager: AudioManager, speakerOn: Boolean) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val devices = audioManager.availableCommunicationDevices
                val target: AudioDeviceInfo? = if (speakerOn) {
                    devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                } else {
                    devices.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
                    } ?: devices.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
                    } ?: devices.firstOrNull {
                        it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                    }
                }
                if (target != null) {
                    audioManager.setCommunicationDevice(target)
                }
            }
            @Suppress("DEPRECATION")
            audioManager.isSpeakerphoneOn = speakerOn
        } catch (e: Exception) {
            Log.w("SachuAudio", "Failed to apply communication route (speakerOn=$speakerOn): ${e.message}")
        }
    }

    private fun emitEarpieceCallEndedToWeb() {
        mainHandler.post {
            try {
                webViewRef?.get()?.evaluateJavascript(
                    "window.onEarpieceCallEnded && window.onEarpieceCallEnded();",
                    null
                )
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    @JavascriptInterface
    fun isNativeEarpieceCallActive(): Boolean {
        return FloatingHologramService.isEarpieceCallActive
    }

    @JavascriptInterface
    fun setPrivateEarpieceCallMode(enabled: Boolean) {
        privateEarpieceCallMode = enabled
        privateSpeakerphoneOn = false
        if (enabled) {
            FloatingHologramService.startEarpieceCall(context)
        } else {
            FloatingHologramService.stopEarpieceCall(context, playTone = false)
        }
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        mainHandler.post {
            try {
                if (enabled) {
                    audioManager?.mode = AudioManager.MODE_IN_COMMUNICATION
                    if (audioManager != null) {
                        applyCommunicationRoute(audioManager, false)
                    }
                } else {
                    if (audioManager != null) {
                        @Suppress("DEPRECATION")
                        audioManager.isSpeakerphoneOn = false
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            try {
                                audioManager.clearCommunicationDevice()
                            } catch (_: Exception) {
                                // Ignore clearCommunicationDevice errors
                            }
                        }
                        audioManager.mode = AudioManager.MODE_NORMAL
                    }
                }
                tts?.setAudioAttributes(buildTtsAudioAttributes())
                Log.i("SachuAudio", "Private earpiece call mode set to $enabled")
            } catch (e: Exception) {
                Log.e("SachuAudio", "setPrivateEarpieceCallMode($enabled) failed: ${e.message}")
            }
        }
    }

    @JavascriptInterface
    fun setPrivateCallSpeakerphone(enabled: Boolean) {
        privateSpeakerphoneOn = enabled
        FloatingHologramService.setEarpieceSpeakerphone(context, enabled)
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        mainHandler.post {
            try {
                if (audioManager != null) {
                    if (privateEarpieceCallMode) {
                        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
                    }
                    applyCommunicationRoute(audioManager, enabled)
                }
                Log.i("SachuAudio", "Private call speakerphone set to $enabled")
            } catch (e: Exception) {
                Log.e("SachuAudio", "setPrivateCallSpeakerphone($enabled) failed: ${e.message}")
            }
        }
    }

    @JavascriptInterface
    fun isPrivateCallSpeakerphoneOn(): Boolean {
        return privateSpeakerphoneOn
    }

    @JavascriptInterface
    fun playCallEndTone() {
        Thread {
            var toneGen: ToneGenerator? = null
            try {
                val streamType = if (privateEarpieceCallMode) {
                    AudioManager.STREAM_VOICE_CALL
                } else {
                    AudioManager.STREAM_MUSIC
                }
                toneGen = ToneGenerator(streamType, 75)
                toneGen.startTone(ToneGenerator.TONE_PROP_BEEP2, 180)
                Thread.sleep(220L)
            } catch (e: Exception) {
                Log.w("SachuAudio", "playCallEndTone failed: ${e.message}")
            } finally {
                try {
                    toneGen?.release()
                } catch (_: Exception) {
                    // Ignore release error
                }
            }
        }.start()
    }

    @JavascriptInterface
    fun getSecretDialCode(): String {
        return SecretDialerReceiver.getSecretDialCode(context)
    }

    @JavascriptInterface
    fun setSecretDialCode(code: String): String {
        return SecretDialerReceiver.setSecretDialCode(context, code)
    }

    @JavascriptInterface
    fun requestCallRedirectionRole() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val roleManager = context.getSystemService(RoleManager::class.java)
                ?: (context.getSystemService(Context.ROLE_SERVICE) as? RoleManager)
            if (roleManager != null && roleManager.isRoleAvailable(RoleManager.ROLE_CALL_REDIRECTION)) {
                if (roleManager.isRoleHeld(RoleManager.ROLE_CALL_REDIRECTION)) {
                    mainHandler.post {
                        Toast.makeText(
                            context.applicationContext,
                            "Sachu AI is already set as your Call Redirecting App.",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                    return
                }
                mainHandler.post {
                    try {
                        val roleIntent = roleManager.createRequestRoleIntent(RoleManager.ROLE_CALL_REDIRECTION)
                        val activity = context as? Activity
                        if (activity != null) {
                            activity.startActivityForResult(
                                roleIntent,
                                MainActivity.REQ_CALL_REDIRECTION_ROLE
                            )
                        } else {
                            roleIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            context.startActivity(roleIntent)
                        }
                    } catch (e: Exception) {
                        Log.e("SachuBridge", "requestCallRedirectionRole failed: ${e.message}")
                        launchSettingsIntent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
                    }
                }
                return
            }
        }
        launchSettingsIntent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
    }

    fun release() {
        if (privateEarpieceCallMode && !FloatingHologramService.isEarpieceCallActive) {
            setPrivateEarpieceCallMode(false)
        }
        stopNativeListening()
        awaitingOrderVoiceConfirmation = false
        if (!FloatingHologramService.isEarpieceCallActive) {
            FloatingHologramService.hide(context)
        }
        synchronized(pendingSpeechQueue) {
            pendingSpeechQueue.clear()
        }
        waVoiceFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        waVoiceFallbackRunnable = null
        waVoiceSynthesizing = false
        pendingWaVoiceFile = null
        pendingWaVoiceJid = null
        pendingWaVoiceContact = ""
        pendingWaVoiceQueuedText = null
        ttsSpeaking = false
        mainHandler.post {
            releaseRelayMediaPlayer()
            try {
                tts?.stop()
                tts?.shutdown()
            } catch (_: Exception) {
                // Ignore shutdown errors
            }
            tts = null
            isTtsReady = false
        }
    }

    // --- 0b. Native Offline-Capable Android SpeechRecognizer ---

    private fun pauseWakeWordForActiveMic() {
        WakeWordService.isPausedForActiveMic = true
        if (WakeWordService.isRunning) {
            try {
                context.startService(
                    Intent(context, WakeWordService::class.java).apply {
                        action = WakeWordService.ACTION_PAUSE
                    }
                )
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    private fun resumeWakeWordAfterActiveMic() {
        WakeWordService.isPausedForActiveMic = false
        if (isMasterPowerOn(context) &&
            prefs.getBoolean("wake_word_enabled", false) &&
            hasPermission(Manifest.permission.RECORD_AUDIO)
        ) {
            if (WakeWordService.isRunning) {
                try {
                    context.startService(
                        Intent(context, WakeWordService::class.java).apply {
                            action = WakeWordService.ACTION_RESUME
                        }
                    )
                } catch (_: Exception) {
                    WakeWordService.startService(context)
                }
            } else {
                WakeWordService.startService(context)
            }
        }
    }

    @JavascriptInterface
    fun startNativeListening(): Boolean {
        if (!isMasterPowerOn(context)) {
            emitSpeechCallback("onNativeSpeechEnd", null)
            return false
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            emitSpeechCallback("onNativeSpeechEnd", null)
            return false
        }
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            emitSpeechCallback("onNativeSpeechError", "Microphone permission denied. Grant RECORD_AUDIO permission to use voice.")
            emitSpeechCallback("onNativeSpeechEnd", null)
            return false
        }
        mainHandler.post {
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                emitSpeechCallback("onNativeSpeechError", "Speech recognition is not available on this device.")
                emitSpeechCallback("onNativeSpeechEnd", null)
                return@post
            }
            pauseWakeWordForActiveMic()
            stopNativeListeningInternal(resumeWakeWord = false)
            nativeListeningDeliveredFinal = false
            nativeListeningTriedOnlineFallback = false
            launchNativeRecognizer(preferOffline = true)
        }
        return true
    }

    @JavascriptInterface
    fun stopNativeListening() {
        mainHandler.post {
            stopNativeListeningInternal(resumeWakeWord = true)
        }
    }

    private fun stopNativeListeningInternal(resumeWakeWord: Boolean = true) {
        nativeListeningActive = false
        try {
            speechRecognizer?.stopListening()
            speechRecognizer?.cancel()
            speechRecognizer?.destroy()
        } catch (_: Exception) {
            // Ignore cleanup race
        }
        speechRecognizer = null
        if (resumeWakeWord) {
            resumeWakeWordAfterActiveMic()
        }
    }

    private fun startOrderConfirmationListeningInternal() {
        if (!isMasterPowerOn(context) || isDeviceLocked(context)) return
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            Log.w("SachuSpeech", "RECORD_AUDIO missing for order voice confirmation.")
            return
        }
        mainHandler.post {
            if (!SpeechRecognizer.isRecognitionAvailable(context)) return@post
            pauseWakeWordForActiveMic()
            stopNativeListeningInternal(resumeWakeWord = false)
            awaitingOrderVoiceConfirmation = true
            orderConfirmRetryCount = 0
            nativeListeningDeliveredFinal = false
            nativeListeningTriedOnlineFallback = false
            launchNativeRecognizer(preferOffline = true)
        }
    }

    private fun stopOrderConfirmationListeningInternal() {
        awaitingOrderVoiceConfirmation = false
        orderConfirmRetryCount = 0
        mainHandler.post {
            stopNativeListeningInternal(resumeWakeWord = true)
        }
    }

    private fun handleOrderConfirmationUtterance(candidates: List<String>) {
        val combined = candidates.joinToString(" ").lowercase(Locale.ROOT).replace(Regex("[.,!?]"), " ").trim()
        val service = SachuAccessibilityService.instance

        when {
            Regex("\\b(stop viewing|hide hologram|close overlay|dismiss overlay|stop scanning)\\b")
                .containsMatchIn(combined) -> {
                awaitingOrderVoiceConfirmation = false
                orderConfirmRetryCount = 0
                service?.stopViewingAndCancel() ?: FloatingHologramService.hide(context)
                stopNativeListeningInternal(resumeWakeWord = true)
            }
            Regex("\\b(yes|yeah|yep|confirm|confirmed|place order|proceed|go ahead|ok|okay|add it)\\b")
                .containsMatchIn(combined) -> {
                awaitingOrderVoiceConfirmation = false
                orderConfirmRetryCount = 0
                stopNativeListeningInternal(resumeWakeWord = true)
                service?.confirmPendingOrder()
            }
            Regex("\\b(cancel|no|nope|stop|abort|don't|do not|never mind|nevermind)\\b")
                .containsMatchIn(combined) -> {
                awaitingOrderVoiceConfirmation = false
                orderConfirmRetryCount = 0
                stopNativeListeningInternal(resumeWakeWord = true)
                service?.cancelPendingOrder()
            }
            orderConfirmRetryCount < 3 && service?.isAwaitingOrderConfirmation() == true -> {
                orderConfirmRetryCount += 1
                stopNativeListeningInternal(resumeWakeWord = false)
                mainHandler.postDelayed({
                    if (awaitingOrderVoiceConfirmation && service.isAwaitingOrderConfirmation()) {
                        nativeListeningTriedOnlineFallback = false
                        launchNativeRecognizer(preferOffline = true)
                    }
                }, 250L)
            }
            else -> {
                awaitingOrderVoiceConfirmation = false
                orderConfirmRetryCount = 0
                stopNativeListeningInternal(resumeWakeWord = true)
                service?.cancelPendingOrder()
            }
        }
    }

    private fun launchNativeRecognizer(preferOffline: Boolean) {
        try {
            val recognizer = SpeechRecognizer.createSpeechRecognizer(context)
            speechRecognizer = recognizer
            nativeListeningActive = true

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onPartialResults(partialResults: Bundle?) {
                    val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val text = matches?.firstOrNull()?.trim().orEmpty()
                    if (text.isNotEmpty()) {
                        emitSpeechCallback("onNativeSpeechInterim", text)
                    }
                }

                override fun onResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    val text = matches.firstOrNull()?.trim().orEmpty()
                    nativeListeningActive = false
                    if (awaitingOrderVoiceConfirmation) {
                        handleOrderConfirmationUtterance(matches)
                        return
                    }
                    // Route headphone "reply yourself" / AWAITING_VOICE_GRANT ("granted" / "cancel")
                    // directly through the native Kotlin pipeline when active.
                    if (matches.isNotEmpty() &&
                        SachuNotificationListenerService.instance?.handleExternalVoiceCommand(matches) == true
                    ) {
                        nativeListeningDeliveredFinal = true
                        stopNativeListeningInternal(resumeWakeWord = false)
                        return
                    }
                    if (text.isNotEmpty()) {
                        nativeListeningDeliveredFinal = true
                        emitSpeechCallback("onNativeSpeechFinal", text)
                    } else if (!nativeListeningDeliveredFinal) {
                        emitSpeechCallback("onNativeSpeechEnd", null)
                    }
                    stopNativeListeningInternal()
                }

                override fun onError(error: Int) {
                    val canFallbackOnline = preferOffline &&
                        !nativeListeningTriedOnlineFallback &&
                        checkNetworkAvailable(context) &&
                        (error == SpeechRecognizer.ERROR_NETWORK ||
                            error == SpeechRecognizer.ERROR_SERVER ||
                            error == SpeechRecognizer.ERROR_CLIENT ||
                            error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ||
                            error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ||
                            error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED)

                    if (canFallbackOnline) {
                        nativeListeningTriedOnlineFallback = true
                        stopNativeListeningInternal(resumeWakeWord = false)
                        launchNativeRecognizer(preferOffline = false)
                        return
                    }

                    nativeListeningActive = false

                    if (awaitingOrderVoiceConfirmation) {
                        val stillWaiting = SachuAccessibilityService.instance?.isAwaitingOrderConfirmation() == true
                        if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) &&
                            orderConfirmRetryCount < 3 &&
                            stillWaiting
                        ) {
                            orderConfirmRetryCount += 1
                            stopNativeListeningInternal(resumeWakeWord = false)
                            mainHandler.postDelayed({
                                if (awaitingOrderVoiceConfirmation &&
                                    SachuAccessibilityService.instance?.isAwaitingOrderConfirmation() == true
                                ) {
                                    nativeListeningTriedOnlineFallback = false
                                    launchNativeRecognizer(preferOffline = true)
                                }
                            }, 250L)
                            return
                        }
                        awaitingOrderVoiceConfirmation = false
                        orderConfirmRetryCount = 0
                        stopNativeListeningInternal(resumeWakeWord = true)
                        return
                    }

                    stopNativeListeningInternal(resumeWakeWord = true)

                    if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        if (!nativeListeningDeliveredFinal) {
                            emitSpeechCallback("onNativeSpeechEnd", null)
                        }
                        return
                    }

                    val msg = when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                            "Microphone permission denied."
                        SpeechRecognizer.ERROR_AUDIO ->
                            "Audio recording error."
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                            "Offline voice model is unavailable. Download an offline English speech pack in Android Settings."
                        else -> "Voice input error (code $error)."
                    }
                    emitSpeechCallback("onNativeSpeechError", msg)
                    emitSpeechCallback("onNativeSpeechEnd", null)
                }
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE,
                    if (isTamilTanglishMode(context)) "ta-IN" else "en-IN"
                )
                if (preferOffline) {
                    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                }
            }
            recognizer.startListening(intent)
        } catch (e: Exception) {
            nativeListeningActive = false
            stopNativeListeningInternal(resumeWakeWord = false)
            Log.e("SachuSpeech", "startListening failed: ${e.message}")
            if (preferOffline && !nativeListeningTriedOnlineFallback && checkNetworkAvailable(context)) {
                nativeListeningTriedOnlineFallback = true
                launchNativeRecognizer(preferOffline = false)
            } else {
                resumeWakeWordAfterActiveMic()
                emitSpeechCallback("onNativeSpeechError", "Unable to start offline speech recognizer.")
                emitSpeechCallback("onNativeSpeechEnd", null)
            }
        }
    }

    private fun emitSpeechCallback(handlerName: String, text: String?) {
        val wv = webViewRef?.get() ?: return
        val arg = if (text != null) JSONObject.quote(text) else ""
        mainHandler.post {
            try {
                wv.evaluateJavascript("window.$handlerName && window.$handlerName($arg);", null)
            } catch (e: Exception) {
                Log.w("SachuSpeech", "evaluateJavascript $handlerName failed: ${e.message}")
            }
        }
    }

    // --- 0c. Offline Connectivity, Storage & Latest Messages Telemetry ---

    @JavascriptInterface
    fun isNetworkAvailable(): Boolean {
        return checkNetworkAvailable(context)
    }

    @JavascriptInterface
    fun getDeviceStorage(): String {
        return try {
            val stat = StatFs(Environment.getDataDirectory().path)
            val totalBytes = stat.totalBytes.coerceAtLeast(1L)
            val freeBytes = stat.availableBytes.coerceAtLeast(0L)
            val usedBytes = (totalBytes - freeBytes).coerceAtLeast(0L)
            val gbDiv = 1024.0 * 1024.0 * 1024.0
            val freeGb = Math.round((freeBytes / gbDiv) * 10.0) / 10.0
            val usedGb = Math.round((usedBytes / gbDiv) * 10.0) / 10.0
            val totalGb = Math.round((totalBytes / gbDiv) * 10.0) / 10.0
            val pctFree = Math.round((freeBytes.toDouble() / totalBytes.toDouble()) * 100.0).toInt()
            JSONObject().apply {
                put("ok", true)
                put("freeGb", freeGb)
                put("usedGb", usedGb)
                put("totalGb", totalGb)
                put("percentFree", pctFree)
                put("message", "You have $freeGb GB free out of $totalGb GB total storage ($usedGb GB used).")
            }.toString()
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Unable to read device storage.")
        }
    }

    @JavascriptInterface
    fun readLatestMessages(): String {
        val items = mutableListOf<JSONObject>()
        val seen = mutableSetOf<String>()

        // 1. Unread notifications captured by SachuNotificationListenerService (WhatsApp, Telegram, Gmail, SMS)
        try {
            val notifRaw = SachuNotificationListenerService.instance?.getLatestMessagesJson(6)
            if (!notifRaw.isNullOrBlank()) {
                val arr = JSONArray(notifRaw)
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val sender = obj.optString("sender").trim()
                    val text = obj.optString("text").trim()
                    val sig = "${sender.lowercase(Locale.ROOT)}:${text.take(40).lowercase(Locale.ROOT)}"
                    if (seen.add(sig) && (sender.isNotEmpty() || text.isNotEmpty())) {
                        items.add(obj)
                    }
                }
            }
        } catch (e: Exception) {
            Log.w("SachuBridge", "readLatestMessages notif read failed: ${e.message}")
        }

        // 2. Recent SMS inbox via Telephony.Sms.CONTENT_URI (if READ_SMS granted)
        if (hasPermission(Manifest.permission.READ_SMS)) {
            try {
                val cursor = context.contentResolver.query(
                    Telephony.Sms.CONTENT_URI,
                    arrayOf(
                        Telephony.Sms._ID,
                        Telephony.Sms.ADDRESS,
                        Telephony.Sms.BODY,
                        Telephony.Sms.DATE,
                        Telephony.Sms.TYPE
                    ),
                    "${Telephony.Sms.TYPE} = ?",
                    arrayOf(Telephony.Sms.MESSAGE_TYPE_INBOX.toString()),
                    "${Telephony.Sms.DATE} DESC"
                )
                cursor?.use {
                    var count = 0
                    while (it.moveToNext() && count < 5) {
                        val sender = it.getString(1)?.trim().orEmpty().ifEmpty { "Unknown" }
                        val body = it.getString(2)?.trim().orEmpty()
                        val ts = it.getLong(3)
                        val sig = "${sender.lowercase(Locale.ROOT)}:${body.take(40).lowercase(Locale.ROOT)}"
                        if (body.isNotEmpty() && seen.add(sig)) {
                            items.add(
                                JSONObject().apply {
                                    put("source", "sms")
                                    put("app", "SMS")
                                    put("sender", sender)
                                    put("text", body)
                                    put("timestamp", ts)
                                }
                            )
                        }
                        count++
                    }
                }
            } catch (e: Exception) {
                Log.w("SachuBridge", "readLatestMessages SMS read failed: ${e.message}")
            }
        }

        items.sortByDescending { it.optLong("timestamp", 0L) }
        val topItems = items.take(5)
        val outArr = JSONArray().apply { topItems.forEach { put(it) } }

        val summary = if (topItems.isEmpty()) {
            val missing = mutableListOf<String>()
            val enabledListeners = Settings.Secure.getString(
                context.contentResolver,
                "enabled_notification_listeners"
            ).orEmpty()
            if (!enabledListeners.contains(context.packageName)) missing.add("Notification Access")
            if (!hasPermission(Manifest.permission.READ_SMS)) missing.add("READ_SMS")
            if (missing.isNotEmpty()) {
                "No recent messages found. Grant ${missing.joinToString(" and ")} permission so I can read WhatsApp, Telegram, Gmail, and SMS."
            } else {
                "You have no new unread messages."
            }
        } else {
            val spoken = topItems.take(3).joinToString(". ") { obj ->
                val app = obj.optString("app", "Message")
                val sender = obj.optString("sender", "Someone")
                val text = obj.optString("text", "").take(110)
                "$app from $sender says $text"
            }
            "You have ${topItems.size} recent message${if (topItems.size == 1) "" else "s"}. $spoken."
        }

        return JSONObject().apply {
            put("ok", true)
            put("count", topItems.size)
            put("messages", outArr)
            put("summary", summary)
        }.toString()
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

        val writeSettingsGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.System.canWrite(context)
        val batteryExempt = Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
            (powerManager?.isIgnoringBatteryOptimizations(context.packageName) == true)
        val dndAccess = Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
            (notificationManager?.isNotificationPolicyAccessGranted == true)
        val runtimeGranted = (context as? MainActivity)?.hasAllCoreRuntimePermissions() ?: false
        val overlayGranted = FloatingHologramService.canDrawOverlays(context)
        val fineLocGranted = hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)
        val coarseLocGranted = hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
        val backgroundLocGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            hasPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        val postNotifsGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            hasPermission(Manifest.permission.POST_NOTIFICATIONS)
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        val exactAlarmGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            (alarmManager?.canScheduleExactAlarms() == true)

        return JSONObject().apply {
            put("accessibility", isAccessibilityServiceEnabled())
            put("notifications", enabledListeners.contains(context.packageName))
            put("allFiles", allFilesGranted)
            put("writeSettings", writeSettingsGranted)
            put("batteryOptimization", batteryExempt)
            put("dndPolicy", dndAccess)
            put("runtime", runtimeGranted)
            put("callPhone", hasPermission(Manifest.permission.CALL_PHONE))
            put("readContacts", hasPermission(Manifest.permission.READ_CONTACTS))
            put("camera", hasPermission(Manifest.permission.CAMERA))
            put("modifyAudioSettings", hasPermission(Manifest.permission.MODIFY_AUDIO_SETTINGS))
            put("readPhoneState", hasPermission(Manifest.permission.READ_PHONE_STATE))
            put("overlay", overlayGranted)
            put("fineLocation", fineLocGranted)
            put("coarseLocation", coarseLocGranted)
            put("backgroundLocation", backgroundLocGranted)
            put("exactAlarm", exactAlarmGranted)
            put("postNotifications", postNotifsGranted)
        }.toString()
    }

    private fun isAccessibilityServiceEnabled(): Boolean = isAccessibilityServiceEnabled(context)

    @JavascriptInterface
    fun setDefaultAssistant() {
        launchSettingsIntent(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)
    }

    @JavascriptInterface
    fun isMasterPowerOn(): Boolean {
        return isMasterPowerOn(context)
    }

    @JavascriptInterface
    fun setMasterPowerState(isOn: Boolean) {
        setMasterPower(isOn)
    }

    @JavascriptInterface
    fun setMasterPower(enabled: Boolean): Boolean {
        prefs.edit().putBoolean(KEY_MASTER_POWER_ON, enabled).commit()
        if (!enabled) {
            // Total 100% hard kill-switch: halt Accessibility plans, mic, TTS, wake-word service, and alarms
            try {
                SachuAccessibilityService.instance?.cancelActivePlan()
            } catch (_: Exception) {
                // ignore
            }
            mainHandler.post {
                stopNativeListeningInternal(resumeWakeWord = false)
            }
            awaitingOrderVoiceConfirmation = false
            FloatingHologramService.hide(context)
            stopNativeTts()
            WakeWordService.hardShutdown(context)
            return false
        }

        // Power restored — resume background services only if user previously opted in
        if (prefs.getBoolean("wake_word_enabled", false) && hasPermission(Manifest.permission.RECORD_AUDIO)) {
            WakeWordService.isPausedForActiveMic = false
            WakeWordService.startService(context)
        }
        return true
    }

    @JavascriptInterface
    fun isDeviceLocked(): Boolean {
        return isDeviceLocked(context)
    }

    @JavascriptInterface
    fun setWakeWordEnabled(enable: Boolean) {
        prefs.edit().putBoolean("wake_word_enabled", enable).apply()
        if (enable) {
            if (!isMasterPowerOn(context)) return
            WakeWordService.isPausedForActiveMic = false
            WakeWordService.startService(context)
        } else {
            WakeWordService.stopService(context)
        }
    }

    @JavascriptInterface
    fun setWhisperNotificationsEnabled(enable: Boolean) {
        prefs.edit().putBoolean(SachuNotificationListenerService.KEY_WHISPER_NOTIFICATIONS, enable).apply()
    }

    @JavascriptInterface
    fun getWhisperNotificationsEnabled(): Boolean {
        return prefs.getBoolean(SachuNotificationListenerService.KEY_WHISPER_NOTIFICATIONS, false)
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
    fun openManageAllFilesSettings() {
        openAllFilesAccessSettings()
    }

    @JavascriptInterface
    fun openWriteSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            openPackageSettings(Settings.ACTION_MANAGE_WRITE_SETTINGS)
        }
    }

    @JavascriptInterface
    fun openOverlaySettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            openPackageSettings(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
        }
    }

    @JavascriptInterface
    fun startAutonomousOrder(platform: String, query: String): String {
        if (!isMasterPowerOn(context)) {
            return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return statusJson(false, LOCKED_ERROR_MESSAGE)
        }
        val cleanQuery = query.trim()
        if (cleanQuery.isEmpty()) {
            return statusJson(false, "Please specify an item or dish to search for.")
        }
        val service = SachuAccessibilityService.instance
            ?: return statusJson(false, "Enable Sachu AI in Accessibility settings to scan shopping apps.")

        val normalizedPlatform = platform.trim().lowercase(Locale.ROOT).ifEmpty { "swiggy" }
        if (FloatingHologramService.canDrawOverlays(context)) {
            FloatingHologramService.show(context, FloatingHologramService.CAPTION_SCANNING)
        }
        val (ok, msg) = service.startAutonomousOrderAsync(normalizedPlatform, cleanQuery)
        return statusJson(ok, msg)
    }

    @JavascriptInterface
    fun startTravelBooking(
        mode: String,
        origin: String,
        destination: String,
        travelDate: String,
        preferredPackage: String,
        passengerJson: String
    ): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        if (isDeviceLocked(context)) return statusJson(false, LOCKED_ERROR_MESSAGE)
        val cleanDest = destination.trim()
        if (cleanDest.isEmpty()) {
            return statusJson(false, "Please specify your destination to search for rides or tickets.")
        }
        val service = SachuAccessibilityService.instance
            ?: return statusJson(false, "Enable Sachu AI in Accessibility settings to operate travel apps.")

        val (ok, msg) = service.startTravelBookingAsync(
            mode = mode.trim().ifEmpty { "bus" },
            origin = origin.trim(),
            destination = cleanDest,
            travelDate = travelDate.trim(),
            preferredPackage = preferredPackage.trim(),
            passengerJson = passengerJson.ifBlank { "{}" }
        )
        return statusJson(ok, msg)
    }

    @JavascriptInterface
    fun stopViewingHologram(): String {
        awaitingOrderVoiceConfirmation = false
        orderConfirmRetryCount = 0
        mainHandler.post {
            stopNativeListeningInternal(resumeWakeWord = true)
        }
        SachuAccessibilityService.instance?.stopViewingAndCancel()
        FloatingHologramService.hide(context)
        return statusJson(true, "Hologram overlay dismissed.")
    }

    @JavascriptInterface
    fun respondToPendingOrder(answer: String): String {
        val service = SachuAccessibilityService.instance
            ?: return statusJson(false, "Accessibility Service is not enabled.")
        val lower = answer.trim().lowercase(Locale.ROOT)
        return when {
            Regex("\\b(yes|confirm|place order|proceed|ok|okay)\\b").containsMatchIn(lower) -> {
                awaitingOrderVoiceConfirmation = false
                service.confirmPendingOrder()
                statusJson(true, "Proceeding to cart and checkout.")
            }
            Regex("\\b(cancel|no|stop|abort)\\b").containsMatchIn(lower) -> {
                awaitingOrderVoiceConfirmation = false
                service.cancelPendingOrder()
                statusJson(true, "Order cancelled.")
            }
            else -> statusJson(false, "Say yes, confirm, place order, or cancel.")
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
    fun openBatteryOptimizationSettings() {
        requestIgnoreBatteryOptimizations()
    }

    @JavascriptInterface
    fun requestAllRuntimePermissions() {
        try {
            (context as? MainActivity)?.requestAllRuntimePermissions()
        } catch (e: Exception) {
            Log.e("SachuBridge", "requestAllRuntimePermissions failed: ${e.message}")
        }
    }

    @JavascriptInterface
    fun requestBackgroundLocationPermission() {
        try {
            (context as? MainActivity)?.requestBackgroundLocationPermission()
        } catch (e: Exception) {
            Log.e("SachuBridge", "requestBackgroundLocationPermission failed: ${e.message}")
        }
    }

    @JavascriptInterface
    fun openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            openPackageSettings(
                Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS
            )
        }
    }

    @JavascriptInterface
    fun openAppNotificationSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                return
            } catch (_: Exception) {
                // fallback below
            }
        }
        openPackageSettings(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
    }

    // --- 3. Accessibility UI Pilot ---

    @JavascriptInterface
    fun performSystemAction(action: String): Boolean {
        if (!isMasterPowerOn(context)) return false
        return SachuAccessibilityService.instance?.performGlobalNavigation(action) ?: false
    }

    @JavascriptInterface
    fun runPilotAction(json: String): String {
        if (!isMasterPowerOn(context)) return POWER_OFF_ERROR_MESSAGE
        val service = SachuAccessibilityService.instance
            ?: return JSONObject().apply {
                put("ok", false)
                put("error", "Enable Sachu AI in Accessibility settings first.")
            }.toString()
        return service.runPilotSteps(json)
    }

    /**
     * Executes a structured multi-step voice action plan sequentially via SachuAccessibilityService.
     * Single-step file deletion plans execute immediately even if Accessibility is disabled.
     */
    @JavascriptInterface
    fun executeActionPlan(stepsJson: String): String {
        if (!isMasterPowerOn(context)) {
            return POWER_OFF_ERROR_MESSAGE
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return LOCKED_ERROR_MESSAGE
        }
        return try {
            val trimmed = stepsJson.trim()
            val steps = if (trimmed.startsWith("[")) {
                JSONArray(trimmed)
            } else {
                val obj = JSONObject(trimmed)
                obj.optJSONArray("steps") ?: JSONArray().put(obj)
            }

            if (steps.length() == 0) {
                return statusJson(false, "Action plan has no steps.")
            }

            // Fast-path: if the plan is solely prepare_delete_recent_file, run immediately so JS speaks exact file info
            if (steps.length() == 1) {
                val only = steps.optJSONObject(0)
                val onlyType = (only?.optString("type")?.ifEmpty { only.optString("action") }).orEmpty().lowercase(Locale.ROOT)
                if (onlyType == "prepare_delete_recent_file") {
                    val category = only?.optString("category", "any").orEmpty().ifEmpty { "any" }
                    val folder = only?.optString("folder", "Download").orEmpty().ifEmpty { "Download" }
                    return prepareDeleteRecentFileStatic(context, category, folder)
                }
            }

            val service = SachuAccessibilityService.instance
            if (service == null) {
                val msg = "Accessibility permission is not enabled yet. Please turn on Sachu AI in Android Accessibility settings so I can execute this sequence."
                speak(msg)
                return JSONObject().apply {
                    put("ok", false)
                    put("needsPermission", true)
                    put("missingPermissions", JSONArray().put("Accessibility Service"))
                    put("message", msg)
                    put("speak", msg)
                }.toString()
            }

            val (started, count) = service.executeActionPlanAsync(steps.toString()) { statusObj ->
                emitActionPlanStatus(statusObj)
            }

            if (!started) {
                return statusJson(false, "Could not parse the action plan.")
            }

            JSONObject().apply {
                put("ok", true)
                put("started", true)
                put("stepCount", count)
                put("message", "Executing $count step${if (count == 1) "" else "s"} sequentially.")
            }.toString()
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to execute action plan.")
        }
    }

    /**
     * Executes an ordered JSON array of atomic device automation actions sequentially
     * (e.g., OPEN_CAMERA -> SWITCH_SELFIE -> CAPTURE_PHOTO -> SEND_WHATSAPP_MEDIA).
     */
    @JavascriptInterface
    fun executeSequence(stepsJson: String): String {
        return executeActionPlan(stepsJson)
    }

    /**
     * Universal Autonomous Task Executor: runs dynamic multi-step plans including
     * OPEN_APP, CAPTURE_GALLERY_PHOTO, CALL_AND_SPEAK_RELAY, UI_INTERACT, and READ_SCREEN_AND_DECIDE.
     */
    @JavascriptInterface
    fun executeAutonomousTask(taskPlanJson: String): String {
        return executeActionPlan(taskPlanJson)
    }

    /**
     * Executes a full multi-step AI action pipeline sequentially, pausing automatically
     * before any sending step so the user can review and tap Grant & Send.
     */
    @JavascriptInterface
    fun executeActionPipeline(stepsJson: String): String {
        return executeActionPlan(stepsJson)
    }

    /**
     * Resumes or cancels the paused sending step in an active multi-step action pipeline.
     */
    @JavascriptInterface
    fun resumeActionPipeline(approved: Boolean): String {
        if (!isMasterPowerOn(context)) {
            return POWER_OFF_ERROR_MESSAGE
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return LOCKED_ERROR_MESSAGE
        }
        val service = SachuAccessibilityService.instance
            ?: return statusJson(false, "Accessibility service is unavailable to resume pipeline.")
        val (ok, msg) = service.resumeActionPipeline(approved) { statusObj ->
            emitActionPlanStatus(statusObj)
        }
        return JSONObject().apply {
            put("ok", ok)
            put("resumed", ok)
            put("approved", approved)
            put("message", msg)
        }.toString()
    }

    /**
     * Returns a compact JSON snapshot of the active window's Accessibility node hierarchy
     * for the dynamic Gemini Screen Co-Pilot loop.
     */
    @JavascriptInterface
    fun getScreenNodesJson(): String {
        if (!isMasterPowerOn(context)) {
            return JSONObject().apply {
                put("ok", false)
                put("error", POWER_OFF_ERROR_MESSAGE)
            }.toString()
        }
        val service = SachuAccessibilityService.instance
            ?: return JSONObject().apply {
                put("ok", false)
                put("error", "Accessibility Service is not enabled.")
            }.toString()
        return service.getScreenNodesJson()
    }

    /**
     * Captures the active screen's UI node tree plus an optional Android 11+ screenshot
     * and dispatches it to window.onActionPlanStatus({ phase: 'screen_vision_ready', ... }).
     */
    @JavascriptInterface
    fun captureScreenSnapshotAsync(requestId: String) {
        if (!isMasterPowerOn(context)) return
        val service = SachuAccessibilityService.instance
        if (service == null) {
            emitActionPlanStatus(
                JSONObject().apply {
                    put("phase", "screen_vision_ready")
                    put("requestId", requestId)
                    put("ok", false)
                    put("screenNodes", "{}")
                    put("message", "Accessibility Service is not enabled.")
                }
            )
            return
        }
        service.captureScreenSnapshot { nodesJson, imageBase64 ->
            emitActionPlanStatus(
                JSONObject().apply {
                    put("phase", "screen_vision_ready")
                    put("requestId", requestId)
                    put("ok", true)
                    put("screenNodes", nodesJson)
                    if (!imageBase64.isNullOrBlank()) {
                        put("imageBase64", imageBase64)
                    }
                }
            )
        }
    }

    /**
     * Executes a single dynamic UI step (CLICK, TYPE, SCROLL, BACK, HOME) chosen by Gemini.
     */
    @JavascriptInterface
    fun performDynamicAction(actionJson: String): String {
        if (!isMasterPowerOn(context)) {
            return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        }
        if (isDeviceLocked(context)) {
            return statusJson(false, LOCKED_ERROR_MESSAGE)
        }
        val service = SachuAccessibilityService.instance
            ?: return statusJson(false, "Accessibility Service is not enabled.")
        return service.performDynamicAction(actionJson)
    }

    /**
     * Verbal Permission & Confirmation Gate: checks All Files Access & Accessibility,
     * finds the newest matching file in Downloads, stores its path as pendingDeleteFile,
     * and returns its name & size WITHOUT deleting it yet.
     */
    @JavascriptInterface
    fun prepareDeleteRecentFile(category: String): String {
        if (!isMasterPowerOn(context)) {
            return POWER_OFF_ERROR_MESSAGE
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return LOCKED_ERROR_MESSAGE
        }
        return prepareDeleteRecentFileStatic(context, category, "Download")
    }

    /**
     * Deletes the pending file stored by prepareDeleteRecentFile() after explicit verbal confirmation.
     */
    @JavascriptInterface
    fun confirmDeletePendingFile(): String {
        if (!isMasterPowerOn(context)) {
            return POWER_OFF_ERROR_MESSAGE
        }
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return LOCKED_ERROR_MESSAGE
        }
        if (!isAllFilesPermissionGranted(context)) {
            return JSONObject().apply {
                put("ok", false)
                put("needsPermission", true)
                put("missingPermissions", JSONArray().put("All Files Storage Manager"))
                put("message", "All Files Storage Manager permission is required before deleting files.")
            }.toString()
        }

        val rawPath = pendingDeleteFile
        val knownName = pendingDeleteName
        val knownSize = pendingDeleteSize
        if (rawPath.isNullOrBlank()) {
            return statusJson(false, "No pending file is waiting for deletion.")
        }

        return try {
            val rootCanonical = Environment.getExternalStorageDirectory().canonicalPath
            val target = File(rawPath)
            val canonical = target.canonicalPath
            if (!canonical.startsWith(rootCanonical + File.separator) || !target.exists() || !target.isFile) {
                pendingDeleteFile = null
                pendingDeleteName = null
                pendingDeleteSize = null
                return statusJson(false, "The pending file could not be found or was already moved.")
            }

            val fileName = knownName ?: target.name
            val sizeText = knownSize ?: formatFileSize(target.length())
            val deleted = target.delete()
            pendingDeleteFile = null
            pendingDeleteName = null
            pendingDeleteSize = null

            if (deleted) {
                val msg = "Deleted $fileName ($sizeText) from Downloads."
                JSONObject().apply {
                    put("ok", true)
                    put("deleted", true)
                    put("fileName", fileName)
                    put("size", sizeText)
                    put("message", msg)
                }.toString()
            } else {
                statusJson(false, "Android refused to delete $fileName. Check storage permissions.")
            }
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to delete pending file.")
        }
    }

    @JavascriptInterface
    fun cancelDeletePendingFile(): String {
        val name = pendingDeleteName
        pendingDeleteFile = null
        pendingDeleteName = null
        pendingDeleteSize = null
        return statusJson(true, if (!name.isNullOrBlank()) "Cancelled deleting $name." else "Pending deletion cancelled.")
    }

    private fun emitActionPlanStatus(statusObj: JSONObject) {
        val phase = statusObj.optString("phase")
        val speakText = statusObj.optString("speak")
        val msg = statusObj.optString("message")

        if (speakText.isNotBlank()) {
            speak(speakText)
        } else if (phase == "step_failed" && msg.isNotBlank()) {
            speak(msg)
        }

        val wv = webViewRef?.get() ?: return
        val payloadLiteral = JSONObject.quote(statusObj.toString())
        mainHandler.post {
            try {
                wv.evaluateJavascript(
                    "window.onActionPlanStatus && window.onActionPlanStatus(JSON.parse($payloadLiteral));",
                    null
                )
            } catch (e: Exception) {
                Log.w("SachuBridge", "emitActionPlanStatus JS eval failed: ${e.message}")
            }
        }
    }

    // --- 4. Notifications, Mail, SMS, Contacts, Calls & Calendar ---

    @JavascriptInterface
    fun getRecentNotifications(): String {
        val service = SachuNotificationListenerService.instance
            ?: return "[]"
        return service.getNotificationsJson()
    }

    @JavascriptInterface
    fun getUnreadMessagesByAppJson(): String {
        if (!isMasterPowerOn(context)) return "[]"
        val service = SachuNotificationListenerService.instance
            ?: return "[]"
        return service.getUnreadMessagesByAppJson()
    }

    @JavascriptInterface
    fun replyToNotification(key: String, text: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val service = SachuNotificationListenerService.instance
            ?: return statusJson(false, "Notification Listener is not enabled.")
        val ok = service.replyToNotification(key, text)
        return statusJson(ok, if (ok) "Reply sent." else "Unable to send reply for that notification.")
    }

    @JavascriptInterface
    fun replyToSpecificNotification(notifId: String, sender: String, replyText: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val cleanReply = replyText.trim()
        if (cleanReply.isEmpty()) return statusJson(false, "Reply text cannot be empty.")
        val service = SachuNotificationListenerService.instance
            ?: return statusJson(false, "Notification Listener is not enabled.")
        val result = service.replyToSpecificNotification(notifId, sender, cleanReply)
        return JSONObject().apply {
            put("ok", result.ok)
            put("senderName", result.senderName.ifBlank { sender.trim() })
            put("appLabel", result.appLabel)
            put("messageText", result.messageText)
            put("mode", result.mode)
            put("message", result.detail)
        }.toString()
    }

    @JavascriptInterface
    fun getLastIncomingNotificationJson(): String {
        if (!isMasterPowerOn(context)) return "{}"
        val service = SachuNotificationListenerService.instance ?: return "{}"
        return service.getLastIncomingNotificationJson()
    }

    @JavascriptInterface
    fun getPendingVoiceApprovalJson(): String {
        if (!isMasterPowerOn(context)) return "{}"
        return SachuNotificationListenerService.getPendingVoiceApprovalJson()
    }

    @JavascriptInterface
    fun resolvePendingVoiceApproval(granted: Boolean): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val service = SachuNotificationListenerService.instance
            ?: return statusJson(false, "Notification Listener is not enabled.")
        val (ok, message) = service.resolvePendingVoiceApprovalFromBridge(granted)
        return statusJson(ok, message)
    }

    @JavascriptInterface
    fun replyToUniversalNotification(targetSenderOrApp: String?, replyText: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val cleanReply = replyText.trim()
        if (cleanReply.isEmpty()) return statusJson(false, "Reply text cannot be empty.")

        // Step A (Inline RemoteInput): Only succeeds if replyAction != null, remoteInput != null, and actionIntent.send() did not throw
        val service = SachuNotificationListenerService.instance
        val result = service?.replyToUniversalNotification(targetSenderOrApp, cleanReply)
        if (result != null && result.ok) {
            return JSONObject().apply {
                put("ok", true)
                put("senderName", result.senderName)
                put("appLabel", result.appLabel)
                put("messageText", result.messageText)
                put("mode", result.mode)
                put("message", result.detail)
            }.toString()
        }

        // Step B (Guaranteed Direct WhatsApp Launch + Auto-Send Fallback)
        val rawFallback = targetSenderOrApp
            ?.trim()
            ?.takeIf { it.isNotEmpty() && !it.equals("whatsapp", ignoreCase = true) }
            ?: result?.senderName?.trim().orEmpty()
                .ifBlank { SachuNotificationListenerService.lastIncomingNotification?.senderName.orEmpty() }
        val fallbackContact = SachuNotificationListenerService.cleanSenderTitle(rawFallback)
        val isWhatsAppTarget = result == null ||
            result.appLabel.isEmpty() ||
            result.appLabel.contains("whatsapp", ignoreCase = true) ||
            targetSenderOrApp.orEmpty().contains("whatsapp", ignoreCase = true)

        if (fallbackContact.isNotEmpty() && isWhatsAppTarget) {
            if (isDeviceLocked(context)) {
                emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
                return statusJson(false, LOCKED_ERROR_MESSAGE)
            }
            val (waOk, waDetail) = sendWhatsAppTextInternal(
                contactName = fallbackContact,
                message = cleanReply,
                skipRemoteInputFallback = true
            )
            if (waOk) {
                return JSONObject().apply {
                    put("ok", true)
                    put("senderName", fallbackContact)
                    put("appLabel", "WhatsApp")
                    put("messageText", result?.messageText.orEmpty())
                    put("mode", "whatsapp_direct_fallback")
                    put("message", waDetail)
                }.toString()
            }
            return JSONObject().apply {
                put("ok", false)
                put("senderName", fallbackContact)
                put("appLabel", "WhatsApp")
                put("messageText", result?.messageText.orEmpty())
                put("mode", "whatsapp_direct_fallback")
                put("message", waDetail)
            }.toString()
        }

        if (result != null) {
            return JSONObject().apply {
                put("ok", false)
                put("senderName", result.senderName)
                put("appLabel", result.appLabel)
                put("messageText", result.messageText)
                put("mode", result.mode)
                put("message", result.detail)
            }.toString()
        }

        return statusJson(false, "Notification Listener is not enabled and no WhatsApp fallback contact was resolved.")
    }

    @JavascriptInterface
    fun getCatchUpSummaryJson(): String {
        if (!isMasterPowerOn(context)) {
            return JSONObject().apply {
                put("ok", false)
                put("message", POWER_OFF_ERROR_MESSAGE)
                put("missedCallCount", 0)
                put("unreadMessageCount", 0)
                put("missedCalls", JSONArray())
                put("groupedMessages", JSONArray())
            }.toString()
        }
        val service = SachuNotificationListenerService.instance
        if (service != null) {
            return service.getCatchUpSummaryJson(context)
        }
        // Fallback when Notification Listener isn't bound yet: still read CallLog missed calls if permitted
        val missedArray = JSONArray()
        var missedCount = 0
        if (hasPermission(Manifest.permission.READ_CALL_LOG)) {
            val cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
            try {
                val cursor = context.contentResolver.query(
                    CallLog.Calls.CONTENT_URI,
                    arrayOf(CallLog.Calls.CACHED_NAME, CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.IS_READ),
                    "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} >= ?",
                    arrayOf(CallLog.Calls.MISSED_TYPE.toString(), cutoff.toString()),
                    "${CallLog.Calls.DATE} DESC"
                )
                cursor?.use {
                    while (it.moveToNext() && missedCount < 10) {
                        val name = it.getString(0)?.trim().orEmpty()
                        val num = it.getString(1)?.trim().orEmpty()
                        val ts = it.getLong(2)
                        missedCount++
                        missedArray.put(
                            JSONObject().apply {
                                put("caller", name.ifBlank { num.ifBlank { "Unknown caller" } })
                                put("app", "Phone")
                                put("count", 1)
                                put("timestamp", ts)
                            }
                        )
                    }
                }
            } catch (_: Exception) {
                // ignore
            }
        }
        return JSONObject().apply {
            put("ok", true)
            put("listenerConnected", false)
            put("missedCallCount", missedCount)
            put("unreadMessageCount", 0)
            put("missedCalls", missedArray)
            put("groupedMessages", JSONArray())
        }.toString()
    }

    @JavascriptInterface
    fun getTodayAllMessagesJson(): String {
        if (!isMasterPowerOn(context)) {
            return """{"totalReceivedToday":0,"unreadNow":0,"byApp":[]}"""
        }
        return try {
            SachuNotificationListenerService.getTodayAllMessagesJson(context)
        } catch (_: Exception) {
            """{"totalReceivedToday":0,"unreadNow":0,"byApp":[]}"""
        }
    }

    @JavascriptInterface
    fun getTodayEmailsSummaryJson(): String {
        if (!isMasterPowerOn(context)) {
            return """{"totalToday":0,"emails":[]}"""
        }
        return try {
            SachuNotificationListenerService.getTodayEmailsSummaryJson(context)
        } catch (_: Exception) {
            """{"totalToday":0,"emails":[]}"""
        }
    }

    @JavascriptInterface
    fun openUsageAccessSettings() {
        try {
            val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w("SachuBridge", "openUsageAccessSettings failed: ${e.message}")
        }
    }

    @JavascriptInterface
    fun requestCameraPermission(): Boolean {
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return true
        val act = context as? Activity
        if (act != null) {
            act.runOnUiThread {
                ActivityCompat.requestPermissions(
                    act,
                    arrayOf(Manifest.permission.CAMERA),
                    1004
                )
            }
        }
        return false
    }

    private fun formatUsageDuration(totalMs: Long): String {
        val totalMinutes = (totalMs / 60_000L).toInt().coerceAtLeast(1)
        val hours = totalMinutes / 60
        val mins = totalMinutes % 60
        return when {
            hours > 0 && mins > 0 -> "${hours}h ${mins}m"
            hours > 0 -> "${hours}h"
            else -> "${mins}m"
        }
    }

    @JavascriptInterface
    fun getTodayAppUsageJson(): String {
        if (!isMasterPowerOn(context)) {
            return """{"permissionRequired":false,"totalMinutes":0,"totalFormatted":"0m","apps":[]}"""
        }
        return try {
            val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                appOps?.unsafeCheckOpNoThrow(
                    AppOpsManager.OPSTR_GET_USAGE_STATS,
                    android.os.Process.myUid(),
                    context.packageName
                )
            } else {
                @Suppress("DEPRECATION")
                appOps?.checkOpNoThrow(
                    AppOpsManager.OPSTR_GET_USAGE_STATS,
                    android.os.Process.myUid(),
                    context.packageName
                )
            }
            val granted = if (mode == AppOpsManager.MODE_DEFAULT) {
                context.checkCallingOrSelfPermission(Manifest.permission.PACKAGE_USAGE_STATS) ==
                    PackageManager.PERMISSION_GRANTED
            } else {
                mode == AppOpsManager.MODE_ALLOWED
            }
            if (!granted) {
                return """{"permissionRequired":true,"totalMinutes":0,"totalFormatted":"0m","apps":[]}"""
            }

            val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return """{"permissionRequired":false,"totalMinutes":0,"totalFormatted":"0m","apps":[]}"""

            val cal = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            val midnightMs = cal.timeInMillis
            val nowMs = System.currentTimeMillis()
            val stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, midnightMs, nowMs).orEmpty()

            val aggregated = HashMap<String, Long>()
            for (entry in stats) {
                val pkg = entry.packageName ?: continue
                if (pkg == "android" || pkg == "com.android.systemui" || pkg.contains("launcher", ignoreCase = true)) {
                    continue
                }
                val fgMs = entry.totalTimeInForeground
                if (fgMs <= 0L) continue
                aggregated[pkg] = (aggregated[pkg] ?: 0L) + fgMs
            }

            val pm = context.packageManager
            data class AppUsageRow(val label: String, val pkg: String, val ms: Long)
            val rows = aggregated.entries
                .filter { it.value >= 60_000L }
                .mapNotNull { (pkg, ms) ->
                    val label = try {
                        val info = pm.getApplicationInfo(pkg, 0)
                        pm.getApplicationLabel(info).toString().trim().ifBlank { pkg }
                    } catch (_: Exception) {
                        pkg.substringAfterLast('.')
                    }
                    AppUsageRow(label, pkg, ms)
                }
                .sortedByDescending { it.ms }
                .take(12)

            val totalMs = rows.sumOf { it.ms }
            val totalMinutes = (totalMs / 60_000L).toInt()
            val appsArray = JSONArray()
            for (row in rows) {
                val mins = (row.ms / 60_000L).toInt().coerceAtLeast(1)
                appsArray.put(
                    JSONObject().apply {
                        put("appLabel", row.label)
                        put("packageName", row.pkg)
                        put("minutes", mins)
                        put("formatted", formatUsageDuration(row.ms))
                    }
                )
            }

            JSONObject().apply {
                put("permissionRequired", false)
                put("totalMinutes", totalMinutes)
                put("totalFormatted", if (totalMs > 0L) formatUsageDuration(totalMs) else "0m")
                put("apps", appsArray)
            }.toString()
        } catch (e: Exception) {
            Log.w("SachuBridge", "getTodayAppUsageJson failed: ${e.message}")
            """{"permissionRequired":false,"totalMinutes":0,"totalFormatted":"0m","apps":[]}"""
        }
    }

    @JavascriptInterface
    fun scheduleTimeReminder(id: String, task: String, triggerAtMs: Double): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val ts = triggerAtMs.toLong()
        val (ok, msg) = ReminderReceiver.scheduleTimeReminder(context, id, task, ts)
        return JSONObject().apply {
            put("ok", ok)
            put("id", id)
            put("kind", "time")
            put("triggerAtMs", ts)
            put("message", msg)
        }.toString()
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun scheduleLocationReminder(id: String, task: String, placeQuery: String, mode: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val cleanTask = task.trim()
        if (cleanTask.isEmpty()) return statusJson(false, "Reminder task cannot be empty.")

        if (!LocationReminderService.hasLocationPermission(context)) {
            return JSONObject().apply {
                put("ok", false)
                put("needsPermission", true)
                put("message", "Grant Location permission in Settings so I can monitor location reminders.")
            }.toString()
        }

        val normalizedMode = if (mode.trim().equals("leave", ignoreCase = true)) "leave" else "arrive"
        val cleanPlace = placeQuery.trim()
        val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager

        var resolvedLat: Double? = null
        var resolvedLng: Double? = null
        var resolvedLabel = cleanPlace

        if (normalizedMode == "leave" &&
            (cleanPlace.isEmpty() || cleanPlace.equals("here", ignoreCase = true) ||
                cleanPlace.equals("current location", ignoreCase = true))
        ) {
            val currentLoc = LocationReminderService.getBestLastKnownLocation(lm)
            if (currentLoc != null) {
                resolvedLat = currentLoc.latitude
                resolvedLng = currentLoc.longitude
                resolvedLabel = "your current location"
            } else {
                return statusJson(false, "Unable to read your current GPS coordinates yet. Try again outdoors or enable GPS.")
            }
        } else {
            val queryToGeocode = cleanPlace.ifBlank { "current location" }
            try {
                val geocoder = Geocoder(context, Locale.getDefault())
                @Suppress("DEPRECATION")
                val matches = geocoder.getFromLocationName(queryToGeocode, 1)
                val first = matches?.firstOrNull()
                if (first != null) {
                    resolvedLat = first.latitude
                    resolvedLng = first.longitude
                    resolvedLabel = listOfNotNull(
                        first.featureName?.takeIf { !it.equals(first.locality, ignoreCase = true) },
                        first.locality,
                        first.adminArea
                    ).firstOrNull()?.ifBlank { cleanPlace } ?: cleanPlace
                }
            } catch (e: Exception) {
                Log.w("SachuBridge", "Geocoder lookup failed for $cleanPlace: ${e.message}")
            }
        }

        if (resolvedLat == null || resolvedLng == null) {
            return statusJson(
                false,
                "Could not resolve coordinates for \"$cleanPlace\". Try a more specific city, town, or landmark name."
            )
        }

        val cleanId = id.ifBlank { "loc_${System.currentTimeMillis()}" }
        LocationReminderService.addGeofenceReminder(
            context = context,
            id = cleanId,
            task = cleanTask,
            placeName = resolvedLabel,
            lat = resolvedLat,
            lng = resolvedLng,
            mode = normalizedMode,
            radiusMeters = LocationReminderService.DEFAULT_RADIUS_METERS
        )

        return JSONObject().apply {
            put("ok", true)
            put("id", cleanId)
            put("kind", "location")
            put("locationMode", normalizedMode)
            put("placeLabel", resolvedLabel)
            put("lat", resolvedLat)
            put("lng", resolvedLng)
            put("radiusMeters", LocationReminderService.DEFAULT_RADIUS_METERS.toDouble())
            put("message", "Location reminder armed for $resolvedLabel (${normalizedMode}, 250m radius).")
        }.toString()
    }

    @JavascriptInterface
    fun cancelSmartReminder(id: String): String {
        val removedTime = ReminderReceiver.cancelTimeReminder(context, id)
        val removedLoc = LocationReminderService.removeGeofenceReminder(context, id)
        return statusJson(
            removedTime || removedLoc,
            if (removedTime || removedLoc) "Reminder cancelled." else "Reminder not found."
        )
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
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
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

    @JavascriptInterface
    fun resolveContactByName(queryName: String): String {
        if (!hasPermission(Manifest.permission.READ_CONTACTS)) {
            return JSONObject().apply {
                put("ok", false)
                put("query", queryName.trim())
                put("ambiguous", false)
                put("message", "READ_CONTACTS permission is required.")
                put("candidates", JSONArray())
            }.toString()
        }
        val query = queryName.trim()
        val ranked = resolveContactsRankedStatic(context, query)
        if (ranked.isEmpty()) {
            return JSONObject().apply {
                put("ok", false)
                put("query", query)
                put("ambiguous", false)
                put("message", "Could not find a matching contact for '$query'.")
                put("candidates", JSONArray())
            }.toString()
        }
        val topScore = ranked.first().score
        val topTies = ranked.filter { it.score == topScore }
        val candidatesArr = JSONArray()
        for (c in topTies) {
            candidatesArr.put(
                JSONObject().apply {
                    put("name", c.name)
                    put("number", c.number)
                    put("formattedNumber", c.formattedNumber)
                    put("score", c.score)
                }
            )
        }
        val best = topTies.first()
        val matchObj = JSONObject().apply {
            put("name", best.name)
            put("number", best.number)
            put("formattedNumber", best.formattedNumber)
            put("score", best.score)
        }
        return JSONObject().apply {
            put("ok", true)
            put("query", query)
            put("topScore", topScore)
            put("ambiguous", topTies.size > 1)
            put("match", matchObj)
            put("candidates", candidatesArr)
        }.toString()
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun scheduleNativeCall(contactName: String, phoneNumber: String, delayMillis: Long): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        if (!hasPermission(Manifest.permission.CALL_PHONE)) {
            return statusJson(false, "CALL_PHONE permission is required.")
        }
        val targetNumber = normalizeSinglePhoneNumber(phoneNumber.trim())
            ?: return statusJson(false, "Invalid phone number for '$contactName'.")
        if (!isDialablePhoneLength(targetNumber)) {
            return statusJson(false, "Refusing to schedule call to invalid phone number ($targetNumber).")
        }
        val safeDelayMs = delayMillis.coerceAtLeast(1_000L)
        val triggerAtMillis = System.currentTimeMillis() + safeDelayMs
        val cleanName = contactName.trim().ifEmpty { formatDisplayPhoneNumber(targetNumber) }
        val formattedNumber = formatDisplayPhoneNumber(targetNumber)

        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            ?: return statusJson(false, "AlarmManager unavailable on this device.")

        val requestCode = (System.currentTimeMillis() and 0x7FFFFFFF).toInt()
        val callActivityIntent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_EXECUTE_SCHEDULED_CALL
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_CALL_NAME, cleanName)
            putExtra(EXTRA_CALL_NUMBER, targetNumber)
        }
        val pendingActivityIntent = PendingIntent.getActivity(
            context,
            requestCode,
            callActivityIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val timeLabel = try {
            java.text.SimpleDateFormat("h:mm a", Locale.getDefault()).format(java.util.Date(triggerAtMillis))
        } catch (_: Exception) {
            ""
        }

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pendingActivityIntent)
                JSONObject().apply {
                    put("ok", true)
                    put("exact", false)
                    put("needsExactAlarmPermission", true)
                    put("contactName", cleanName)
                    put("phoneNumber", targetNumber)
                    put("formattedNumber", formattedNumber)
                    put("triggerAtMillis", triggerAtMillis)
                    put(
                        "message",
                        "Scheduled call to $cleanName ($formattedNumber)${if (timeLabel.isNotEmpty()) " at $timeLabel" else ""}. Please allow 'Alarms & reminders' in Settings for exact lock-screen wake-up."
                    )
                }.toString()
            } else {
                val info = AlarmManager.AlarmClockInfo(triggerAtMillis, pendingActivityIntent)
                alarmManager.setAlarmClock(info, pendingActivityIntent)
                JSONObject().apply {
                    put("ok", true)
                    put("exact", true)
                    put("needsExactAlarmPermission", false)
                    put("contactName", cleanName)
                    put("phoneNumber", targetNumber)
                    put("formattedNumber", formattedNumber)
                    put("triggerAtMillis", triggerAtMillis)
                    put(
                        "message",
                        "Scheduled exact call to $cleanName ($formattedNumber)${if (timeLabel.isNotEmpty()) " at $timeLabel" else ""}."
                    )
                }.toString()
            }
        } catch (e: SecurityException) {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pendingActivityIntent)
            JSONObject().apply {
                put("ok", true)
                put("exact", false)
                put("needsExactAlarmPermission", true)
                put("contactName", cleanName)
                put("phoneNumber", targetNumber)
                put("formattedNumber", formattedNumber)
                put("triggerAtMillis", triggerAtMillis)
                put(
                    "message",
                    "Scheduled call to $cleanName ($formattedNumber)${if (timeLabel.isNotEmpty()) " at $timeLabel" else ""}. Please allow 'Alarms & reminders' for exact timing."
                )
            }.toString()
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to schedule call.")
        }
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun callContact(numberOrName: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        if (!hasPermission(Manifest.permission.CALL_PHONE)) {
            return statusJson(false, "CALL_PHONE permission is required.")
        }
        val query = numberOrName.trim()
        if (query.isEmpty()) return statusJson(false, "Contact name or number is required.")
        val honorific = prefs.getString(KEY_USER_HONORIFIC, "Sir").orEmpty()
        val parsed = parseCallRelayCommand(query, honorific)
            ?: return statusJson(false, "Contact name or number is required.")

        // Never treat a full call+message sentence as a contact name — dispatch CALL_AND_SPEAK_RELAY instead
        if (parsed.isRelay && !parsed.spokenMessage.isNullOrBlank()) {
            val plan = JSONArray().put(
                JSONObject().apply {
                    put("action", "CALL_AND_SPEAK_RELAY")
                    put("contactName", parsed.contactName)
                    put("spokenMessage", parsed.spokenMessage)
                }
            )
            return executeAutonomousTask(plan.toString())
        }

        val cleanQuery = parsed.contactName
        val isDirectNumber = cleanQuery.any { it.isDigit() } && !cleanQuery.any { it.isLetter() }
        val resolvedName: String
        val rawTarget: String
        if (isDirectNumber) {
            rawTarget = cleanQuery
            resolvedName = resolveCallerNameFromContacts(context, cleanQuery)?.takeIf { it.isNotBlank() }.orEmpty()
        } else {
            val ranked = resolveContactsRankedStatic(context, cleanQuery)
            if (ranked.isEmpty()) {
                return statusJson(false, "Could not find contact '$cleanQuery'.")
            }
            val topScore = ranked.first().score
            val topTies = ranked.filter { it.score == topScore }
            if (topTies.size > 1) {
                val arr = JSONArray()
                for (c in topTies) {
                    arr.put(
                        JSONObject().apply {
                            put("name", c.name)
                            put("number", c.number)
                            put("formattedNumber", c.formattedNumber)
                            put("score", c.score)
                        }
                    )
                }
                return JSONObject().apply {
                    put("ok", false)
                    put("ambiguous", true)
                    put("query", cleanQuery)
                    put("candidates", arr)
                    put("message", "Multiple contacts matched '$cleanQuery'. Please choose which contact to call.")
                }.toString()
            }
            val best = topTies.first()
            resolvedName = best.name
            rawTarget = best.number
        }

        val targetNumber = normalizeSinglePhoneNumber(rawTarget)
            ?: return statusJson(false, "Invalid phone number length for '$cleanQuery'.")
        if (!isDialablePhoneLength(targetNumber)) {
            return statusJson(false, "Refusing to dial invalid phone number ($targetNumber).")
        }
        val formattedNumber = formatDisplayPhoneNumber(targetNumber)
        val displayLabel = if (resolvedName.isNotEmpty()) "$resolvedName ($formattedNumber)" else formattedNumber

        return try {
            val intent = Intent(Intent.ACTION_CALL, Uri.parse("tel:${Uri.encode(targetNumber)}")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            enableSpeakerphoneOnAudioManager(context)
            statusJson(true, "Calling $displayLabel...")
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Call failed.")
        }
    }

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun controlCall(action: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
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
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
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
        if (!isMasterPowerOn(context)) return false
        if (isDeviceLocked(context)) {
            emitSpeechCallback("onDeviceLockBlocked", LOCKED_ERROR_MESSAGE)
            return false
        }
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
    fun uninstallApp(packageName: String): Boolean {
        if (!isMasterPowerOn(context)) return false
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
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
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
                    val ok = setAlarmOrTimer("alarm", 0, hour, minute, "Sachu Alarm")
                    if (ok) {
                        statusJson(true, "Alarm set for %02d:%02d.".format(hour.coerceIn(0, 23), minute.coerceIn(0, 59)))
                    } else {
                        statusJson(false, lastAlarmError.ifBlank { "Unable to set alarm." })
                    }
                }
                else -> statusJson(false, "Unknown setting type '$type'.")
            }
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to update setting '$type'.")
        }
    }

    @JavascriptInterface
    fun executeRoutine(mode: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val normalized = mode.trim().lowercase(Locale.ROOT)
        val executed = JSONArray()
        var needsDndPermission = false
        var needsWriteSettings = false

        fun applyBrightness(pct: Int) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.System.canWrite(context)) {
                needsWriteSettings = true
                return
            }
            val level = (pct.coerceIn(0, 100) * 255) / 100
            Settings.System.putInt(
                context.contentResolver,
                Settings.System.SCREEN_BRIGHTNESS_MODE,
                Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
            )
            Settings.System.putInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, level)
            executed.put("brightness=$pct")
        }

        fun applyDnd(enable: Boolean) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !nm.isNotificationPolicyAccessGranted) {
                needsDndPermission = true
                launchSettingsIntent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
                return
            }
            nm.setInterruptionFilter(
                if (enable) NotificationManager.INTERRUPTION_FILTER_PRIORITY
                else NotificationManager.INTERRUPTION_FILTER_ALL
            )
            executed.put("dnd=${if (enable) "on" else "off"}")
        }

        fun applyMediaVolume(pct: Int) {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val maxVol = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val target = (pct.coerceIn(0, 100) * maxVol) / 100
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
            executed.put("volume_media=$pct")
        }

        return try {
            when (normalized) {
                "gaming" -> {
                    applyBrightness(100)
                    applyDnd(true)
                }
                "sleep" -> {
                    applyBrightness(5)
                    applyDnd(true)
                }
                "focus", "work" -> {
                    applyDnd(true)
                    applyMediaVolume(0)
                }
                "normal", "default" -> {
                    applyDnd(false)
                }
                else -> return statusJson(false, "Unknown routine mode '$mode'.")
            }

            JSONObject().apply {
                put("ok", true)
                put("mode", normalized)
                put("actions", executed)
                put("needsDndPermission", needsDndPermission)
                put("needsWriteSettings", needsWriteSettings)
                put(
                    "message",
                    when {
                        needsDndPermission -> "Applied available settings; grant Do Not Disturb access to complete $normalized mode."
                        needsWriteSettings -> "Applied available settings; grant Modify System Settings permission for brightness control."
                        else -> "Executed $normalized routine."
                    }
                )
            }.toString()
        } catch (e: Exception) {
            statusJson(false, e.message ?: "Failed to execute routine '$mode'.")
        }
    }

    @Volatile
    private var lastAlarmError: String = ""

    @JavascriptInterface
    fun getLastAlarmError(): String = lastAlarmError

    @JavascriptInterface
    fun setAlarmOrTimer(
        type: String,
        secondsFromNow: Int,
        hour: Int,
        minute: Int,
        label: String
    ): Boolean {
        lastAlarmError = ""
        if (!isMasterPowerOn(context)) {
            lastAlarmError = POWER_OFF_ERROR_MESSAGE
            return false
        }

        val normalizedType = type.trim().lowercase(Locale.ROOT)
        val cleanLabel = label.trim().ifBlank {
            if (normalizedType == "timer" || normalizedType == "countdown") "Sachu Timer" else "Sachu Alarm"
        }

        // Case A: Short countdown / seconds / relative duration timer or alarm
        if (secondsFromNow > 0 || normalizedType == "timer" || normalizedType == "countdown") {
            if (secondsFromNow <= 0) {
                lastAlarmError = "Countdown duration must be greater than zero seconds."
                return false
            }

            val id = "cnt_${System.currentTimeMillis()}"
            val (exactOk, exactMsg) = ReminderReceiver.scheduleCountdownAlarm(
                context = context,
                id = id,
                secondsFromNow = secondsFromNow,
                label = cleanLabel
            )

            var clockTimerStarted = false
            try {
                val timerIntent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
                    putExtra(AlarmClock.EXTRA_LENGTH, secondsFromNow)
                    putExtra(AlarmClock.EXTRA_MESSAGE, cleanLabel)
                    putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                if (timerIntent.resolveActivity(context.packageManager) != null) {
                    context.startActivity(timerIntent)
                    clockTimerStarted = true
                }
            } catch (_: Exception) {
                // Non-fatal: exact AlarmManager countdown handles sub-minute & custom Clock apps
            }

            if (!exactOk) {
                if (clockTimerStarted) {
                    return true
                }
                lastAlarmError = exactMsg
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                    if (am != null && !am.canScheduleExactAlarms()) {
                        openExactAlarmSettings()
                    }
                }
                return false
            }
            return true
        }

        // Case B: Specific Clock Time (ACTION_SET_ALARM + exact AlarmManager backup)
        if (hour !in 0..23 || minute !in 0..59) {
            lastAlarmError = "Invalid alarm time ($hour:$minute)."
            return false
        }

        var clockStarted = false
        var clockError = ""
        try {
            val alarmIntent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                putExtra(AlarmClock.EXTRA_HOUR, hour)
                putExtra(AlarmClock.EXTRA_MINUTES, minute)
                putExtra(AlarmClock.EXTRA_MESSAGE, cleanLabel)
                putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (alarmIntent.resolveActivity(context.packageManager) != null) {
                context.startActivity(alarmIntent)
                clockStarted = true
            } else {
                clockError = "No system Clock app resolved ACTION_SET_ALARM."
            }
        } catch (e: Exception) {
            clockError = e.message ?: "System Clock intent rejected."
        }

        val cal = Calendar.getInstance().apply {
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            if (timeInMillis <= System.currentTimeMillis()) {
                add(Calendar.DAY_OF_YEAR, 1)
            }
        }

        val backupId = "clk_${hour}_${minute}_${System.currentTimeMillis()}"
        val (backupOk, backupMsg) = ReminderReceiver.scheduleClockBackupAlarm(
            context = context,
            id = backupId,
            triggerAtMs = cal.timeInMillis,
            label = cleanLabel
        )

        if (!clockStarted && !backupOk) {
            lastAlarmError = backupMsg.ifBlank { clockError }.ifBlank {
                "Grant Exact Alarm (Alarms & Reminders) permission or install a Clock app."
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                if (am != null && !am.canScheduleExactAlarms()) {
                    openExactAlarmSettings()
                }
            }
            return false
        }

        return true
    }

    @JavascriptInterface
    fun setMorningAlarm(hour: Int, minute: Int, label: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val h = hour.coerceIn(0, 23)
        val m = minute.coerceIn(0, 59)
        val cleanLabel = label.ifBlank { "Sachu Morning Alarm" }
        val ok = setAlarmOrTimer("alarm", 0, h, m, cleanLabel)
        return if (ok) {
            statusJson(true, "Alarm set for %02d:%02d.".format(h, m))
        } else {
            statusJson(false, lastAlarmError.ifBlank { "Unable to set morning alarm." })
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
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && cm != null) {
                val caps = cm.getNetworkCapabilities(cm.activeNetwork)
                when {
                    caps == null -> "Offline"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> {
                        val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
                        val dataNet = if (hasPermission(Manifest.permission.READ_PHONE_STATE) && tm != null) {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) tm.dataNetworkType
                            else @Suppress("DEPRECATION") tm.networkType
                        } else {
                            TelephonyManager.NETWORK_TYPE_UNKNOWN
                        }
                        when (dataNet) {
                            TelephonyManager.NETWORK_TYPE_NR -> "5G"
                            TelephonyManager.NETWORK_TYPE_LTE -> "4G LTE"
                            TelephonyManager.NETWORK_TYPE_HSPAP,
                            TelephonyManager.NETWORK_TYPE_HSPA,
                            TelephonyManager.NETWORK_TYPE_UMTS -> "3G"
                            else -> "5G/Cellular"
                        }
                    }
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
                    else -> "Online"
                }
            } else {
                "Online"
            }
        } catch (_: Exception) {
            "Online"
        }

        val unreadPriorityCount = try {
            SachuNotificationListenerService.getUnreadPriorityCount()
        } catch (_: Exception) {
            0
        }

        return JSONObject().apply {
            put("batteryPct", batteryPct)
            put("charging", charging)
            if (freeStorageGb >= 0) put("freeStorageGb", freeStorageGb)
            put("networkType", networkType)
            put("unreadPriorityCount", unreadPriorityCount)
            put("location", locationObj)
        }.toString()
    }

    @JavascriptInterface
    fun navigateTo(place: String): String {
        if (!isMasterPowerOn(context)) return statusJson(false, POWER_OFF_ERROR_MESSAGE)
        val dest = place.trim()
        if (dest.isEmpty()) return statusJson(false, "Destination is required.")
        return try {
            val geoMapsIntent = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=${Uri.encode(dest)}")).apply {
                setPackage("com.google.android.apps.maps")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(geoMapsIntent)
            statusJson(true, "Opening $dest in Google Maps.")
        } catch (_: Exception) {
            try {
                val geoIntent = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=${Uri.encode(dest)}")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(geoIntent)
                statusJson(true, "Opening maps for $dest.")
            } catch (_: Exception) {
                try {
                    val navIntent = Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=${Uri.encode(dest)}")).apply {
                        setPackage("com.google.android.apps.maps")
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(navIntent)
                    statusJson(true, "Starting Google Maps navigation to $dest.")
                } catch (e: Exception) {
                    statusJson(false, e.message ?: "Unable to launch maps.")
                }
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
        return resolveContactsRankedStatic(context, nameQuery).firstOrNull()?.number
    }

    private fun launchSettingsIntent(primaryAction: String, fallbackAction: String? = null) {
        try {
            val intent = Intent(primaryAction).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w("SachuBridge", "Primary intent $primaryAction failed: ${e.message}")
            if (fallbackAction != null) {
                try {
                    val fallback = Intent(fallbackAction).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                    context.startActivity(fallback)
                } catch (fe: Exception) {
                    Log.e("SachuBridge", "Fallback intent $fallbackAction failed: ${fe.message}")
                }
            }
        }
    }

    private fun openPackageSettings(primaryAction: String, fallbackAction: String? = null) {
        try {
            val intent = Intent(primaryAction, Uri.parse("package:${context.packageName}")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
        } catch (e: Exception) {
            Log.w("SachuBridge", "Package settings intent $primaryAction failed: ${e.message}")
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
