package com.sachu.assistant

import android.Manifest
import android.animation.ValueAnimator
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import kotlin.math.cos
import kotlin.math.sin

/**
 * Persistent Android Foreground Service owning:
 * 1. Subtle, low-opacity (`alpha = 0.52f`), touch-passthrough (`56dp x 56dp`) silver-cyan
 *    wireframe mini-hologram orb positioned at the top-right status edge (`x=10dp, y=36dp`).
 * 2. Active external-app voice automation state machine (`SCANNING`, `LISTENING`, `SPEAKING`,
 *    `AWAITING_CONFIRM`).
 * 3. Native `TextToSpeech` (honoring the active Sir/Ma'am voice) paired with a continuous
 *    hands-free `SpeechRecognizer` loop that pauses during speech and resumes 400ms after `onDone`.
 */
class FloatingHologramService : Service(), TextToSpeech.OnInitListener {

    enum class OverlayState {
        SCANNING,
        LISTENING,
        SPEAKING,
        AWAITING_CONFIRM,
        AWAITING_VOICE_GRANT
    }

    companion object {
        const val ACTION_SHOW = "com.sachu.assistant.action.SHOW_HOLOGRAM"
        const val ACTION_UPDATE_STATE = "com.sachu.assistant.action.UPDATE_HOLOGRAM_STATE"
        const val ACTION_UPDATE_CAPTION = "com.sachu.assistant.action.UPDATE_HOLOGRAM_CAPTION"
        const val ACTION_SPEAK = "com.sachu.assistant.action.SPEAK_HOLOGRAM"
        const val ACTION_START_LISTENING = "com.sachu.assistant.action.START_HOLOGRAM_LISTENING"
        const val ACTION_HIDE = "com.sachu.assistant.action.HIDE_HOLOGRAM"
        const val ACTION_START_EARPIECE_CALL = "com.sachu.assistant.action.START_EARPIECE_CALL"
        const val ACTION_STOP_EARPIECE_CALL = "com.sachu.assistant.action.STOP_EARPIECE_CALL"
        const val ACTION_SET_EARPIECE_SPEAKER = "com.sachu.assistant.action.SET_EARPIECE_SPEAKER"

        const val EXTRA_CAPTION = "extra_caption"
        const val EXTRA_STATE = "extra_state"
        const val EXTRA_SPEAK_TEXT = "extra_speak_text"
        const val EXTRA_LISTEN_AFTER = "extra_listen_after"
        const val EXTRA_ANALYZE_SCREEN = "EXTRA_ANALYZE_SCREEN"
        const val EXTRA_EARPIECE_CALL_MODE = "EARPIECE_CALL_MODE"
        const val EXTRA_SPEAKER_ON = "extra_speaker_on"

        const val CAPTION_SCANNING = "SACHU SCANNING"
        const val CAPTION_LISTENING = "LISTENING"
        const val CAPTION_SPEAKING = "SPEAKING"
        const val CAPTION_AWAITING_CONFIRM = "AWAITING CONFIRM"
        const val CAPTION_EARPIECE_CALL = "SECURE VOICE LINK"

        private const val TAG = "FloatingHologram"
        private const val NOTIFICATION_CHANNEL_ID = "sachu_hologram_copilot"
        private const val NOTIFICATION_ID = 4407
        private const val TARGET_ALPHA = 0.52f
        private const val RESUME_LISTENING_DELAY_MS = 400L
        private const val EARPIECE_RESUME_LISTENING_DELAY_MS = 350L
        private const val EARPIECE_GEMINI_MODEL = "gemini-3.5-flash-lite"

        private val MALE_VOICE_HINTS = listOf(
            "en-in-x-end", "en-in-x-ene", "en-gb-x-gbb", "en-gb-x-gbd",
            "en-us-x-iom", "en-us-x-iol", "male", "man"
        )
        private val FEMALE_VOICE_HINTS = listOf(
            "en-in-x-ena", "en-in-x-enc", "en-gb-x-gba", "en-gb-x-gbc",
            "en-us-x-iog", "en-us-x-sfg", "female", "woman"
        )

        @Volatile
        var isShowing: Boolean = false
            private set

        @Volatile
        var isEarpieceCallActive: Boolean = false
            private set

        @Volatile
        var currentState: OverlayState = OverlayState.SCANNING
            private set

        @Volatile
        var instance: FloatingHologramService? = null
            private set

        fun canDrawOverlays(context: Context): Boolean {
            return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
        }

        private fun startForegroundCompat(context: Context, intent: Intent) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
                try {
                    context.startService(intent)
                } catch (_: Exception) {
                    // Ignore restricted background starts
                }
            }
        }

        fun show(
            context: Context,
            caption: String = CAPTION_SCANNING,
            state: OverlayState = OverlayState.SCANNING,
            listenContinuously: Boolean = true
        ) {
            val intent = Intent(context, FloatingHologramService::class.java).apply {
                action = ACTION_SHOW
                putExtra(EXTRA_CAPTION, caption)
                putExtra(EXTRA_STATE, state.name)
                putExtra(EXTRA_LISTEN_AFTER, listenContinuously)
            }
            startForegroundCompat(context, intent)
        }

        fun updateCaption(context: Context, caption: String) {
            val inferred = when {
                caption.contains("CONFIRM", ignoreCase = true) -> OverlayState.AWAITING_CONFIRM
                caption.contains("LISTEN", ignoreCase = true) -> OverlayState.LISTENING
                caption.contains("SPEAK", ignoreCase = true) -> OverlayState.SPEAKING
                else -> OverlayState.SCANNING
            }
            updateState(context, inferred, caption)
        }

        fun updateState(
            context: Context,
            state: OverlayState,
            statusText: String = state.name
        ) {
            currentState = state
            if (!isShowing && instance == null) return
            val intent = Intent(context, FloatingHologramService::class.java).apply {
                action = ACTION_UPDATE_STATE
                putExtra(EXTRA_STATE, state.name)
                putExtra(EXTRA_CAPTION, statusText)
            }
            startForegroundCompat(context, intent)
        }

        fun speakAndListen(
            context: Context,
            text: String,
            listenAfter: Boolean = true
        ) {
            val intent = Intent(context, FloatingHologramService::class.java).apply {
                action = ACTION_SPEAK
                putExtra(EXTRA_SPEAK_TEXT, text)
                putExtra(EXTRA_LISTEN_AFTER, listenAfter)
            }
            startForegroundCompat(context, intent)
        }

        fun startContinuousListening(context: Context) {
            val intent = Intent(context, FloatingHologramService::class.java).apply {
                action = ACTION_START_LISTENING
            }
            startForegroundCompat(context, intent)
        }

        fun startEarpieceCall(context: Context) {
            val intent = Intent(context.applicationContext, FloatingHologramService::class.java).apply {
                action = ACTION_START_EARPIECE_CALL
                putExtra(EXTRA_EARPIECE_CALL_MODE, true)
                putExtra(EXTRA_LISTEN_AFTER, true)
            }
            startForegroundCompat(context.applicationContext, intent)
        }

        fun stopEarpieceCall(context: Context, playTone: Boolean = false) {
            val inst = instance
            if (inst != null && (inst.earpieceCallMode || isEarpieceCallActive)) {
                inst.mainHandler.post {
                    inst.endEarpieceCallInternal(playTone = playTone)
                }
                return
            }
            isEarpieceCallActive = false
            try {
                val am = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                if (am != null) {
                    @Suppress("DEPRECATION")
                    am.isSpeakerphoneOn = false
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        try {
                            am.clearCommunicationDevice()
                        } catch (_: Exception) {
                        }
                    }
                    am.mode = AudioManager.MODE_NORMAL
                }
            } catch (_: Exception) {
            }
        }

        fun setEarpieceSpeakerphone(context: Context, speakerOn: Boolean) {
            val inst = instance
            if (inst != null && inst.earpieceCallMode) {
                inst.mainHandler.post {
                    inst.earpieceSpeakerphoneOn = speakerOn
                    inst.applyEarpieceAudioMode(true, speakerOn)
                }
                return
            }
            if (!isEarpieceCallActive) return
            val intent = Intent(context.applicationContext, FloatingHologramService::class.java).apply {
                action = ACTION_SET_EARPIECE_SPEAKER
                putExtra(EXTRA_SPEAKER_ON, speakerOn)
            }
            startForegroundCompat(context.applicationContext, intent)
        }

        fun hide(context: Context) {
            val inst = instance
            if (inst != null) {
                inst.mainHandler.post {
                    inst.stopAllAndFinish()
                }
            }
            try {
                context.stopService(Intent(context, FloatingHologramService::class.java))
            } catch (_: Exception) {
                // Ignore if already stopped
            }
            isShowing = false
            isEarpieceCallActive = false
        }
    }

    private var windowManager: WindowManager? = null
    private var hologramView: MiniHologramView? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var dismissRunnable: Runnable? = null
    private var idleDismissRunnable: Runnable? = null

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var cachedMaleVoice: Voice? = null
    private var cachedFemaleVoice: Voice? = null
    private var pendingSpeakText: String? = null
    private var pendingListenAfterSpeak = true

    private var speechRecognizer: SpeechRecognizer? = null
    private var continuousListeningEnabled = false
    private var recognizerActive = false
    private var ttsSpeaking = false
    private var currentStatusLabel = CAPTION_SCANNING
    private var wasWakeWordPaused = false
    private var earpieceCallMode = false
    private var earpieceSpeakerphoneOn = false
    private var earpieceGreetingDelivered = false
    private var earpieceEndAfterSpeak = false
    private var earpieceAiThinking = false
    private var earpieceResumeRunnable: Runnable? = null
    private val batteryStatusReceiver = BatteryStatusReceiver()
    private var batteryStatusReceiverRegistered = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        createNotificationChannel()
        tts = TextToSpeech(applicationContext, this)
        try {
            val filter = BatteryStatusReceiver.buildIntentFilter()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(batteryStatusReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(batteryStatusReceiver, filter)
            }
            batteryStatusReceiverRegistered = true
        } catch (e: Exception) {
            Log.w(TAG, "Failed to register BatteryStatusReceiver: ${e.message}")
        }
    }

    override fun onInit(status: Int) {
        if (status != TextToSpeech.SUCCESS) {
            ttsReady = false
            return
        }
        ttsReady = true
        tts?.let { engine ->
            try {
                applyTtsAudioAttributes(engine)
                val voices = engine.voices.orEmpty().filter {
                    it.locale?.language.equals("en", ignoreCase = true) &&
                        !it.isNetworkConnectionRequired
                }
                cachedMaleVoice = voices.firstOrNull { v ->
                    val name = v.name.lowercase(Locale.ROOT)
                    MALE_VOICE_HINTS.any { name.contains(it) }
                }
                cachedFemaleVoice = voices.firstOrNull { v ->
                    val name = v.name.lowercase(Locale.ROOT)
                    FEMALE_VOICE_HINTS.any { name.contains(it) }
                }
                engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {
                        ttsSpeaking = true
                        mainHandler.post {
                            stopRecognizerInternal()
                            applyVisualState(OverlayState.SPEAKING, if (earpieceCallMode) "Earpiece Speaking" else "Speaking")
                        }
                    }

                    override fun onDone(utteranceId: String?) {
                        ttsSpeaking = false
                        mainHandler.post {
                            if (earpieceEndAfterSpeak) {
                                endEarpieceCallInternal(playTone = true)
                                return@post
                            }
                            val keepListening = continuousListeningEnabled &&
                                (earpieceCallMode || (AndroidBridge.isMasterPowerOn(this@FloatingHologramService) && isTaskActive()))
                            if (keepListening) {
                                val delayMs = if (earpieceCallMode) EARPIECE_RESUME_LISTENING_DELAY_MS else RESUME_LISTENING_DELAY_MS
                                applyVisualState(OverlayState.LISTENING, if (earpieceCallMode) "Earpiece Listening" else "Listening")
                                scheduleEarpieceResume(delayMs)
                            } else {
                                stopAllAndFinish()
                            }
                        }
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        ttsSpeaking = false
                        mainHandler.post {
                            if (earpieceEndAfterSpeak) {
                                endEarpieceCallInternal(playTone = true)
                                return@post
                            }
                            val keepListening = continuousListeningEnabled &&
                                (earpieceCallMode || (AndroidBridge.isMasterPowerOn(this@FloatingHologramService) && isTaskActive()))
                            if (keepListening) {
                                val delayMs = if (earpieceCallMode) EARPIECE_RESUME_LISTENING_DELAY_MS else RESUME_LISTENING_DELAY_MS
                                scheduleEarpieceResume(delayMs)
                            } else {
                                stopAllAndFinish()
                            }
                        }
                    }
                })
            } catch (_: Exception) {
                // ignore TTS voice setup errors
            }
        }

        val queued = pendingSpeakText
        val queuedListen = pendingListenAfterSpeak
        pendingSpeakText = null
        if (!queued.isNullOrBlank()) {
            speakInternal(queued, queuedListen)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val isEarpieceIntent = intent?.action == ACTION_START_EARPIECE_CALL ||
            intent?.getBooleanExtra(EXTRA_EARPIECE_CALL_MODE, false) == true
        val isStopEarpieceIntent = intent?.action == ACTION_STOP_EARPIECE_CALL

        if (isStopEarpieceIntent) {
            ensureForegroundStarted()
            endEarpieceCallInternal(playTone = true)
            return START_NOT_STICKY
        }

        if (isEarpieceIntent) {
            earpieceCallMode = true
            isEarpieceCallActive = true
            currentStatusLabel = CAPTION_EARPIECE_CALL
            ensureForegroundStarted()
            beginEarpieceCallInternal()
            return START_STICKY
        }

        if (intent?.action == ACTION_SET_EARPIECE_SPEAKER) {
            ensureForegroundStarted()
            if (earpieceCallMode) {
                earpieceSpeakerphoneOn = intent.getBooleanExtra(EXTRA_SPEAKER_ON, false)
                applyEarpieceAudioMode(true, earpieceSpeakerphoneOn)
            }
            return START_STICKY
        }

        ensureForegroundStarted()

        if (!earpieceCallMode && !AndroidBridge.isMasterPowerOn(this)) {
            stopAllAndFinish()
            return START_NOT_STICKY
        }

        when (intent?.action) {
            ACTION_HIDE -> {
                stopAllAndFinish()
            }
            ACTION_UPDATE_STATE, ACTION_UPDATE_CAPTION -> {
                val stateName = intent.getStringExtra(EXTRA_STATE).orEmpty()
                val nextState = OverlayState.entries.firstOrNull { it.name == stateName } ?: OverlayState.SCANNING
                val caption = intent.getStringExtra(EXTRA_CAPTION).orEmpty().ifBlank { currentStatusLabel }
                if (canDrawOverlays(this) && hologramView == null) {
                    showOverlayWindow(nextState, caption)
                } else {
                    applyVisualState(nextState, caption)
                }
            }
            ACTION_SPEAK -> {
                val text = intent.getStringExtra(EXTRA_SPEAK_TEXT).orEmpty().trim()
                val listenAfter = intent.getBooleanExtra(EXTRA_LISTEN_AFTER, true)
                continuousListeningEnabled = listenAfter
                if (canDrawOverlays(this) && hologramView == null) {
                    showOverlayWindow(OverlayState.SPEAKING, "Speaking")
                }
                if (text.isNotEmpty()) {
                    speakInternal(text, listenAfter)
                }
            }
            ACTION_START_LISTENING -> {
                continuousListeningEnabled = true
                if (canDrawOverlays(this) && hologramView == null) {
                    showOverlayWindow(OverlayState.LISTENING, "Listening")
                } else {
                    applyVisualState(OverlayState.LISTENING, "Listening")
                }
                if (!ttsSpeaking) {
                    mainHandler.post { startRecognizerInternal() }
                }
            }
            else -> {
                val stateName = intent?.getStringExtra(EXTRA_STATE).orEmpty()
                val initialState = OverlayState.entries.firstOrNull { it.name == stateName } ?: OverlayState.SCANNING
                val caption = intent?.getStringExtra(EXTRA_CAPTION).orEmpty().ifBlank { CAPTION_SCANNING }
                val listen = intent?.getBooleanExtra(EXTRA_LISTEN_AFTER, true) ?: true
                continuousListeningEnabled = listen
                if (canDrawOverlays(this)) {
                    showOverlayWindow(initialState, caption)
                }
                if (listen && !ttsSpeaking && initialState == OverlayState.LISTENING) {
                    mainHandler.post { startRecognizerInternal() }
                }
            }
        }
        return START_STICKY
    }

    private fun applyTtsAudioAttributes(engine: TextToSpeech) {
        val usage = if (earpieceCallMode) {
            AudioAttributes.USAGE_VOICE_COMMUNICATION
        } else {
            AudioAttributes.USAGE_ASSISTANT
        }
        engine.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
        )
    }

    private fun applyEarpieceAudioMode(enabled: Boolean, speakerOn: Boolean = false) {
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (enabled) {
                audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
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
            } else {
                @Suppress("DEPRECATION")
                audioManager.isSpeakerphoneOn = false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try {
                        audioManager.clearCommunicationDevice()
                    } catch (_: Exception) {
                        // ignore
                    }
                }
                audioManager.mode = AudioManager.MODE_NORMAL
            }
            tts?.let { applyTtsAudioAttributes(it) }
        } catch (e: Exception) {
            Log.w(TAG, "applyEarpieceAudioMode($enabled, $speakerOn) failed: ${e.message}")
        }
    }

    private fun scheduleEarpieceResume(delayMs: Long) {
        earpieceResumeRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            earpieceResumeRunnable = null
            if (!continuousListeningEnabled || ttsSpeaking || earpieceAiThinking || earpieceEndAfterSpeak) return@Runnable
            if (earpieceCallMode || isTaskActive()) {
                startRecognizerInternal()
                if (!earpieceCallMode) {
                    scheduleIdleAutoDismiss(8000L)
                }
            } else {
                stopAllAndFinish()
            }
        }
        earpieceResumeRunnable = r
        mainHandler.postDelayed(r, delayMs)
    }

    private fun beginEarpieceCallInternal() {
        earpieceCallMode = true
        isEarpieceCallActive = true
        earpieceEndAfterSpeak = false
        earpieceAiThinking = false
        continuousListeningEnabled = true
        applyEarpieceAudioMode(true, earpieceSpeakerphoneOn)
        if (canDrawOverlays(this)) {
            showOverlayWindow(OverlayState.SPEAKING, CAPTION_EARPIECE_CALL)
        } else {
            applyVisualState(OverlayState.SPEAKING, CAPTION_EARPIECE_CALL)
        }
        if (!earpieceGreetingDelivered) {
            earpieceGreetingDelivered = true
            val honorific = AndroidBridge.getActiveHonorificLabel(this)
            val greeting = if (AndroidBridge.isTamilTanglishMode(this)) {
                "Hello $honorific, Sachu AI connect ஆயிடுச்சு. சொல்லுங்க, என்ன help வேணும்?"
            } else {
                "Hello, $honorific. Sachu AI secure voice link connected. How can I assist you?"
            }
            speakInternal(greeting, listenAfter = true)
        } else if (!ttsSpeaking && !recognizerActive && !earpieceAiThinking) {
            scheduleEarpieceResume(EARPIECE_RESUME_LISTENING_DELAY_MS)
        }
    }

    private fun endEarpieceCallInternal(playTone: Boolean) {
        val wasActive = earpieceCallMode || isEarpieceCallActive
        earpieceCallMode = false
        isEarpieceCallActive = false
        earpieceSpeakerphoneOn = false
        earpieceGreetingDelivered = false
        earpieceEndAfterSpeak = false
        earpieceAiThinking = false
        continuousListeningEnabled = false
        earpieceResumeRunnable?.let { mainHandler.removeCallbacks(it) }
        earpieceResumeRunnable = null
        if (playTone && wasActive) {
            Thread {
                var toneGen: ToneGenerator? = null
                try {
                    toneGen = ToneGenerator(AudioManager.STREAM_VOICE_CALL, 70)
                    toneGen.startTone(ToneGenerator.TONE_PROP_BEEP2, 160)
                    Thread.sleep(200L)
                } catch (_: Exception) {
                } finally {
                    try { toneGen?.release() } catch (_: Exception) {}
                }
            }.start()
        }
        applyEarpieceAudioMode(false, false)
        if (wasActive) {
            AndroidBridge.notifyEarpieceCallEndedFromService()
        }
        stopAllAndFinish()
    }

    private fun ensureForegroundStarted() {
        val notification = buildForegroundNotification(currentStatusLabel)
        val hasAudioPerm = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val type = if (hasAudioPerm) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                } else {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                }
                startForeground(NOTIFICATION_ID, notification, type)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasAudioPerm) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            try {
                startForeground(NOTIFICATION_ID, notification)
            } catch (_: Exception) {
                // Best-effort foreground promotion
            }
        }
    }

    private fun showOverlayWindow(state: OverlayState, statusText: String) {
        mainHandler.post {
            dismissRunnable?.let { mainHandler.removeCallbacks(it) }
            dismissRunnable = null
            currentState = state
            currentStatusLabel = statusText

            val a11y = SachuAccessibilityService.instance
            val topPkg = a11y?.safeRoot()?.packageName?.toString()
            if (topPkg != null && SachuAccessibilityService.isFinancialOrPaymentPackage(topPkg)) {
                stopAllAndFinish()
                return@post
            }

            val wm = windowManager ?: return@post
            val existing = hologramView
            if (existing != null) {
                existing.setState(state)
                existing.animate().cancel()
                existing.animate().alpha(TARGET_ALPHA).setDuration(180L).start()
                isShowing = true
                updateForegroundNotification()
                scheduleIdleAutoDismiss(8000L)
                return@post
            }

            val orbSize = dp(56)
            val orb = MiniHologramView(this).apply {
                setBackgroundColor(Color.TRANSPARENT)
                alpha = 0f
                isClickable = false
                isFocusable = false
                setState(state)
            }

            val windowType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }

            // 100% touch-passthrough subtle floating status indicator at top-right edge
            val params = WindowManager.LayoutParams(
                orbSize,
                orbSize,
                windowType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.END
                x = dp(10)
                y = dp(36)
            }

            try {
                wm.addView(orb, params)
                hologramView = orb
                isShowing = true
                orb.animate().alpha(TARGET_ALPHA).setDuration(260L).start()
                updateForegroundNotification()
                scheduleIdleAutoDismiss(8000L)
            } catch (_: Exception) {
                hologramView = null
                isShowing = false
            }
        }
    }

    private fun applyVisualState(state: OverlayState, statusText: String) {
        currentState = state
        currentStatusLabel = statusText
        mainHandler.post {
            hologramView?.setState(state)
            updateForegroundNotification()
        }
    }

    private fun speakInternal(text: String, listenAfter: Boolean) {
        val prefs = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
        val elevenKey = prefs.getString(AndroidBridge.KEY_ELEVENLABS_API_KEY, "").orEmpty().trim()
        if (elevenKey.isNotEmpty() && AndroidBridge.checkNetworkAvailable(this)) {
            mainHandler.post {
                stopRecognizerInternal()
                ttsSpeaking = true
                continuousListeningEnabled = listenAfter
                applyVisualState(OverlayState.SPEAKING, if (earpieceCallMode) "Earpiece Speaking" else "Speaking")
            }
            val usage = if (earpieceCallMode) {
                AudioAttributes.USAGE_VOICE_COMMUNICATION
            } else {
                AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY
            }
            AndroidBridge.speakOrSynthesizeWithSachuVoice(
                context = this,
                text = text,
                isCallRejection = false,
                audioUsage = usage
            ) {
                ttsSpeaking = false
                mainHandler.post {
                    if (earpieceEndAfterSpeak) {
                        endEarpieceCallInternal(playTone = true)
                        return@post
                    }
                    val keepListening = continuousListeningEnabled &&
                        (earpieceCallMode || (AndroidBridge.isMasterPowerOn(this@FloatingHologramService) && isTaskActive()))
                    if (keepListening) {
                        val delayMs = if (earpieceCallMode) EARPIECE_RESUME_LISTENING_DELAY_MS else RESUME_LISTENING_DELAY_MS
                        applyVisualState(OverlayState.LISTENING, if (earpieceCallMode) "Earpiece Listening" else "Listening")
                        scheduleEarpieceResume(delayMs)
                    } else {
                        stopAllAndFinish()
                    }
                }
            }
            return
        }

        mainHandler.post {
            stopRecognizerInternal()
            if (!ttsReady || tts == null) {
                pendingSpeakText = text
                pendingListenAfterSpeak = listenAfter
                return@post
            }
            val engine = tts ?: return@post
            try {
                applyTtsAudioAttributes(engine)
                val isTamil = AndroidBridge.isTamilTanglishMode(this) ||
                    Regex("[\\u0B80-\\u0BFF]").containsMatchIn(text)
                if (isTamil) {
                    val tamilVoice = engine.voices.orEmpty().firstOrNull {
                        it.locale?.language.equals("ta", ignoreCase = true) && !it.isNetworkConnectionRequired
                    }
                    if (tamilVoice != null) {
                        engine.voice = tamilVoice
                    } else {
                        engine.language = Locale("ta", "IN")
                    }
                    engine.setPitch(0.85f)
                    engine.setSpeechRate(0.95f)
                } else {
                    val isFemale = AndroidBridge.getActiveHonorificLabel(this) == "Ma'am"
                    val chosen = if (isFemale) cachedFemaleVoice else cachedMaleVoice
                    if (chosen != null) {
                        engine.voice = chosen
                    }
                    engine.setPitch(if (isFemale) 1.08f else 0.72f)
                    engine.setSpeechRate(if (isFemale) 1.00f else 0.92f)
                }
                ttsSpeaking = true
                continuousListeningEnabled = listenAfter
                applyVisualState(OverlayState.SPEAKING, if (earpieceCallMode) "Earpiece Speaking" else "Speaking")
                val params = Bundle().apply {
                    putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                    if (earpieceCallMode) {
                        putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_VOICE_CALL)
                    }
                }
                engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "sachu_holo_${System.currentTimeMillis()}")
            } catch (_: Exception) {
                ttsSpeaking = false
                if (listenAfter) {
                    val delayMs = if (earpieceCallMode) EARPIECE_RESUME_LISTENING_DELAY_MS else RESUME_LISTENING_DELAY_MS
                    scheduleEarpieceResume(delayMs)
                }
            }
        }
    }

    private fun startRecognizerInternal() {
        if (!continuousListeningEnabled || ttsSpeaking || earpieceAiThinking || earpieceEndAfterSpeak) return
        if (!earpieceCallMode && !AndroidBridge.isMasterPowerOn(this)) return
        if (ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) return
        if (recognizerActive) return

        // Pause WakeWordService cleanly so SpeechRecognizer gets exclusive microphone access
        if (!wasWakeWordPaused) {
            val prefs = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
            if (prefs.getBoolean("wake_word_enabled", false)) {
                wasWakeWordPaused = true
                WakeWordService.pauseForActiveMic(this)
            }
        }

        try {
            stopRecognizerInternal()
            val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            speechRecognizer = recognizer
            recognizerActive = true
            applyVisualState(OverlayState.LISTENING, if (earpieceCallMode) "Earpiece Listening" else "Listening")

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onPartialResults(partialResults: Bundle?) {}

                override fun onResults(results: Bundle?) {
                    recognizerActive = false
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    if (matches.isNotEmpty()) {
                        val consumed = handleVoiceCommandMatches(matches)
                        if (consumed) {
                            return
                        }
                    }
                    if (SachuNotificationListenerService.voiceReplyState ==
                        SachuNotificationListenerService.VoiceReplyState.AWAITING_VOICE_GRANT
                    ) {
                        return
                    }
                    if (continuousListeningEnabled && (earpieceCallMode || isTaskActive())) {
                        val delayMs = if (ttsSpeaking) 650L else EARPIECE_RESUME_LISTENING_DELAY_MS
                        scheduleNextContinuousCycle(delayMs = delayMs)
                        if (!earpieceCallMode) {
                            scheduleIdleAutoDismiss(8000L)
                        }
                    } else {
                        stopAllAndFinish()
                    }
                }

                override fun onError(error: Int) {
                    recognizerActive = false
                    if (SachuNotificationListenerService.voiceReplyState ==
                        SachuNotificationListenerService.VoiceReplyState.AWAITING_VOICE_GRANT
                    ) {
                        return
                    }
                    if (earpieceEndAfterSpeak) return
                    if (!earpieceCallMode && !isTaskActive()) {
                        stopAllAndFinish()
                        return
                    }
                    if (!continuousListeningEnabled || ttsSpeaking || earpieceAiThinking) return
                    val retryDelay = if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) 900L else 450L
                    scheduleNextContinuousCycle(retryDelay)
                    if (!earpieceCallMode) {
                        scheduleIdleAutoDismiss(8000L)
                    }
                }
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE,
                    if (AndroidBridge.isTamilTanglishMode(this@FloatingHologramService)) "ta-IN" else "en-IN"
                )
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 4)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1400L)
            }
            recognizer.startListening(intent)
        } catch (_: Exception) {
            recognizerActive = false
        }
    }

    private fun scheduleNextContinuousCycle(delayMs: Long) {
        if (!continuousListeningEnabled || ttsSpeaking) return
        mainHandler.postDelayed({
            if (continuousListeningEnabled && !ttsSpeaking && !recognizerActive) {
                startRecognizerInternal()
            }
        }, delayMs)
    }

    private fun stopRecognizerInternal() {
        recognizerActive = false
        try {
            speechRecognizer?.cancel()
            speechRecognizer?.destroy()
        } catch (_: Exception) {
            // ignore destroy race
        }
        speechRecognizer = null
    }

    private fun handleVoiceCommandMatches(candidates: List<String>): Boolean {
        if (candidates.isEmpty()) return false
        val combined = candidates.joinToString(" ")
            .lowercase(Locale.ROOT)
            .replace(Regex("[.,!?]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        if (combined.isEmpty()) return false

        // 0. Delegate headphone "reply yourself" / AWAITING_VOICE_GRANT ("granted" / "cancel")
        //    directly to SachuNotificationListenerService so it works identically across overlays.
        val notifListener = SachuNotificationListenerService.instance
        if (notifListener != null && notifListener.handleExternalVoiceCommand(candidates)) {
            continuousListeningEnabled = false
            stopRecognizerInternal()
            if (SachuNotificationListenerService.voiceReplyState ==
                SachuNotificationListenerService.VoiceReplyState.AWAITING_VOICE_GRANT
            ) {
                applyVisualState(OverlayState.AWAITING_VOICE_GRANT, "Reply Approval")
            } else {
                applyVisualState(OverlayState.SPEAKING, "Reply Approval")
                scheduleIdleAutoDismiss(4000L)
            }
            return true
        }

        val service = SachuAccessibilityService.instance
        val honorific = AndroidBridge.getActiveHonorificLabel(this)

        // 0b. Earpiece Call Mode disconnect phrases (only disconnects on explicit command)
        if (earpieceCallMode && Regex("\\b(end call|hang up|goodbye|bye sachu|disconnect call|cut the call)\\b").containsMatchIn(combined)) {
            continuousListeningEnabled = false
            earpieceEndAfterSpeak = true
            speakInternal("Goodbye, $honorific.", listenAfter = false)
            return true
        }

        // 1. Return to Sachu AI main app (keeps earpiece voice link alive if active)
        if (Regex("\\b(return to sachu|back to sachu|open sachu|bring back sachu|go to sachu)\\b").containsMatchIn(combined)) {
            val launchIntent = Intent(this, MainActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP
                )
            }
            try {
                startActivity(launchIntent)
            } catch (_: Exception) {
                // ignore
            }
            if (!earpieceCallMode) {
                continuousListeningEnabled = false
                service?.stopViewingAndCancel()
                stopAllAndFinish()
            } else {
                speakInternal("Returning to Sachu AI, $honorific.", listenAfter = true)
                return true
            }
            return false
        }

        // 2. Dismiss overlay / stop viewing
        if (!earpieceCallMode && Regex("\\b(close hologram|hide hologram|stop viewing|dismiss overlay|close overlay|stop scanning)\\b").containsMatchIn(combined)) {
            continuousListeningEnabled = false
            service?.stopViewingAndCancel()
            stopAllAndFinish()
            return false
        }

        // 2b. Earpiece Call Mode: open any app while staying connected on the mini-orb
        if (earpieceCallMode) {
            val primaryText = candidates.firstOrNull().orEmpty().trim()
            val openMatch = Regex("^(?:please\\s+)?(?:open|launch)\\s+(.+)$", RegexOption.IGNORE_CASE).find(primaryText)
            if (openMatch != null) {
                val appQuery = openMatch.groupValues[1].replace(Regex("[.,!?]+$"), "").trim()
                if (appQuery.isNotEmpty() && !appQuery.equals("sachu", ignoreCase = true)) {
                    val opened = tryOpenAppFromEarpiece(appQuery)
                    if (opened) {
                        speakInternal("Opening $appQuery, $honorific. I'm still on the line.", listenAfter = true)
                    } else {
                        speakInternal("I couldn't find $appQuery on your phone, $honorific.", listenAfter = true)
                    }
                    return true
                }
            }
        }

        // 3. Direct UI navigation commands while viewing any external app
        if (Regex("\\b(scroll down|page down|swipe down)\\b").containsMatchIn(combined)) {
            service?.scroll("down")
            return false
        }
        if (Regex("\\b(scroll up|page up|swipe up)\\b").containsMatchIn(combined)) {
            service?.scroll("up")
            return false
        }
        if (Regex("\\b(go back|navigate back|press back)\\b").containsMatchIn(combined)) {
            service?.performGlobalNavigation("back")
            return false
        }

        // 4. Explicit option selection ("select first one", "select second one", "third one")
        val ordinalIndex = when {
            Regex("\\b(first|1st)\\b").containsMatchIn(combined) -> 1
            Regex("\\b(second|2nd)\\b").containsMatchIn(combined) -> 2
            Regex("\\b(third|3rd)\\b").containsMatchIn(combined) -> 3
            Regex("\\b(fourth|4th)\\b").containsMatchIn(combined) -> 4
            else -> 0
        }
        if (ordinalIndex > 0 && Regex("\\b(select|choose|pick|book|take|open|click|one|option)\\b").containsMatchIn(combined)) {
            if (service?.isAwaitingTravelConfirmation() == true) {
                service.confirmPendingTravelBooking(ordinalIndex)
            } else if (service?.isAwaitingOrderConfirmation() == true) {
                service.confirmPendingOrder(ordinalIndex)
            } else {
                service?.clickNthOption(ordinalIndex)
            }
            return false
        }

        // 5. Confirm / proceed (travel booking or food/shopping order)
        if (Regex("\\b(yes|yeah|yep|confirm|confirmed|proceed|go ahead|book it|select it|place order|ok|okay)\\b").containsMatchIn(combined)) {
            when {
                service?.isAwaitingTravelConfirmation() == true -> service.confirmPendingTravelBooking(1)
                service?.isAwaitingOrderConfirmation() == true -> service.confirmPendingOrder()
                else -> service?.clickByText("Continue", confirmed = true)
            }
            return false
        }

        // 6. Cancel current external-app flow
        if (Regex("\\b(cancel|no|nope|abort|stop|don't|do not|never mind)\\b").containsMatchIn(combined)) {
            when {
                service?.isAwaitingTravelConfirmation() == true -> {
                    continuousListeningEnabled = false
                    service.cancelPendingTravelBooking()
                    stopAllAndFinish()
                }
                service?.isAwaitingOrderConfirmation() == true -> {
                    continuousListeningEnabled = false
                    service.cancelPendingOrder()
                    stopAllAndFinish()
                }
                else -> {
                    speakInternal("Standing by, $honorific.", listenAfter = true)
                    if (earpieceCallMode) return true
                }
            }
            return false
        }

        // 7. In active Earpiece Call Mode, answer any spoken question or follow-up directly via Gemini
        if (earpieceCallMode) {
            val userQuery = candidates.firstOrNull().orEmpty().trim()
            if (userQuery.length >= 2) {
                answerEarpieceQueryAsync(userQuery, honorific)
                return true
            }
        }
        return false
    }

    private fun tryOpenAppFromEarpiece(appQuery: String): Boolean {
        val a11y = SachuAccessibilityService.instance
        if (a11y != null) {
            val (ok, _, _) = a11y.resolveAndOpenApp(appQuery)
            if (ok) return true
        }
        val lower = appQuery.lowercase(Locale.ROOT)
        val knownPkg = when (lower) {
            "youtube", "yt" -> "com.google.android.youtube"
            "whatsapp" -> "com.whatsapp"
            "chrome", "browser" -> "com.android.chrome"
            "instagram" -> "com.instagram.android"
            "spotify" -> "com.spotify.music"
            "maps", "google maps" -> "com.google.android.apps.maps"
            "gmail", "mail" -> "com.google.android.gm"
            "settings" -> "com.android.settings"
            "telegram" -> "org.telegram.messenger"
            "camera" -> "com.android.camera2"
            else -> null
        }
        val targetPkg = knownPkg ?: try {
            val mainIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            packageManager.queryIntentActivities(mainIntent, 0).firstOrNull { info ->
                val label = info.loadLabel(packageManager).toString().lowercase(Locale.ROOT)
                label == lower || label.contains(lower)
            }?.activityInfo?.packageName
        } catch (_: Exception) {
            null
        }
        if (targetPkg.isNullOrBlank()) return false
        return try {
            val launch = packageManager.getLaunchIntentForPackage(targetPkg) ?: return false
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
            startActivity(launch)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun answerEarpieceQueryAsync(query: String, honorific: String) {
        if (earpieceAiThinking) return
        earpieceAiThinking = true
        stopRecognizerInternal()
        applyVisualState(OverlayState.SCANNING, "Thinking")
        val apiKey = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
            .getString(SachuNotificationListenerService.KEY_GEMINI_API_KEY, "")
            .orEmpty()
            .trim()
        Thread {
            val replyText = if (apiKey.isEmpty() || !AndroidBridge.checkNetworkAvailable(applicationContext)) {
                "I'm connected privately, $honorific, and ready to open apps or help once internet and your Gemini key are active."
            } else {
                try {
                    val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$EARPIECE_GEMINI_MODEL:generateContent?key=$apiKey")
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 4000
                        readTimeout = 6000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                    val isTanglish = AndroidBridge.isTamilTanglishMode(applicationContext)
                    val langPrompt = if (isTanglish) {
                        "Respond in natural everyday Chennai Tanglish (keep common English nouns like mobile, time, app, message, battery, Sir, Ma'am in English letters and Tamil verbs/connectors in Tamil script). "
                    } else {
                        ""
                    }
                    val prompt = "You are Sachu AI speaking privately through a phone earpiece to the user (address them as $honorific). ${langPrompt}Answer in 1 to 2 short natural plain-text sentences with no markdown or emojis. User said: $query"
                    val body = JSONObject().apply {
                        put("contents", JSONArray().apply {
                            put(JSONObject().apply {
                                put("parts", JSONArray().apply {
                                    put(JSONObject().apply { put("text", prompt) })
                                })
                            })
                        })
                        put("generationConfig", JSONObject().apply {
                            put("maxOutputTokens", 120)
                            put("temperature", 0.5)
                        })
                    }
                    conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    val raw = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                    conn.disconnect()
                    val json = JSONObject(raw)
                    val text = json.optJSONArray("candidates")
                        ?.optJSONObject(0)
                        ?.optJSONObject("content")
                        ?.optJSONArray("parts")
                        ?.optJSONObject(0)
                        ?.optString("text")
                        .orEmpty()
                        .replace(Regex("[*_#`]"), "")
                        .trim()
                    text.ifEmpty { "I didn't catch a clear answer, $honorific. Could you repeat that?" }
                } catch (e: Exception) {
                    Log.w(TAG, "Earpiece Gemini query failed: ${e.message}")
                    "I had trouble reaching the network just now, $honorific. Please try again."
                }
            }
            mainHandler.post {
                earpieceAiThinking = false
                if (!earpieceCallMode || earpieceEndAfterSpeak) return@post
                speakInternal(replyText, listenAfter = true)
            }
        }.start()
    }

    private fun stopAllAndFinish() {
        dismissRunnable?.let { mainHandler.removeCallbacks(it) }
        dismissRunnable = null
        idleDismissRunnable?.let { mainHandler.removeCallbacks(it) }
        idleDismissRunnable = null
        continuousListeningEnabled = false
        recognizerActive = false
        ttsSpeaking = false
        pendingSpeakText = null
        mainHandler.post {
            stopRecognizerInternal()
            try {
                tts?.stop()
            } catch (_: Exception) {
                // ignore
            }
            removeOverlayImmediate()
            stopSelf()
        }
    }

    private fun fadeOutAndStop() {
        val view = hologramView
        if (view == null) {
            removeOverlayImmediate()
            stopSelf()
            return
        }
        view.animate().cancel()
        view.animate().alpha(0f).setDuration(160L).start()
        val runnable = Runnable {
            removeOverlayImmediate()
            stopSelf()
        }
        dismissRunnable = runnable
        mainHandler.postDelayed(runnable, 175L)
    }

    private fun removeOverlayImmediate() {
        dismissRunnable?.let { mainHandler.removeCallbacks(it) }
        dismissRunnable = null
        idleDismissRunnable?.let { mainHandler.removeCallbacks(it) }
        idleDismissRunnable = null
        hologramView?.stopAnimation()
        val view = hologramView
        hologramView = null
        isShowing = false
        if (view != null) {
            try {
                windowManager?.removeView(view)
            } catch (_: Exception) {
                // Ignore if already detached
            }
        }
    }

    private fun isTaskActive(): Boolean {
        val a11y = SachuAccessibilityService.instance ?: return false
        return a11y.isAnyTaskActive()
    }

    private fun scheduleIdleAutoDismiss(timeoutMs: Long = 8000L) {
        if (earpieceCallMode) return
        idleDismissRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            if (earpieceCallMode) return@Runnable
            if (!isTaskActive() && !ttsSpeaking && !recognizerActive) {
                stopAllAndFinish()
            } else if (isTaskActive()) {
                scheduleIdleAutoDismiss(4000L)
            }
        }
        idleDismissRunnable = r
        mainHandler.postDelayed(r, timeoutMs)
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val channel = NotificationChannel(
                NOTIFICATION_CHANNEL_ID,
                "Sachu Floating Co-Pilot",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Persistent background voice & overlay state while operating external apps."
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(statusText: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pending = PendingIntent.getActivity(
            this,
            NOTIFICATION_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val builder = NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(
                if (earpieceCallMode) "Sachu AI Secure Voice Link" else "Sachu AI Co-Pilot Active"
            )
            .setContentText(
                if (earpieceCallMode) "$statusText • Say \"End call\" to disconnect" else "$statusText • Say commands anytime"
            )
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setContentIntent(pending)

        if (earpieceCallMode) {
            val hangupIntent = Intent(this, FloatingHologramService::class.java).apply {
                action = ACTION_STOP_EARPIECE_CALL
            }
            val hangupPending = PendingIntent.getService(
                this,
                NOTIFICATION_ID + 1,
                hangupIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            builder.addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "End Call",
                hangupPending
            )
        }
        return builder.build()
    }

    private fun updateForegroundNotification() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        manager.notify(NOTIFICATION_ID, buildForegroundNotification(currentStatusLabel))
    }

    override fun onDestroy() {
        val wasEarpiece = earpieceCallMode || isEarpieceCallActive
        earpieceCallMode = false
        isEarpieceCallActive = false
        earpieceSpeakerphoneOn = false
        earpieceGreetingDelivered = false
        earpieceEndAfterSpeak = false
        earpieceAiThinking = false
        continuousListeningEnabled = false
        ttsSpeaking = false
        earpieceResumeRunnable?.let { mainHandler.removeCallbacks(it) }
        earpieceResumeRunnable = null
        mainHandler.removeCallbacksAndMessages(null)
        stopRecognizerInternal()
        if (wasEarpiece) {
            applyEarpieceAudioMode(false, false)
            AndroidBridge.notifyEarpieceCallEndedFromService()
        }
        if (wasWakeWordPaused) {
            wasWakeWordPaused = false
            val prefs = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
            if (AndroidBridge.isMasterPowerOn(this) && prefs.getBoolean("wake_word_enabled", false)) {
                WakeWordService.resumeAfterActiveMic(this)
            }
        }
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
            // ignore
        }
        tts = null
        if (batteryStatusReceiverRegistered) {
            try {
                unregisterReceiver(batteryStatusReceiver)
            } catch (_: Exception) {
                // ignore
            }
            batteryStatusReceiverRegistered = false
        }
        removeOverlayImmediate()
        if (instance === this) instance = null
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    /**
     * Subtle, low-opacity (`alpha = 0.52f`), 56dp x 56dp circular holographic orb:
     * Color.TRANSPARENT background, delicate silver-cyan concentric wireframe rings + tiny center dot,
     * pulsing gently according to state (SCANNING, LISTENING, SPEAKING).
     */
    private class MiniHologramView(context: Context) : View(context) {
        private var phase = 0f
        private var activeState: OverlayState = OverlayState.SCANNING
        private var animator: ValueAnimator? = null

        private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val outerRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#CBD5E1")
            alpha = 185
            strokeCap = Paint.Cap.ROUND
        }
        private val middleRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#67E8F9")
            alpha = 210
            strokeCap = Paint.Cap.ROUND
        }
        private val innerRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#22D3EE")
            alpha = 195
            strokeCap = Paint.Cap.ROUND
        }
        private val centerDotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#E0F2FE")
            alpha = 230
        }
        private val nodePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#67E8F9")
            alpha = 190
        }

        fun setState(state: OverlayState) {
            activeState = state
            invalidate()
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            startAnimation()
        }

        override fun onDetachedFromWindow() {
            stopAnimation()
            super.onDetachedFromWindow()
        }

        private fun startAnimation() {
            if (animator != null) return
            animator = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 3200L
                repeatCount = ValueAnimator.INFINITE
                interpolator = LinearInterpolator()
                addUpdateListener { anim ->
                    phase = anim.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }

        fun stopAnimation() {
            animator?.cancel()
            animator = null
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val cx = width * 0.5f
            val cy = height * 0.5f
            val maxR = minOf(width, height) * 0.47f
            if (maxR <= 0f) return

            val stateSpeedMul = when (activeState) {
                OverlayState.SPEAKING -> 2.0f
                OverlayState.LISTENING -> 1.4f
                OverlayState.AWAITING_CONFIRM -> 1.25f
                OverlayState.AWAITING_VOICE_GRANT -> 1.35f
                OverlayState.SCANNING -> 1.0f
            }
            val pulseAmp = when (activeState) {
                OverlayState.SPEAKING -> 0.14f
                OverlayState.LISTENING -> 0.11f
                OverlayState.AWAITING_CONFIRM -> 0.09f
                OverlayState.AWAITING_VOICE_GRANT -> 0.12f
                OverlayState.SCANNING -> 0.07f
            }
            val pulse = (1.0f - pulseAmp * 0.5f) + pulseAmp * sin(phase * Math.PI * 2.0 * stateSpeedMul).toFloat()

            // Very delicate transparent radial glow (no opaque card/box)
            glowPaint.shader = RadialGradient(
                cx,
                cy,
                maxR * pulse,
                intArrayOf(
                    Color.argb(if (activeState == OverlayState.SPEAKING) 95 else 65, 103, 232, 249),
                    Color.argb(30, 34, 211, 238),
                    Color.TRANSPARENT
                ),
                floatArrayOf(0f, 0.45f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawCircle(cx, cy, maxR * pulse, glowPaint)

            // Thin silver-cyan outer wireframe ring
            val outerR = maxR * 0.88f
            outerRingPaint.strokeWidth = maxR * 0.032f
            outerRingPaint.pathEffect = DashPathEffect(floatArrayOf(maxR * 0.12f, maxR * 0.14f), 0f)
            canvas.save()
            canvas.rotate(phase * 360f, cx, cy)
            canvas.drawCircle(cx, cy, outerR, outerRingPaint)
            canvas.restore()

            // Thin middle concentric wireframe ring
            val midR = maxR * 0.65f * (0.96f + 0.04f * pulse)
            middleRingPaint.strokeWidth = maxR * 0.028f
            middleRingPaint.color = if (activeState == OverlayState.LISTENING) {
                Color.parseColor("#38BDF8")
            } else {
                Color.parseColor("#67E8F9")
            }
            canvas.drawCircle(cx, cy, midR, middleRingPaint)

            // Thin inner counter-rotating wireframe ring
            val innerR = maxR * 0.43f * (0.94f + 0.06f * pulse)
            innerRingPaint.strokeWidth = maxR * 0.026f
            innerRingPaint.pathEffect = DashPathEffect(floatArrayOf(maxR * 0.07f, maxR * 0.10f), 0f)
            canvas.save()
            canvas.rotate(-phase * 540f, cx, cy)
            canvas.drawCircle(cx, cy, innerR, innerRingPaint)
            canvas.restore()

            // Two delicate orbital nodes
            val orbitR = maxR * 0.76f
            val nodeR = maxR * 0.038f
            for (i in 0 until 2) {
                val angle = (phase * Math.PI * 2.0 * stateSpeedMul) + (i * Math.PI)
                val nx = cx + (orbitR * cos(angle)).toFloat()
                val ny = cy + (orbitR * sin(angle)).toFloat()
                canvas.drawCircle(nx, ny, nodeR, nodePaint)
            }

            // Tiny pulsing central dot
            canvas.drawCircle(cx, cy, maxR * 0.13f * pulse, centerDotPaint)
        }
    }
}
