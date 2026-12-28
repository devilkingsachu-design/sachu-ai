package com.sachu.assistant

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Notification & Mail listener allowing Sachu AI to read recent WhatsApp, Gmail,
 * Telegram, and SMS notifications and send inline RemoteInput replies after user confirmation.
 */
class SachuNotificationListenerService : NotificationListenerService() {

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
        private val recentItems = CopyOnWriteArrayList<CapturedNotification>()
        private val replyActions = ConcurrentHashMap<String, ReplyAction>()

        private val WATCHED_PACKAGES = mapOf(
            "com.whatsapp" to "WhatsApp",
            "com.whatsapp.w4b" to "WhatsApp Business",
            "com.google.android.gm" to "Gmail",
            "org.telegram.messenger" to "Telegram",
            "com.google.android.apps.messaging" to "Messages",
            "com.samsung.android.messaging" to "Messages",
            "com.android.mms" to "SMS"
        )
    }

    private fun isMasterPowerOn(): Boolean {
        return getSharedPreferences("sachu_prefs", MODE_PRIVATE)
            .getBoolean("master_power_on", true)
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
        captureNotification(sbn)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        sbn ?: return
        replyActions.remove(sbn.key)
    }

    private fun captureNotification(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return

        val notification = sbn.notification ?: return
        val extras = notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()

        if (title.isEmpty() && text.isEmpty()) return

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
