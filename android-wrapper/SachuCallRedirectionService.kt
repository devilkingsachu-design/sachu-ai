package com.sachu.assistant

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
    }

    override fun onPlaceCall(
        handle: Uri,
        initialPhoneAccount: PhoneAccountHandle,
        allowInteractiveResponse: Boolean
    ) {
        val dialedNumber = handle.schemeSpecificPart
        if (SecretDialerReceiver.isSecretDialCode(this, dialedNumber)) {
            Log.i(TAG, "Secret dial code intercepted via CallRedirectionService; cancelling cellular call")
            cancelCall()
            SecretDialerReceiver.launchEarpieceAiCall(this)
            return
        }
        placeCallUnmodified()
    }
}
