package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import java.util.Locale

/**
 * Announces charger plug-in (with exact battery percentage) and once-per-cycle
 * 100% full-battery voice alerts using Sachu AI's configured Sir/Ma'am voice.
 *
 * Registered both statically in AndroidManifest.xml (ACTION_POWER_CONNECTED /
 * ACTION_POWER_DISCONNECTED) and dynamically inside WakeWordService and
 * FloatingHologramService (ACTION_BATTERY_CHANGED) so alerts work even when
 * the main activity is closed.
 */
class BatteryStatusReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "BatteryStatusReceiver"
        private const val PREFS_NAME = "sachu_prefs"
        private const val KEY_HONORIFIC = "honorific"
        private const val KEY_LEGACY_HONORIFIC = "user_honorific"
        private const val KEY_HAS_ANNOUNCED_FULL = "has_announced_full_charge"
        private const val POWER_CONNECTED_DEBOUNCE_MS = 4500L
        private const val TTS_SAFETY_RELEASE_MS = 9000L

        private val MALE_VOICE_HINTS = listOf(
            "en-in-x-end", "en-in-x-ene", "en-gb-x-gbb", "en-gb-x-gbd",
            "en-us-x-iom", "en-us-x-iol", "male", "man"
        )
        private val FEMALE_VOICE_HINTS = listOf(
            "en-in-x-ena", "en-in-x-enc", "en-gb-x-gba", "en-gb-x-gbc",
            "en-us-x-iog", "en-us-x-sfg", "female", "woman"
        )

        @Volatile
        private var hasAnnouncedFullCharge: Boolean = false

        @Volatile
        private var lastPowerConnectedSpeakMs: Long = 0L

        @Volatile
        private var lastFullChargeSpeakMs: Long = 0L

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
            if (hasAnnouncedFullCharge) return true
            return try {
                val saved = context.applicationContext
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .getBoolean(KEY_HAS_ANNOUNCED_FULL, false)
                hasAnnouncedFullCharge = saved
                saved
            } catch (_: Exception) {
                hasAnnouncedFullCharge
            }
        }

        private fun setHasAnnouncedFull(context: Context, value: Boolean) {
            hasAnnouncedFullCharge = value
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

        private fun queryBatteryPercentage(context: Context): Int {
            return try {
                val sticky = context.applicationContext.registerReceiver(
                    null,
                    IntentFilter(Intent.ACTION_BATTERY_CHANGED)
                )
                val level = sticky?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
                val scale = sticky?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
                if (level >= 0 && scale > 0) (level * 100) / scale else -1
            } catch (_: Exception) {
                -1
            }
        }

        fun buildIntentFilter(): IntentFilter = IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
            addAction(Intent.ACTION_BATTERY_CHANGED)
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val appCtx = context.applicationContext

        when (action) {
            Intent.ACTION_POWER_CONNECTED -> {
                val now = System.currentTimeMillis()
                if (now - lastPowerConnectedSpeakMs < POWER_CONNECTED_DEBOUNCE_MS) return
                lastPowerConnectedSpeakMs = now
                if (!AndroidBridge.isMasterPowerOn(appCtx)) return

                val honorific = readHonorific(appCtx)
                val percentage = queryBatteryPercentage(appCtx)
                val message = if (percentage >= 0) {
                    "Mobile is charging, $honorific. Right now it is $percentage percent."
                } else {
                    "Mobile is charging, $honorific."
                }
                Log.i(TAG, "Charger plugged in — speaking alert: $message")
                speakWithConfiguredVoice(appCtx, message, "sachu_battery_charging")
            }

            Intent.ACTION_POWER_DISCONNECTED -> {
                setHasAnnouncedFull(appCtx, false)
                Log.i(TAG, "Charger disconnected — reset hasAnnouncedFullCharge.")
            }

            Intent.ACTION_BATTERY_CHANGED -> {
                val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
                if (level < 0 || scale <= 0) return
                val percentage = (level * 100) / scale
                val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
                val isPluggedIn = plugged != 0
                val isFull = status == BatteryManager.BATTERY_STATUS_FULL || percentage >= 100

                if (!isPluggedIn) {
                    if (readHasAnnouncedFull(appCtx)) {
                        setHasAnnouncedFull(appCtx, false)
                    }
                    return
                }

                if (isFull && !readHasAnnouncedFull(appCtx)) {
                    val now = System.currentTimeMillis()
                    if (now - lastFullChargeSpeakMs < POWER_CONNECTED_DEBOUNCE_MS) return
                    lastFullChargeSpeakMs = now
                    setHasAnnouncedFull(appCtx, true)
                    if (!AndroidBridge.isMasterPowerOn(appCtx)) return

                    val honorific = readHonorific(appCtx)
                    val message = "$honorific, plug out the charger, your battery is full."
                    Log.i(TAG, "Battery full ($percentage%) — speaking alert once per cycle: $message")
                    speakWithConfiguredVoice(appCtx, message, "sachu_battery_full")
                }
            }
        }
    }

    private fun speakWithConfiguredVoice(
        appContext: Context,
        message: String,
        utterancePrefix: String
    ) {
        val pendingResult = try {
            goAsync()
        } catch (_: Exception) {
            null
        }
        val mainHandler = Handler(Looper.getMainLooper())
        val finished = java.util.concurrent.atomic.AtomicBoolean(false)
        var ttsRef: TextToSpeech? = null

        fun cleanup() {
            if (!finished.compareAndSet(false, true)) return
            mainHandler.post {
                try {
                    ttsRef?.stop()
                    ttsRef?.shutdown()
                } catch (_: Exception) {
                    // ignore
                }
                ttsRef = null
                try {
                    pendingResult?.finish()
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        val safetyTimeout = Runnable { cleanup() }
        mainHandler.postDelayed(safetyTimeout, TTS_SAFETY_RELEASE_MS)

        mainHandler.post {
            try {
                val honorific = readHonorific(appContext)
                val isFemale = honorific == "Ma'am"
                val engine = TextToSpeech(appContext) { status ->
                    val tts = ttsRef
                    if (status != TextToSpeech.SUCCESS || tts == null) {
                        mainHandler.removeCallbacks(safetyTimeout)
                        cleanup()
                        return@TextToSpeech
                    }
                    try {
                        tts.setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build()
                        )
                        val offlineEnglishVoices = tts.voices.orEmpty().filter {
                            it.locale?.language.equals("en", ignoreCase = true) &&
                                !it.isNetworkConnectionRequired
                        }
                        val hints = if (isFemale) FEMALE_VOICE_HINTS else MALE_VOICE_HINTS
                        val chosenVoice = offlineEnglishVoices.firstOrNull { voice ->
                            val name = voice.name.lowercase(Locale.ROOT)
                            hints.any { name.contains(it) }
                        }
                        if (chosenVoice != null) {
                            tts.voice = chosenVoice
                        } else {
                            val langRes = tts.isLanguageAvailable(Locale.UK)
                            tts.language = if (langRes >= TextToSpeech.LANG_AVAILABLE) Locale.UK else Locale.US
                        }
                        // Set pitch & speechRate AFTER selecting tts.voice so Android does not reset them
                        tts.setPitch(if (isFemale) 1.08f else 0.72f)
                        tts.setSpeechRate(if (isFemale) 1.00f else 0.92f)

                        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {}
                            override fun onDone(utteranceId: String?) {
                                mainHandler.removeCallbacks(safetyTimeout)
                                cleanup()
                            }

                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                mainHandler.removeCallbacks(safetyTimeout)
                                cleanup()
                            }
                        })
                        val params = Bundle().apply {
                            putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                        }
                        val uttId = "${utterancePrefix}_${System.currentTimeMillis()}"
                        val res = tts.speak(message, TextToSpeech.QUEUE_FLUSH, params, uttId)
                        if (res == TextToSpeech.ERROR) {
                            mainHandler.removeCallbacks(safetyTimeout)
                            cleanup()
                        }
                    } catch (e: Exception) {
                        Log.w(TAG, "Battery TTS speak failed: ${e.message}")
                        mainHandler.removeCallbacks(safetyTimeout)
                        cleanup()
                    }
                }
                ttsRef = engine
            } catch (e: Exception) {
                Log.w(TAG, "Battery TTS init failed: ${e.message}")
                mainHandler.removeCallbacks(safetyTimeout)
                cleanup()
            }
        }
    }
}
