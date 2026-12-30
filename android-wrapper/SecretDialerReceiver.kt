package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Intercepts outgoing calls matching the configured secret dial code (default "77777")
 * on Android 9 and below (and devices that still deliver NEW_OUTGOING_CALL),
 * cancels the cellular call immediately, and launches Sachu AI's private earpiece voice link.
 */
class SecretDialerReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "SecretDialerReceiver"
        const val EXTRA_START_EARPIECE_AI_CALL = "START_EARPIECE_AI_CALL"
        const val KEY_SECRET_DIAL_CODE = "secret_dial_code"
        const val DEFAULT_SECRET_DIAL_CODE = "77777"
        private const val PREFS_NAME = "sachu_prefs"

        fun getSecretDialCode(context: Context): String {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val saved = prefs.getString(KEY_SECRET_DIAL_CODE, DEFAULT_SECRET_DIAL_CODE)
                ?.replace(Regex("[^0-9*#]"), "")
                ?.trim()
            return if (!saved.isNullOrEmpty()) saved else DEFAULT_SECRET_DIAL_CODE
        }

        fun setSecretDialCode(context: Context, rawCode: String): String {
            val cleaned = rawCode.replace(Regex("[^0-9*#]"), "").trim()
            val finalCode = if (cleaned.isNotEmpty()) cleaned else DEFAULT_SECRET_DIAL_CODE
            context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_SECRET_DIAL_CODE, finalCode)
                .apply()
            return finalCode
        }

        fun isSecretDialCode(context: Context, rawNumber: String?): Boolean {
            if (rawNumber.isNullOrBlank()) return false
            val normalized = rawNumber.replace(Regex("[\\s\\-().]"), "").trim()
            if (normalized.isEmpty()) return false
            return normalized == getSecretDialCode(context)
        }

        fun launchEarpieceAiCall(context: Context) {
            try {
                val launchIntent = Intent(context.applicationContext, MainActivity::class.java).apply {
                    addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_SINGLE_TOP or
                            Intent.FLAG_ACTIVITY_CLEAR_TOP or
                            Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                    )
                    putExtra(EXTRA_START_EARPIECE_AI_CALL, true)
                }
                context.applicationContext.startActivity(launchIntent)
                Log.i(TAG, "Launched MainActivity with START_EARPIECE_AI_CALL=true")
            } catch (e: Exception) {
                Log.e(TAG, "Failed to launch earpiece AI call: ${e.message}")
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_NEW_OUTGOING_CALL) return

        val dialedNumber = resultData ?: intent.getStringExtra(Intent.EXTRA_PHONE_NUMBER)
        if (!isSecretDialCode(context, dialedNumber)) return

        Log.i(TAG, "Secret dial code intercepted via NEW_OUTGOING_CALL; cancelling cellular call")
        // Abort the real cellular call immediately.
        resultData = null
        launchEarpieceAiCall(context)
    }
}
