package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import android.util.Log
import java.util.Locale

/**
 * BroadcastReceiver triggered when the user taps "AI Reject & Reply" on the heads-up incoming call notification.
 * Delegates call rejection and smart WhatsApp/SMS reply execution to AndroidBridge.
 */
class CallRejectActionReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "CallRejectAction"
        const val PREFS_NAME = "sachu_prefs"
        const val KEY_HONORIFIC = "honorific"
        const val TRAILING_SILENCE_PADDING = " ... "
        const val REJECT_MESSAGE_SIR =
            "Greetings, this is Sachu AI, Sir's personal AI assistant. He has stepped away from his phone right now, so I have declined the call on his behalf. Please reply here and I will pass your message along right away."
        const val REJECT_MESSAGE_MAAM =
            "Greetings, this is Sachu AI, Ma'am's personal AI assistant. She has stepped away from her phone right now, so I have declined the call on her behalf. Please reply here and I will pass your message along right away."

        @Volatile
        private var lastActionAtMs: Long = 0L
        private const val ACTION_DEBOUNCE_MS = 10_000L
        private val actionDebounceLock = Any()

        fun getSavedHonorific(context: Context): String {
            return try {
                val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val raw = (
                    prefs.getString(KEY_HONORIFIC, null)
                        ?: prefs.getString(AndroidBridge.KEY_USER_HONORIFIC, "Sir")
                    ).orEmpty().trim().lowercase(Locale.ROOT)
                if (raw == "ma'am" || raw == "maam" || raw == "madam") "Ma'am" else "Sir"
            } catch (_: Exception) {
                "Sir"
            }
        }

        /**
         * Selects Sachu AI's configured offline English Sir (deep male) or Ma'am (female) voice
         * and applies pitch & speechRate strictly AFTER assigning tts.voice (never resetting tts.language afterward).
         */
        fun applySachuVoiceProfile(context: Context, tts: TextToSpeech): String {
            val honorific = getSavedHonorific(context)
            val isFemale = honorific == "Ma'am"
            try {
                val offlineEnglish = tts.voices.orEmpty().filter { v ->
                    v.locale?.language.equals("en", ignoreCase = true) &&
                        !v.isNetworkConnectionRequired
                }
                val candidateIds = if (isFemale) {
                    listOf("en-in-x-ena", "en-in-x-enc", "en-gb-x-gba", "en-gb-x-gbc", "en-us-x-iog", "female")
                } else {
                    listOf("en-in-x-end", "en-in-x-ene", "en-gb-x-gbb", "en-gb-x-gbd", "en-us-x-iom", "en-us-x-iol", "male")
                }
                val excluded = if (isFemale) listOf("male") else listOf("female", "woman")

                var chosenVoice: Voice? = null
                for (token in candidateIds) {
                    val match = offlineEnglish.firstOrNull { v ->
                        val name = v.name.lowercase(Locale.ROOT)
                        name.contains(token) && excluded.none { name.contains(it) }
                    }
                    if (match != null) {
                        chosenVoice = match
                        break
                    }
                }
                if (chosenVoice != null) {
                    tts.voice = chosenVoice
                    Log.i(TAG, "Selected offline $honorific voice: ${chosenVoice.name}")
                } else {
                    tts.language = Locale.ENGLISH
                    Log.w(TAG, "No matching offline $honorific voice found; fell back to Locale.ENGLISH")
                }
            } catch (e: Exception) {
                Log.w(TAG, "Voice selection failed: ${e.message}")
            }

            // Always apply pitch & speechRate strictly AFTER tts.voice / tts.language
            if (isFemale) {
                tts.setPitch(1.08f)
                tts.setSpeechRate(1.00f)
            } else {
                tts.setPitch(0.72f)
                tts.setSpeechRate(0.92f)
            }
            return honorific
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (!AndroidBridge.isMasterPowerOn(context)) return
        if (intent?.action != IncomingCallReceiver.ACTION_REJECT_AND_REPLY) return

        val shouldProceed = synchronized(actionDebounceLock) {
            val now = android.os.SystemClock.elapsedRealtime()
            if (lastActionAtMs != 0L && (now - lastActionAtMs) in 0 until ACTION_DEBOUNCE_MS) {
                false
            } else {
                lastActionAtMs = now
                true
            }
        }
        if (!shouldProceed) {
            Log.i(TAG, "Debounced duplicate AI Reject & Reply broadcast within 10s window.")
            return
        }

        val callerNumber = intent.getStringExtra(IncomingCallReceiver.EXTRA_CALLER_NUMBER).orEmpty().trim()
        val callerName = intent.getStringExtra(IncomingCallReceiver.EXTRA_CALLER_NAME).orEmpty().trim()

        Log.i(TAG, "Executing AI Reject & Reply for incoming call from $callerName ($callerNumber)")

        // Dismiss the incoming call notification
        try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            manager?.cancel(IncomingCallReceiver.NOTIFICATION_ID)
        } catch (_: Exception) {
        }

        // Delegate to AndroidBridge helper method (pause call-colliding listeners safely first)
        AndroidBridge.suspendAudioForPhoneCall(context.applicationContext)
        AndroidBridge.executeAiRejectAndReply(context.applicationContext, callerNumber, callerName)
    }
}
