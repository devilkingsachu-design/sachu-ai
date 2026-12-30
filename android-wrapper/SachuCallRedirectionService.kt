package com.sachu.assistant

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.telecom.CallRedirectionService
import android.telecom.PhoneAccountHandle
import android.util.Log
import androidx.annotation.RequiresApi

/**
 * Android 10–15 (API 29+) CallRedirectionService that intercepts the configured
 * secret dial code (default "77777"), cancels the outgoing cellular call,
 * and opens Sachu AI in private earpiece voice-call mode.
 */
@RequiresApi(Build.VERSION_CODES.Q)
class SachuCallRedirectionService : CallRedirectionService() {

    companion object {
        private const val TAG = "SachuCallRedirection"
        private const val PREFS_NAME = "sachu_prefs"
    }

    override fun onPlaceCall(
        handle: Uri,
        initialPhoneAccount: PhoneAccountHandle,
        allowInteractiveResponse: Boolean
    ) {
        val dialedDigits = handle.schemeSpecificPart?.replace(Regex("[^0-9]"), "") ?: ""
        val secretDialCode = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(
                SecretDialerReceiver.KEY_SECRET_DIAL_CODE,
                SecretDialerReceiver.DEFAULT_SECRET_DIAL_CODE
            )
            ?.replace(Regex("[^0-9]"), "")
            ?.ifEmpty { SecretDialerReceiver.DEFAULT_SECRET_DIAL_CODE }
            ?: SecretDialerReceiver.DEFAULT_SECRET_DIAL_CODE

        if (dialedDigits.isNotEmpty() && dialedDigits == secretDialCode) {
            Log.i(TAG, "Secret dial code intercepted via CallRedirectionService; cancelling cellular call")
            cancelCall()
            FloatingHologramService.startEarpieceCall(this)
            try {
                val launchIntent = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra(SecretDialerReceiver.EXTRA_START_EARPIECE_AI_CALL, true)
                }
                startActivity(launchIntent)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to launch MainActivity for secret dial code: ${e.message}")
            }
            return
        }
        placeCallUnmodified()
    }
}
