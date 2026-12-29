package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * BroadcastReceiver triggered when the user taps "AI Reject & Reply" on the heads-up incoming call notification.
 * Delegates call rejection and smart WhatsApp/SMS reply execution to AndroidBridge.
 */
class CallRejectActionReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "CallRejectAction"
        const val REJECT_MESSAGE_SIR =
            "Greetings, this is Sachu AI, Sir's personal AI assistant. He has stepped away from his phone right now, so I have declined the call on his behalf. Please reply here and I will pass your message along right away."
        const val REJECT_MESSAGE_MAAM =
            "Greetings, this is Sachu AI, Ma'am's personal AI assistant. She has stepped away from her phone right now, so I have declined the call on her behalf. Please reply here and I will pass your message along right away."
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (!AndroidBridge.isMasterPowerOn(context)) return
        if (intent?.action != IncomingCallReceiver.ACTION_REJECT_AND_REPLY) return

        val callerNumber = intent.getStringExtra(IncomingCallReceiver.EXTRA_CALLER_NUMBER).orEmpty().trim()
        val callerName = intent.getStringExtra(IncomingCallReceiver.EXTRA_CALLER_NAME).orEmpty().trim()

        Log.i(TAG, "Executing AI Reject & Reply for incoming call from $callerName ($callerNumber)")

        // Dismiss the incoming call notification
        try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            manager?.cancel(IncomingCallReceiver.NOTIFICATION_ID)
        } catch (_: Exception) {
        }

        // Delegate to AndroidBridge helper method
        AndroidBridge.executeAiRejectAndReply(context.applicationContext, callerNumber, callerName)
    }
}
