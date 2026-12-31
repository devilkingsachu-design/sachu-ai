package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.os.BatteryManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.util.Log
import java.util.Locale

/**
 * Always-active charger plug-in & 100% full-battery voice alerts using a
 * pre-warmed reusable TextToSpeech engine configured with Sachu AI's saved
 * Sir/Ma'am voice & pitch from SharedPreferences("sachu_prefs").
 *
 * Registered dynamically in BOTH MainActivity and WakeWordService (and guarded
 * by shared companion state & lock so duplicate broadcasts never double-speak),
 * plus statically in AndroidManifest.xml as backup.
 */
class BatteryStatusReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "BatteryStatusReceiver"
        private const val PREFS_NAME = "sachu_prefs"
        private const val KEY_HONORIFIC = "honorific"
        private const val KEY_LEGACY_HONORIFIC = "user_honorific"
        private const val KEY_HAS_ANNOUNCED_FULL = "has_announced_full_charge"
        private const val POWER_ALERT_DEBOUNCE_MS = 4500L

        private val MALE_VOICE_HINTS = listOf(
            "en-in-x-end", "en-in-x-ene", "en-gb-x-gbb", "en-gb-x-gbd",
            "en-us-x-iom", "en-us-x-iol", "male", "man"
        )
        private val FEMALE_VOICE_HINTS = listOf(
            "en-in-x-ena", "en-in-x-enc", "en-gb-x-gba", "en-gb-x-gbc",
            "en-us-x-iog", "en-us-x-sfg", "female", "woman"
        )

        private val mainHandler = Handler(Looper.getMainLooper())
        private val stateLock = Any()

        @Volatile
        private var lastPluggedState: Boolean? = null

        @Volatile
        private var announcedFullThisCycle: Boolean = false

        @Volatile
        private var lastChargingSpeakMs: Long = 0L

        @Volatile
        private var lastFullChargeSpeakMs: Long = 0L

        @Volatile
        private var sharedTts: TextToSpeech? = null

        @Volatile
        private var sharedTtsReady: Boolean = false

        @Volatile
        private var sharedTtsInitializing: Boolean = false

        @Volatile
        private var pendingSpeakText: String? = null

        @Volatile
        private var pendingSpeakId: String = "sachu_battery"

        fun buildIntentFilter(): IntentFilter = IntentFilter().apply {
            addAction(Intent.ACTION_BATTERY_CHANGED)
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
        }

        private fun readHonorific(context: Context): String {
            return try {
                val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_HONORIFIC, null)
                    ?: prefs.getString(KEY_LEGACY_HONORIFIC, "Sir")
                    ?: "Sir"
                if (raw.contains("ma", ignoreCase = true)) "Ma'am" else "Sir"
            } catch (_: Exception) {
                "Sir"
            }
        }

        private fun readHasAnnouncedFull(context: Context): Boolean {
            if (announcedFullThisCycle) return true
            return try {
                val saved = context.applicationContext
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .getBoolean(KEY_HAS_ANNOUNCED_FULL, false)
                announcedFullThisCycle = saved
                saved
            } catch (_: Exception) {
                announcedFullThisCycle
            }
        }

        private fun setHasAnnouncedFull(context: Context, value: Boolean) {
            announcedFullThisCycle = value
            try {
                context.applicationContext
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(KEY_HAS_ANNOUNCED_FULL, value)
                    .apply()
            } catch (_: Exception) {
                // ignore
            }
        }

        private fun queryBatterySnapshot(context: Context): Pair<Int, Boolean> {
            return try {
                val sticky = context.applicationContext.registerReceiver(
                    null,
                    IntentFilter(Intent.ACTION_BATTERY_CHANGED)
                )
                val level = sticky?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
                val scale = sticky?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
                val plugged = sticky?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
                val pct = if (level >= 0 && scale > 0) (level * 100) / scale else -1
                pct to (plugged != 0)
            } catch (_: Exception) {
                -1 to false
            }
        }

        /**
         * Pre-warms a reusable TextToSpeech instance on app/service startup and
         * seeds initial `lastPluggedState` from the sticky battery broadcast.
         */
        fun warmUpTts(context: Context) {
            val appCtx = context.applicationContext
            synchronized(stateLock) {
                if (lastPluggedState == null) {
                    val (_, isCurrentlyPlugged) = queryBatterySnapshot(appCtx)
                    lastPluggedState = isCurrentlyPlugged
                    if (!isCurrentlyPlugged) {
                        setHasAnnouncedFull(appCtx, false)
                    }
                }
            }
            mainHandler.post {
                ensureTtsReady(appCtx)
            }
        }

        fun releaseTts() {
            mainHandler.post {
                pendingSpeakText = null
                sharedTtsReady = false
                sharedTtsInitializing = false
                try {
                    sharedTts?.stop()
                    sharedTts?.shutdown()
                } catch (_: Exception) {
                    // ignore
                }
                sharedTts = null
            }
        }

        private fun configureVoiceForHonorific(engine: TextToSpeech, appCtx: Context) {
            try {
                engine.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                if (AndroidBridge.isTamilTanglishMode(appCtx)) {
                    val tamilVoice = engine.voices.orEmpty().firstOrNull {
                        it.locale?.language.equals("ta", ignoreCase = true) &&
                            !it.isNetworkConnectionRequired &&
                            !it.name.lowercase(Locale.ROOT).contains("female") &&
                            !it.name.lowercase(Locale.ROOT).contains("woman")
                    } ?: engine.voices.orEmpty().firstOrNull {
                        it.locale?.language.equals("ta", ignoreCase = true)
                    }
                    if (tamilVoice != null) {
                        engine.voice = tamilVoice
                    } else {
                        val taLocale = Locale("ta", "IN")
                        val taRes = engine.isLanguageAvailable(taLocale)
                        engine.language = if (taRes >= TextToSpeech.LANG_AVAILABLE) taLocale else Locale.ENGLISH
                    }
                    engine.setPitch(0.85f)
                    engine.setSpeechRate(0.95f)
                    return
                }

                val honorific = readHonorific(appCtx)
                val isFemale = honorific == "Ma'am"
                val offlineEnglishVoices = engine.voices.orEmpty().filter {
                    it.locale?.language.equals("en", ignoreCase = true) &&
                        !it.isNetworkConnectionRequired
                }
                val hints = if (isFemale) FEMALE_VOICE_HINTS else MALE_VOICE_HINTS
                val chosenVoice = offlineEnglishVoices.firstOrNull { voice ->
                    val name = voice.name.lowercase(Locale.ROOT)
                    hints.any { name.contains(it) }
                }
                if (chosenVoice != null) {
                    engine.voice = chosenVoice
                } else {
                    val langRes = engine.isLanguageAvailable(Locale.UK)
                    engine.language = if (langRes >= TextToSpeech.LANG_AVAILABLE) Locale.UK else Locale.US
                }
                // Apply pitch & rate AFTER setting voice so engine doesn't override them
                engine.setPitch(if (isFemale) 1.08f else 0.72f)
                engine.setSpeechRate(if (isFemale) 1.00f else 0.92f)
            } catch (e: Exception) {
                Log.w(TAG, "Voice config warning: ${e.message}")
            }
        }

        private fun ensureTtsReady(appCtx: Context) {
            if (sharedTts != null && sharedTtsReady) return
            if (sharedTtsInitializing) return
            sharedTtsInitializing = true
            try {
                sharedTts = TextToSpeech(appCtx) { status ->
                    sharedTtsInitializing = false
                    val engine = sharedTts
                    if (status == TextToSpeech.SUCCESS && engine != null) {
                        sharedTtsReady = true
                        configureVoiceForHonorific(engine, appCtx)
                        val queued = pendingSpeakText
                        val queuedId = pendingSpeakId
                        pendingSpeakText = null
                        if (!queued.isNullOrBlank()) {
                            speakNow(appCtx, engine, queued, queuedId)
                        }
                    } else {
                        sharedTtsReady = false
                        Log.w(TAG, "Pre-warmed battery TTS failed init (status=$status)")
                    }
                }
            } catch (e: Exception) {
                sharedTtsInitializing = false
                Log.w(TAG, "Pre-warmed battery TTS create failed: ${e.message}")
            }
        }

        private fun speakNow(
            appCtx: Context,
            engine: TextToSpeech,
            message: String,
            utterancePrefix: String
        ) {
            try {
                configureVoiceForHonorific(engine, appCtx)
                val params = Bundle().apply {
                    putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                }
                val uttId = "${utterancePrefix}_${System.currentTimeMillis()}"
                engine.speak(message, TextToSpeech.QUEUE_FLUSH, params, uttId)
            } catch (e: Exception) {
                Log.w(TAG, "Battery TTS speak failed: ${e.message}")
            }
        }

        private fun speakWithPrewarmedTts(
            appCtx: Context,
            message: String,
            utterancePrefix: String
        ) {
            val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val elevenKey = prefs.getString(AndroidBridge.KEY_ELEVENLABS_API_KEY, "").orEmpty().trim()
            if (elevenKey.isNotEmpty() && AndroidBridge.checkNetworkAvailable(appCtx)) {
                AndroidBridge.speakOrSynthesizeWithSachuVoice(
                    context = appCtx,
                    text = message,
                    isCallRejection = false,
                    audioUsage = AudioAttributes.USAGE_ASSISTANCE_SONIFICATION
                )
                return
            }

            mainHandler.post {
                val engine = sharedTts
                if (engine != null && sharedTtsReady) {
                    speakNow(appCtx, engine, message, utterancePrefix)
                } else {
                    pendingSpeakText = message
                    pendingSpeakId = utterancePrefix
                    ensureTtsReady(appCtx)
                }
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val appCtx = context.applicationContext

        when (action) {
            Intent.ACTION_BATTERY_CHANGED -> {
                val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
                if (level < 0 || scale <= 0) return
                val pct = (level * 100) / scale
                val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
                val isPlugged = plugged != 0
                val isFull = status == BatteryManager.BATTERY_STATUS_FULL || pct >= 100

                var speakCharging = false
                var speakFull = false

                synchronized(stateLock) {
                    val prevPlugged = lastPluggedState
                    lastPluggedState = isPlugged

                    if (!isPlugged) {
                        if (readHasAnnouncedFull(appCtx)) {
                            setHasAnnouncedFull(appCtx, false)
                        }
                        return
                    }

                    val now = System.currentTimeMillis()
                    if (prevPlugged == false && isPlugged) {
                        if (now - lastChargingSpeakMs >= POWER_ALERT_DEBOUNCE_MS) {
                            lastChargingSpeakMs = now
                            speakCharging = true
                        }
                    } else if (isFull && !readHasAnnouncedFull(appCtx)) {
                        if (now - lastFullChargeSpeakMs >= POWER_ALERT_DEBOUNCE_MS) {
                            lastFullChargeSpeakMs = now
                            setHasAnnouncedFull(appCtx, true)
                            speakFull = true
                        }
                    }
                }

                if (!AndroidBridge.isMasterPowerOn(appCtx)) return
                val honorific = readHonorific(appCtx)
                val isTanglish = AndroidBridge.isTamilTanglishMode(appCtx)

                if (speakCharging) {
                    val message = if (isTanglish) {
                        "$honorific, உங்க mobile இப்போ charge ஆகுது $honorific. Right now battery $pct percent இருக்கு."
                    } else {
                        "Mobile is charging, $honorific. Right now it is $pct percent."
                    }
                    Log.i(TAG, "Charger transition (false -> true): $message")
                    speakWithPrewarmedTts(appCtx, message, "sachu_battery_charging")
                } else if (speakFull) {
                    val message = if (isTanglish) {
                        "$honorific, உங்க mobile charge full-ஆ இருக்கு, இப்போ charger-ஆ remove பண்ணுங்க $honorific."
                    } else {
                        "$honorific, plug out the charger, your battery is full."
                    }
                    Log.i(TAG, "Battery full ($pct%): $message")
                    speakWithPrewarmedTts(appCtx, message, "sachu_battery_full")
                }
            }

            Intent.ACTION_POWER_CONNECTED -> {
                var shouldSpeak = false
                synchronized(stateLock) {
                    val prev = lastPluggedState
                    lastPluggedState = true
                    val now = System.currentTimeMillis()
                    if (prev != true && now - lastChargingSpeakMs >= POWER_ALERT_DEBOUNCE_MS) {
                        lastChargingSpeakMs = now
                        shouldSpeak = true
                    }
                }
                if (!shouldSpeak || !AndroidBridge.isMasterPowerOn(appCtx)) return

                val honorific = readHonorific(appCtx)
                val isTanglish = AndroidBridge.isTamilTanglishMode(appCtx)
                val (pct, _) = queryBatterySnapshot(appCtx)
                val message = if (isTanglish) {
                    if (pct >= 0) {
                        "$honorific, உங்க mobile இப்போ charge ஆகுது $honorific. Right now battery $pct percent இருக்கு."
                    } else {
                        "$honorific, உங்க mobile இப்போ charge ஆகுது $honorific."
                    }
                } else {
                    if (pct >= 0) {
                        "Mobile is charging, $honorific. Right now it is $pct percent."
                    } else {
                        "Mobile is charging, $honorific."
                    }
                }
                Log.i(TAG, "ACTION_POWER_CONNECTED alert: $message")
                speakWithPrewarmedTts(appCtx, message, "sachu_battery_charging")
            }

            Intent.ACTION_POWER_DISCONNECTED -> {
                synchronized(stateLock) {
                    lastPluggedState = false
                    setHasAnnouncedFull(appCtx, false)
                }
                Log.i(TAG, "Charger disconnected — reset announcedFullThisCycle & lastPluggedState.")
            }
        }
    }
}
