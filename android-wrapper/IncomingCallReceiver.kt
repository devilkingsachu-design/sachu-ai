package com.sachu.assistant

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.provider.ContactsContract
import android.telephony.TelephonyManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.Locale

/**
 * BroadcastReceiver listening to TELEPHONY_MANAGER PHONE_STATE broadcasts.
 * Detects incoming ringing calls, resolves caller name from ContactsContract,
 * and posts a heads-up notification with the "AI Reject & Reply" action.
 */
class IncomingCallReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "IncomingCallReceiver"
        private const val CHANNEL_ID = "sachu_incoming_call"
        private const val CHANNEL_NAME = "Sachu AI Call Screening"
        const val NOTIFICATION_ID = 901901

        const val ACTION_REJECT_AND_REPLY = "com.sachu.assistant.ACTION_AI_REJECT_AND_REPLY"
        const val EXTRA_CALLER_NUMBER = "extra_caller_number"
        const val EXTRA_CALLER_NAME = "extra_caller_name"

        @Volatile
        var lastRingingNumber: String = ""

        @Volatile
        var lastRingingName: String = ""

        @Volatile
        private var lastState: String = ""

        @Volatile
        private var lastRingingNotificationAtMs: Long = 0L
        private const val CALL_EVENT_DEBOUNCE_MS = 10_000L
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (!AndroidBridge.isMasterPowerOn(context)) return
        val stateStr = intent?.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
        val rawNumber = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER).orEmpty().trim()

        if (stateStr == TelephonyManager.EXTRA_STATE_IDLE) {
            lastState = stateStr
            dismissCallNotification(context)
            AndroidBridge.restoreAudioAfterPhoneCall(context.applicationContext)
            return
        }

        if (stateStr == TelephonyManager.EXTRA_STATE_OFFHOOK) {
            lastState = stateStr
            dismissCallNotification(context)
            AndroidBridge.suspendAudioForPhoneCall(context.applicationContext)
            return
        }

        if (stateStr == TelephonyManager.EXTRA_STATE_RINGING) {
            val now = android.os.SystemClock.elapsedRealtime()
            val isDuplicateSameSession = lastState == TelephonyManager.EXTRA_STATE_RINGING && rawNumber == lastRingingNumber
            val isDebounced = lastRingingNotificationAtMs != 0L && (now - lastRingingNotificationAtMs) in 0 until CALL_EVENT_DEBOUNCE_MS
            AndroidBridge.suspendAudioForPhoneCall(context.applicationContext)
            if (isDuplicateSameSession || isDebounced) {
                return // Already processing or debounced this ringing session
            }
            lastState = TelephonyManager.EXTRA_STATE_RINGING
            lastRingingNumber = rawNumber
            lastRingingNotificationAtMs = now

            val cleanNumber = rawNumber.replace(Regex("[^0-9+]"), "").trim()
            val resolvedName = resolveCallerName(context, cleanNumber).ifBlank {
                cleanNumber.ifBlank { "Unknown Caller" }
            }
            lastRingingName = resolvedName

            postIncomingCallHeadsUpNotification(context, cleanNumber, resolvedName)
        }
    }

    private fun resolveCallerName(context: Context, number: String): String {
        if (number.isEmpty()) return "Unknown Caller"
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            return number
        }
        val cleanDigits = number.replace(Regex("[^0-9]"), "")
        if (cleanDigits.length < 4) return number

        try {
            val uri = Uri.withAppendedPath(
                ContactsContract.PhoneLookup.CONTENT_FILTER_URI,
                Uri.encode(number)
            )
            val projection = arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME)
            context.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val name = cursor.getString(0)?.trim().orEmpty()
                    if (name.isNotEmpty()) return name
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "PhoneLookup query failed: ${e.message}")
        }
        return number
    }

    private fun postIncomingCallHeadsUpNotification(context: Context, callerNumber: String, callerName: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Heads-up call screening alert with AI Reject & Reply."
                enableVibration(true)
            }
            manager.createNotificationChannel(channel)
        }

        val actionIntent = Intent(context, CallRejectActionReceiver::class.java).apply {
            action = ACTION_REJECT_AND_REPLY
            putExtra(EXTRA_CALLER_NUMBER, callerNumber)
            putExtra(EXTRA_CALLER_NAME, callerName)
        }
        val actionPending = PendingIntent.getBroadcast(
            context,
            callerNumber.hashCode() + 101,
            actionIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentTitle("Incoming Call: $callerName")
            .setContentText(callerNumber.ifBlank { "Unknown Number" })
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setAutoCancel(false)
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "AI Reject & Reply",
                actionPending
            )
            .build()

        manager.notify(NOTIFICATION_ID, notification)
    }

    private fun dismissCallNotification(context: Context) {
        try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.cancel(NOTIFICATION_ID)
        } catch (_: Exception) {
        }
    }
}
