package com.sachu.assistant

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.speech.tts.TextToSpeech
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Notification & Mail listener allowing Sachu AI to read recent WhatsApp, Gmail,
 * Telegram, SMS, and call notifications, send inline RemoteInput replies, and
 * whisper incoming priority alerts quietly when wired/Bluetooth earphones are connected.
 */
class SachuNotificationListenerService : NotificationListenerService(), TextToSpeech.OnInitListener {

    data class CapturedNotification(
        val key: String,
        val packageName: String,
        val appLabel: String,
        val title: String,
        val text: String,
        val timestamp: Long,
        val category: String,
        val canReply: Boolean
    )

    private data class ReplyAction(
        val pendingIntent: PendingIntent,
        val remoteInput: RemoteInput
    )

    companion object {
        @Volatile
        var instance: SachuNotificationListenerService? = null
            private set

        private const val MAX_ITEMS = 40
        private const val PREFS_NAME = "sachu_prefs"
        const val KEY_WHISPER_NOTIFICATIONS = "whisper_notifications_enabled"
        private val recentItems = CopyOnWriteArrayList<CapturedNotification>()
        private val replyActions = ConcurrentHashMap<String, ReplyAction>()
        private val whisperCooldowns = ConcurrentHashMap<String, Long>()

        private val WATCHED_PACKAGES = mapOf(
            "com.whatsapp" to "WhatsApp",
            "com.whatsapp.w4b" to "WhatsApp Business",
            "com.google.android.gm" to "Gmail",
            "org.telegram.messenger" to "Telegram",
            "com.google.android.apps.messaging" to "Messages",
            "com.samsung.android.messaging" to "Messages",
            "com.android.mms" to "SMS"
        )

        fun getUnreadPriorityCount(): Int {
            return recentItems.count { item ->
                WATCHED_PACKAGES.containsKey(item.packageName) ||
                    item.category == "msg" ||
                    item.category == "email" ||
                    item.category == "call"
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var whisperTts: TextToSpeech? = null
    private var whisperTtsReady = false
    private var pendingWhisperText: String? = null

    private fun isMasterPowerOn(): Boolean {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getBoolean("master_power_on", true)
    }

    private fun isWhisperEnabled(): Boolean {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getBoolean(KEY_WHISPER_NOTIFICATIONS, false)
    }

    private fun getHonorificLabel(): String {
        val raw = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getString(AndroidBridge.KEY_USER_HONORIFIC, "Sir").orEmpty()
        return if (raw.equals("Ma'am", true) || raw.equals("maam", true)) "Ma'am" else "Sir"
    }

    private fun areEarphonesConnected(): Boolean {
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                outputs.any { device ->
                    when (device.type) {
                        AudioDeviceInfo.TYPE_WIRED_HEADSET,
                        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                        AudioDeviceInfo.TYPE_USB_HEADSET,
                        AudioDeviceInfo.TYPE_BLE_HEADSET -> true
                        else -> false
                    }
                }
            } else {
                @Suppress("DEPRECATION")
                am.isWiredHeadsetOn || am.isBluetoothA2dpOn || am.isBluetoothScoOn
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun initWhisperTtsIfNeeded() {
        if (whisperTts != null) return
        try {
            whisperTts = TextToSpeech(applicationContext, this)
        } catch (_: Exception) {
            // ignore TTS init error
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            whisperTtsReady = true
            whisperTts?.let { engine ->
                val targetLocale = if (engine.isLanguageAvailable(Locale.UK) >= TextToSpeech.LANG_AVAILABLE) Locale.UK else Locale.US
                engine.setLanguage(targetLocale)
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                engine.setAudioAttributes(attrs)
                engine.setSpeechRate(0.96f)
            }
            val queued = pendingWhisperText
            pendingWhisperText = null
            if (!queued.isNullOrBlank()) {
                speakWhisperInternal(queued)
            }
        } else {
            whisperTtsReady = false
        }
    }

    private fun maybeWhisperNotification(item: CapturedNotification) {
        if (!isMasterPowerOn() || !isWhisperEnabled()) return
        if (!areEarphonesConnected()) return

        val isPriority = WATCHED_PACKAGES.containsKey(item.packageName) ||
            item.category == Notification.CATEGORY_MESSAGE ||
            item.category == Notification.CATEGORY_EMAIL ||
            item.category == Notification.CATEGORY_CALL ||
            item.category == "msg" ||
            item.category == "email" ||
            item.category == "call"
        if (!isPriority) return

        val dedupKey = "${item.packageName}:${item.title}:${item.text.take(40)}"
        val now = System.currentTimeMillis()
        val last = whisperCooldowns[dedupKey] ?: 0L
        if (now - last < 5000L) return
        whisperCooldowns[dedupKey] = now

        val honorific = getHonorificLabel()
        val sender = item.title.ifBlank { item.appLabel }
        val snippet = item.text.take(120)
        val spoken = if (item.category == Notification.CATEGORY_CALL || item.category == "call") {
            "$honorific, incoming call from $sender."
        } else {
            "$honorific, ${item.appLabel} message from $sender: $snippet. Shall I reply?"
        }

        mainHandler.post {
            if (!isWhisperEnabled() || !areEarphonesConnected()) return@post
            if (!whisperTtsReady || whisperTts == null) {
                pendingWhisperText = spoken
                initWhisperTtsIfNeeded()
                return@post
            }
            speakWhisperInternal(spoken)
        }
    }

    private fun speakWhisperInternal(text: String) {
        val engine = whisperTts ?: return
        try {
            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 0.55f)
            }
            engine.speak(text, TextToSpeech.QUEUE_ADD, params, "sachu_whisper_${System.currentTimeMillis()}")
        } catch (_: Exception) {
            // ignore speak error
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        pendingWhisperText = null
        whisperTtsReady = false
        try {
            whisperTts?.stop()
            whisperTts?.shutdown()
        } catch (_: Exception) {
            // ignore
        }
        whisperTts = null
        super.onDestroy()
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        if (!isMasterPowerOn()) return
        // Seed list from currently active notifications
        try {
            activeNotifications?.forEach { captureNotification(it) }
        } catch (_: Exception) {
            // Ignore transient binder errors
        }
    }

    override fun onListenerDisconnected() {
        if (instance === this) {
            instance = null
        }
        super.onListenerDisconnected()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (!isMasterPowerOn()) return
        sbn ?: return
        val captured = captureNotification(sbn)
        if (captured != null) {
            maybeWhisperNotification(captured)
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        sbn ?: return
        replyActions.remove(sbn.key)
    }

    private fun captureNotification(sbn: StatusBarNotification): CapturedNotification? {
        val pkg = sbn.packageName ?: return null
        if (pkg == packageName) return null

        val notification = sbn.notification ?: return null
        val extras = notification.extras ?: return null
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()

        if (title.isEmpty() && text.isEmpty()) return null

        val appLabel = WATCHED_PACKAGES[pkg] ?: try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: PackageManager.NameNotFoundException) {
            pkg
        }

        val replyAction = extractReplyAction(notification)
        if (replyAction != null) {
            replyActions[sbn.key] = replyAction
        }

        val item = CapturedNotification(
            key = sbn.key,
            packageName = pkg,
            appLabel = appLabel,
            title = title,
            text = text,
            timestamp = sbn.postTime,
            category = notification.category ?: if (WATCHED_PACKAGES.containsKey(pkg)) "msg" else "other",
            canReply = replyAction != null
        )

        recentItems.removeAll { it.key == sbn.key }
        recentItems.add(0, item)
        while (recentItems.size > MAX_ITEMS) {
            val removed = recentItems.removeAt(recentItems.lastIndex)
            replyActions.remove(removed.key)
        }
        return item
    }

    private fun extractReplyAction(notification: Notification): ReplyAction? {
        val actions = notification.actions ?: return null
        for (action in actions) {
            val inputs = action.remoteInputs ?: continue
            val input = inputs.firstOrNull { it.allowFreeFormInput } ?: inputs.firstOrNull()
            if (input != null && action.actionIntent != null) {
                return ReplyAction(action.actionIntent, input)
            }
        }
        return null
    }

    fun getNotificationsJson(filterApp: String? = null): String {
        if (!isMasterPowerOn()) return "[]"
        val array = JSONArray()
        val normalized = filterApp?.trim()?.lowercase().orEmpty()
        for (item in recentItems) {
            if (normalized.isNotEmpty() &&
                !item.appLabel.lowercase().contains(normalized) &&
                !item.packageName.lowercase().contains(normalized)
            ) {
                continue
            }
            array.put(
                JSONObject().apply {
                    put("key", item.key)
                    put("packageName", item.packageName)
                    put("app", item.appLabel)
                    put("title", item.title)
                    put("text", item.text)
                    put("timestamp", item.timestamp)
                    put("category", item.category)
                    put("canReply", item.canReply)
                }
            )
        }
        return array.toString()
    }

    fun getLatestMessagesJson(limit: Int = 6): String {
        if (!isMasterPowerOn()) return "[]"
        val messagingPackages = setOf(
            "com.whatsapp",
            "com.whatsapp.w4b",
            "com.google.android.gm",
            "org.telegram.messenger",
            "com.google.android.apps.messaging",
            "com.samsung.android.messaging",
            "com.android.mms"
        )
        val prioritized = recentItems.filter {
            messagingPackages.contains(it.packageName) || it.category == "msg" || it.category == "email"
        }
        val sourceList = if (prioritized.isNotEmpty()) prioritized else recentItems
        val array = JSONArray()
        for (item in sourceList.take(limit.coerceIn(1, 20))) {
            array.put(
                JSONObject().apply {
                    put("source", "notification")
                    put("app", item.appLabel)
                    put("sender", item.title.ifBlank { item.appLabel })
                    put("text", item.text)
                    put("timestamp", item.timestamp)
                    put("canReply", item.canReply)
                    put("key", item.key)
                }
            )
        }
        return array.toString()
    }

    fun replyToNotification(key: String, replyText: String): Boolean {
        if (!isMasterPowerOn()) return false
        val action = replyActions[key] ?: return false
        val trimmed = replyText.trim()
        if (trimmed.isEmpty()) return false
        return try {
            val fillInIntent = Intent()
            val bundle = Bundle()
            bundle.putCharSequence(action.remoteInput.resultKey, trimmed)
            RemoteInput.addResultsToIntent(arrayOf(action.remoteInput), fillInIntent, bundle)
            action.pendingIntent.send(this, 0, fillInIntent)
            true
        } catch (_: Exception) {
            false
        }
    }
}
