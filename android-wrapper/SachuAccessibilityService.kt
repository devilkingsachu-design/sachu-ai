package com.sachu.assistant

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.location.Geocoder
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Settings
import android.telecom.TelecomManager
import android.telephony.PhoneStateListener
import android.telephony.SmsManager
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import java.util.ArrayDeque
import android.util.Base64
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.ceil

/**
 * Full Accessibility UI Pilot Service allowing Sachu AI to execute user-approved
 * global navigation, scrolling, text input, tapping, and autonomous multi-step
 * cross-app action plans sequentially off the main thread.
 */
class SachuAccessibilityService : AccessibilityService() {

    companion object {
        private const val TAG = "SachuAccessibility"

        @Volatile
        var instance: SachuAccessibilityService? = null
            private set

        @Volatile
        var pendingPaymentPackage: String? = null

        @Volatile
        var pendingAutoSendText: String? = null

        @Volatile
        var pendingAutoSendPackage: String? = null

        @Volatile
        var pendingWhatsAppAutoSend: Boolean = false

        @Volatile
        var pendingWhatsAppAutoSendExpiryMs: Long = 0L

        @Volatile
        var lastWhatsAppSendClickedAt: Long = 0L

        var pendingAutoSendWhatsApp: Boolean
            get() = pendingWhatsAppAutoSend
            set(value) {
                if (value) {
                    pendingAutoSendText = null
                    pendingAutoSendPackage = "com.whatsapp"
                    pendingWhatsAppAutoSend = true
                    pendingWhatsAppAutoSendExpiryMs = System.currentTimeMillis() + 12_000L
                    instance?.scheduleWhatsAppAutoSendPoll()
                } else {
                    clearWhatsAppAutoSend()
                }
            }

        @Volatile
        var pendingWhatsAppAutoSendText: String = ""

        @Volatile
        var pendingWhatsAppFallbackContact: String = ""

        @Volatile
        var pendingMicVoiceText: String? = null

        @Volatile
        var pendingVoiceContact: String = ""

        @Volatile
        var pendingVoiceStage: Int = 0

        @Volatile
        var fallbackSmsNumber: String = ""

        @Volatile
        var fallbackSmsMessage: String = ""

        @Volatile
        var pendingVoiceNoteContact: String = ""

        @Volatile
        var pendingVoiceNoteAutoSend: Boolean = false

        @Volatile
        var pendingVoiceNoteAutoSendExpiryMs: Long = 0L

        @Volatile
        var pendingVoiceNoteStage: Int = 0

        fun clearVoiceNoteAutoSend() {
            pendingVoiceNoteAutoSend = false
            pendingVoiceNoteContact = ""
            pendingVoiceNoteAutoSendExpiryMs = 0L
            pendingVoiceNoteStage = 0
        }

        fun armVoiceNoteAutoSend(contact: String, timeoutMs: Long = 30_000L) {
            pendingVoiceNoteContact = contact.trim()
            pendingVoiceNoteAutoSend = true
            pendingVoiceNoteAutoSendExpiryMs = System.currentTimeMillis() + timeoutMs
            pendingVoiceNoteStage = 1
            instance?.scheduleVoiceNotePickerPoll()
        }

        fun clearWhatsAppAutoSend() {
            pendingAutoSendText = null
            pendingAutoSendPackage = null
            pendingWhatsAppAutoSend = false
            pendingWhatsAppAutoSendExpiryMs = 0L
            pendingWhatsAppAutoSendText = ""
            pendingWhatsAppFallbackContact = ""
        }

        fun armWhatsAppAutoSend(
            timeoutMs: Long = 20_000L,
            prefillText: String = "",
            fallbackContact: String = "",
            targetPackage: String = "com.whatsapp"
        ) {
            val cleanPrefill = prefillText.trim()
            val cleanPkg = targetPackage.trim().ifEmpty { "com.whatsapp" }
            pendingAutoSendText = cleanPrefill.ifEmpty { null }
            pendingAutoSendPackage = cleanPkg
            pendingWhatsAppAutoSend = true
            pendingWhatsAppAutoSendExpiryMs = System.currentTimeMillis() + timeoutMs
            pendingWhatsAppAutoSendText = cleanPrefill
            pendingWhatsAppFallbackContact = fallbackContact.trim()
            instance?.scheduleWhatsAppAutoSendPoll()
        }

        private val EXPLICIT_FINANCIAL_PACKAGES = setOf(
            "com.google.android.apps.nbu.paisa.user",
            "com.phonepe.app",
            "net.one97.paytm",
            "in.org.npci.upiapp",
            "com.dreamplug.androidapp",
            "com.mobikwik_new",
            "com.freecharge.android",
            "com.paypal.android.p2pmobile",
            "com.csam.icici.bank.imobile",
            "com.sbi.lotusintouch",
            "com.snapwork.hdfc",
            "com.axis.mobile",
            "com.kotak.bank.mobile",
            "com.fss.indus"
        )

        private val FINANCIAL_KEYWORDS = listOf(
            "upi", "pay", "paisa", "bank", "wallet", "finance", "netbanking"
        )

        fun isFinancialOrPaymentPackage(pkg: String): Boolean {
            val clean = pkg.trim().lowercase(Locale.ROOT)
            if (clean.isEmpty()) return false
            if (EXPLICIT_FINANCIAL_PACKAGES.contains(clean)) return true
            return FINANCIAL_KEYWORDS.any { clean.contains(it) }
        }

        private val PAYMENT_OR_BANKING_PACKAGES = setOf(
            "com.google.android.apps.nbu.paisa.user",
            "net.one97.paytm",
            "com.phonepe.app",
            "in.org.npci.upiapp",
            "com.dreamplug.androidapp",
            "com.mobikwik_new",
            "com.freecharge.android",
            "com.csam.icici.bank.imobile",
            "com.sbi.lotusintouch",
            "com.snapwork.hdfc",
            "com.axis.mobile",
            "com.kotak.bank.mobile"
        )

        private val PAYMENT_OR_BANKING_KEYWORDS = listOf(
            "paisa", "paytm", "phonepe", "upi", "bank", "wallet"
        )

        private val SENSITIVE_KEYWORDS = listOf(
            "send", "pay", "buy", "purchase", "checkout", "place order",
            "delete", "remove permanently", "uninstall", "transfer", "confirm payment"
        )

        private val KNOWN_APP_PACKAGES = mapOf(
            "youtube" to "com.google.android.youtube",
            "yt" to "com.google.android.youtube",
            "youtube music" to "com.google.android.apps.youtube.music",
            "chrome" to "com.android.chrome",
            "google chrome" to "com.android.chrome",
            "browser" to "com.android.chrome",
            "whatsapp" to "com.whatsapp",
            "whatsapp business" to "com.whatsapp.w4b",
            "settings" to "com.android.settings",
            "maps" to "com.google.android.apps.maps",
            "google maps" to "com.google.android.apps.maps",
            "spotify" to "com.spotify.music",
            "instagram" to "com.instagram.android",
            "telegram" to "org.telegram.messenger",
            "gmail" to "com.google.android.gm",
            "mail" to "com.google.android.gm",
            "play store" to "com.android.vending",
            "files" to "com.google.android.apps.nbu.files",
            "calculator" to "com.google.android.calculator",
            "clock" to "com.google.android.deskclock",
            "phone" to "com.google.android.dialer",
            "messages" to "com.google.android.apps.messaging",
            "calendar" to "com.google.android.calendar",
            "photos" to "com.google.android.apps.photos",
            "twitter" to "com.twitter.android",
            "x" to "com.twitter.android",
            "facebook" to "com.facebook.katana",
            "netflix" to "com.netflix.mediaclient",
            "amazon" to "in.amazon.mShop.android.shopping",
            "redbus" to "in.redbus.android",
            "abhibus" to "com.app.abhibus",
            "ixigo" to "com.ixigo.train.ixitrain",
            "irctc" to "cris.org.in.prs.ima",
            "uber" to "com.ubercab",
            "rapido" to "com.rapido.passenger",
            "swiggy" to "in.swiggy.android",
            "zomato" to "com.application.zomato",
            "flipkart" to "com.flipkart.android"
        )

        private val IGNORED_RESULT_LABELS = setOf(
            "home", "shorts", "subscriptions", "library", "you", "all", "music",
            "mixes", "gaming", "news", "live", "recently uploaded", "watched",
            "filters", "more options", "share", "subscribe", "cast", "notifications",
            "search", "voice search", "navigate up", "back", "clear", "settings",
            "explore", "downloads", "create", "profile", "menu"
        )

        private val ONLINE_APPS = setOf(
            "youtube", "yt", "youtube music", "chrome", "google chrome", "browser",
            "play store", "spotify", "instagram", "twitter", "x", "facebook",
            "netflix", "amazon", "google maps", "maps", "gmail"
        )
    }

    private data class PlanContext(
        var lastAppName: String = "",
        var lastSearchQuery: String = ""
    )

    private enum class OrderState {
        IDLE,
        SCANNING,
        AWAITING_ORDER_CONFIRMATION,
        CHECKING_OUT
    }

    private data class ScrapedOrderListing(
        val itemTitle: String,
        val shopName: String,
        val rating: String,
        val price: String
    )

    private enum class TravelState {
        IDLE,
        SCANNING,
        AWAITING_TRAVEL_CONFIRMATION,
        BOOKING_PROCEEDING
    }

    private data class ScrapedTravelOption(
        val name: String,
        val departureTime: String,
        val availability: String,
        val fare: String,
        val clickTarget: String
    )

    private var runnerThread: HandlerThread? = null
    private var runnerHandler: Handler? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var activePlanId: Long = 0L

    @Volatile
    private var orderState: OrderState = OrderState.IDLE

    @Volatile
    private var pendingOrderPlatform: String = ""

    @Volatile
    private var pendingOrderQuery: String = ""

    @Volatile
    private var pendingOrderItemTitle: String = ""

    @Volatile
    private var pendingOrderShopName: String = ""

    @Volatile
    private var pendingOrderPrice: String = ""

    @Volatile
    private var orderConfirmationExpiryMs: Long = 0L

    @Volatile
    private var travelState: TravelState = TravelState.IDLE

    @Volatile
    private var pendingTravelAppLabel: String = ""

    @Volatile
    private var pendingTravelMode: String = ""

    @Volatile
    private var pendingTravelPassengerJson: String = "{}"

    @Volatile
    private var travelConfirmationExpiryMs: Long = 0L

    @Volatile
    private var pendingTravelOptions: List<ScrapedTravelOption> = emptyList()

    @Volatile
    private var lastStatusCallback: ((JSONObject) -> Unit)? = null

    @Volatile
    private var pausedPipelineSteps: JSONArray? = null

    @Volatile
    private var pausedPipelineIndex: Int = -1

    @Volatile
    private var pausedPipelinePlanId: Long = 0L

    @Volatile
    private var pausedPipelineResults: JSONArray? = null

    @Volatile
    private var pausedPipelineContext: PlanContext? = null

    @Volatile
    private var pausedPipelineDynamicLoop: Boolean = false

    private val voiceNoteAutomationRunning = AtomicBoolean(false)
    private var cleanVoiceSearchAttempts = 0
    private var lastRedirectMs = 0L
    private var lastSecretDialRedirectMs = 0L

    private fun isPaymentOrBankingApp(pkg: String): Boolean {
        val clean = pkg.trim().lowercase(Locale.ROOT)
        if (clean.isEmpty()) return false
        if (PAYMENT_OR_BANKING_PACKAGES.contains(clean)) return true
        if (clean == "com.whatsapp" || clean == "com.sachu.assistant") return false
        return PAYMENT_OR_BANKING_KEYWORDS.any { clean.contains(it) }
    }

    private fun nodeMatchesSecretDialCode(
        node: AccessibilityNodeInfo?,
        pattern: Regex,
        depth: Int = 0
    ): Boolean {
        if (node == null || depth > 24 || !node.isVisibleToUser) return false
        val rawText = node.text?.toString().orEmpty().replace(Regex("[\\s\\-().]"), "")
        val rawDesc = node.contentDescription?.toString().orEmpty().replace(Regex("[\\s\\-().]"), "")
        if ((rawText.isNotEmpty() && pattern.containsMatchIn(rawText)) ||
            (rawDesc.isNotEmpty() && pattern.containsMatchIn(rawDesc))
        ) {
            return true
        }
        for (i in 0 until node.childCount) {
            if (nodeMatchesSecretDialCode(node.getChild(i), pattern, depth + 1)) {
                return true
            }
        }
        return false
    }

    private fun endOutgoingCallForSecretCode(root: AccessibilityNodeInfo?) {
        var ended = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ANSWER_PHONE_CALLS) == PackageManager.PERMISSION_GRANTED
        ) {
            ended = try {
                val telecom = getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
                @Suppress("DEPRECATION")
                telecom?.endCall() == true
            } catch (e: Exception) {
                Log.w(TAG, "TelecomManager.endCall() failed for secret dial code: ${e.message}")
                false
            }
        }
        if (!ended && root != null) {
            val endBtn = findMatchingActionNode(
                root = root,
                terms = listOf("end call", "hang up", "disconnect"),
                idHints = listOf("incall_end_call", "end_call", "hangup", "end_button", "floating_end_call_action_button"),
                excludeTerms = listOf("mute", "speaker", "keypad", "hold", "add", "merge", "bluetooth")
            )
            if (endBtn != null) {
                clickNodeOrAncestor(endBtn) || endBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
        }
    }

    private fun hasActiveOutgoingCallScreen(root: AccessibilityNodeInfo): Boolean {
        val endBtn = findMatchingActionNode(
            root = root,
            terms = listOf("end call", "hang up", "disconnect"),
            idHints = listOf("incall_end_call", "end_call", "hangup", "end_button", "floating_end_call_action_button"),
            excludeTerms = listOf("mute", "speaker", "keypad", "hold", "add", "merge", "bluetooth")
        )
        if (endBtn != null) return true
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited < 80) {
            val node = queue.removeFirst()
            visited++
            if (node.isVisibleToUser) {
                val txt = (node.text?.toString().orEmpty() + " " + node.contentDescription?.toString().orEmpty())
                    .lowercase(Locale.ROOT)
                if (txt.contains("calling") || txt.contains("dialling") || txt.contains("dialing")) {
                    return true
                }
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it) }
            }
        }
        return false
    }

    private fun tryInterceptSecretDialerCode(pkg: String): Boolean {
        if (pkg != "com.google.android.dialer" && pkg != "com.android.dialer") return false
        val now = System.currentTimeMillis()
        if (now - lastSecretDialRedirectMs < 4000L) return false

        val secretCode = SecretDialerReceiver.getSecretDialCode(this)
        if (secretCode.isEmpty()) return false

        val root = safeRoot() ?: return false
        val rootPkg = root.packageName?.toString().orEmpty()
        if (rootPkg != "com.google.android.dialer" && rootPkg != "com.android.dialer") return false

        // Never trigger when simply opening the Phone icon / viewing Recents call history.
        if (!hasActiveOutgoingCallScreen(root)) return false

        val pattern = Regex("(?<![0-9*#])${Regex.escape(secretCode)}(?![0-9*#])")
        if (!nodeMatchesSecretDialCode(root, pattern)) return false

        lastSecretDialRedirectMs = now
        Log.i(TAG, "Secret dial code detected in $rootPkg; ending call and launching earpiece AI call")
        endOutgoingCallForSecretCode(root)

        try {
            val launchIntent = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                putExtra(SecretDialerReceiver.EXTRA_START_EARPIECE_AI_CALL, true)
            }
            startActivity(launchIntent)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to launch MainActivity for secret dial code: ${e.message}")
        }
        return true
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        if (!AndroidBridge.isMasterPowerOn(this)) return
        ensureRunner()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString() ?: return
        if (isPaymentOrBankingApp(pkg)) {
            val now = System.currentTimeMillis()
            if (now - lastRedirectMs > 3500L) {
                lastRedirectMs = now
                pendingPaymentPackage = pkg
                FloatingHologramService.hide(this)
                mainHandler.post {
                    try {
                        Toast.makeText(
                            applicationContext,
                            "Turn off Sachu AI Accessibility for payment safety — your payment app will open automatically.",
                            Toast.LENGTH_LONG
                        ).show()
                    } catch (e: Exception) {
                        Log.w(TAG, "Failed to show payment safety toast: ${e.message}")
                    }
                }
                try {
                    val settingsIntent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    startActivity(settingsIntent)
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to open Accessibility Settings: ${e.message}")
                }
            }
            return
        }
        if (isFinancialOrPaymentPackage(pkg)) {
            FloatingHologramService.hide(this)
            return
        }
        if (tryInterceptSecretDialerCode(pkg)) {
            return
        }
        if (!AndroidBridge.isMasterPowerOn(this)) return
        val eventPkg = pkg

        if (pendingVoiceNoteAutoSend) {
            if (pendingVoiceNoteAutoSendExpiryMs > 0L &&
                System.currentTimeMillis() > pendingVoiceNoteAutoSendExpiryMs
            ) {
                clearVoiceNoteAutoSend()
            } else if (eventPkg == "com.whatsapp" || eventPkg == "com.whatsapp.w4b") {
                scheduleVoiceNotePickerPoll()
            }
        }

        val armed = pendingWhatsAppAutoSend ||
            !pendingAutoSendText.isNullOrBlank() ||
            pendingAutoSendPackage == "com.whatsapp" ||
            pendingAutoSendPackage == "com.whatsapp.w4b"
        if (armed) {
            if (pendingWhatsAppAutoSendExpiryMs > 0L &&
                System.currentTimeMillis() > pendingWhatsAppAutoSendExpiryMs
            ) {
                clearWhatsAppAutoSend()
                return
            }
            val eventPkg = event?.packageName?.toString().orEmpty()
            if (eventPkg == "com.whatsapp" ||
                eventPkg == "com.whatsapp.w4b" ||
                (!pendingAutoSendPackage.isNullOrBlank() && eventPkg == pendingAutoSendPackage)
            ) {
                val root = safeRoot() ?: return
                tryAutoClickWhatsAppSend(root)
            }
        }
    }

    private fun tryAutoClickWhatsAppSend(root: AccessibilityNodeInfo): Boolean {
        val rootPkg = root.packageName?.toString().orEmpty()
        val isWhatsAppPkg = rootPkg == "com.whatsapp" ||
            rootPkg == "com.whatsapp.w4b" ||
            (!pendingAutoSendPackage.isNullOrBlank() && rootPkg == pendingAutoSendPackage)
        if (!isWhatsAppPkg) return false

        val fallbackContact = pendingWhatsAppFallbackContact.trim()
        val expectedText = pendingAutoSendText?.trim()?.takeIf { it.isNotEmpty() }
            ?: pendingWhatsAppAutoSendText.trim()

        // If deep link reports phone is not on WhatsApp, fall back to native in-app Search UI chain
        if (fallbackContact.isNotEmpty() && expectedText.isNotEmpty() && hasWhatsAppNoAccountDialog(root)) {
            clearWhatsAppAutoSend()
            clickByText("OK", confirmed = true)
            executeWhatsAppUiChainAsync(fallbackContact, expectedText)
            return true
        }

        val entryNode = findWhatsAppComposerNode(root)
        if (expectedText.isNotEmpty()) {
            if (entryNode != null) {
                val existing = entryNode.text?.toString()?.trim().orEmpty()
                val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    entryNode.hintText?.toString()?.trim().orEmpty()
                } else {
                    ""
                }
                val entryHasExpected = existing.contains(expectedText, ignoreCase = true)
                if (!entryHasExpected) {
                    if (existing.isEmpty() || existing.equals(hint, ignoreCase = true)) {
                        val args = Bundle().apply {
                            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, expectedText)
                        }
                        entryNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    }
                    return false
                }
            } else {
                // Wait for the chat composer (com.whatsapp:id/entry) to appear before clicking Send
                return false
            }
        }

        val sendBtn = findMatchingActionNode(
            root = root,
            terms = listOf("send"),
            idHints = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send", ":id/send", "send_button", "send_btn"),
            excludeTerms = listOf("voice", "emoji", "sticker", "search", "mic", "record")
        )
        if (sendBtn != null) {
            val clicked = clickNodeOrAncestor(sendBtn) ||
                sendBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            if (clicked) {
                lastWhatsAppSendClickedAt = System.currentTimeMillis()
                clearWhatsAppAutoSend()
                return true
            }
        }
        return false
    }

    fun scheduleWhatsAppAutoSendPoll() {
        ensureRunner().postDelayed(object : Runnable {
            override fun run() {
                val armed = pendingWhatsAppAutoSend || !pendingAutoSendText.isNullOrBlank()
                if (!armed) return
                if (!AndroidBridge.isMasterPowerOn(this@SachuAccessibilityService) ||
                    AndroidBridge.isDeviceLocked(this@SachuAccessibilityService) ||
                    (pendingWhatsAppAutoSendExpiryMs > 0L &&
                        System.currentTimeMillis() > pendingWhatsAppAutoSendExpiryMs)
                ) {
                    clearWhatsAppAutoSend()
                    return
                }
                val root = safeRoot()
                if (root != null && tryAutoClickWhatsAppSend(root)) {
                    return
                }
                ensureRunner().postDelayed(this, 350L)
            }
        }, 450L)
    }

    fun scheduleCleanVoiceAutoSend() {
        if (pendingVoiceStage <= 0) return
        ensureRunner().postDelayed(object : Runnable {
            override fun run() {
                if (pendingVoiceStage <= 0) return
                if (!AndroidBridge.isMasterPowerOn(this@SachuAccessibilityService) ||
                    AndroidBridge.isDeviceLocked(this@SachuAccessibilityService)
                ) {
                    pendingVoiceStage = 0
                    pendingVoiceContact = ""
                    return
                }

                val root = safeRoot() ?: run {
                    ensureRunner().postDelayed(this, 350L)
                    return
                }
                val pkg = root.packageName?.toString().orEmpty()
                if (pkg != "com.whatsapp" && pkg != "com.whatsapp.w4b") {
                    ensureRunner().postDelayed(this, 350L)
                    return
                }

                val stage = pendingVoiceStage
                val targetContact = pendingVoiceContact.trim()

                if (stage == 1) {
                    cleanVoiceSearchAttempts = 0
                    // Stage 1: Click the Search button (contentDescription containing "Search", case-insensitive) -> set Stage 2
                    val searchNode = findMatchingActionNode(
                        root = root,
                        terms = listOf("search"),
                        idHints = listOf("menuitem_search", ":id/search", "search_icon", "toolbar_search", "search_bar"),
                        excludeTerms = listOf("voice", "mic", "camera", "status", "meta")
                    ) ?: findNodeByContentDescription(root, "search")

                    if (searchNode != null) {
                        if (clickNodeOrAncestor(searchNode) || searchNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                            pendingVoiceStage = 2
                            cleanVoiceSearchAttempts = 0
                        }
                    }
                    ensureRunner().postDelayed(this, 400L)
                    return
                }

                if (stage == 2) {
                    // Stage 2: Find active EditText, set text to pendingVoiceContact via ACTION_SET_TEXT, wait 900ms, click first matching contact result row -> set Stage 3
                    val editNode = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }
                        ?: findSearchEditNode(root)
                        ?: findEditableNode(root)

                    if (editNode != null && targetContact.isNotEmpty()) {
                        val currentText = editNode.text?.toString().orEmpty()
                        if (!currentText.contains(targetContact, ignoreCase = true)) {
                            val args = Bundle().apply {
                                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, targetContact)
                            }
                            editNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                            try { Thread.sleep(900L) } catch (_: Exception) {}
                        }

                        val freshRoot = safeRoot() ?: root

                        cleanVoiceSearchAttempts++
                        val noResults = hasNoResultsFound(freshRoot)
                        if (noResults || cleanVoiceSearchAttempts >= 6) {
                            if (fallbackSmsNumber.isNotBlank()) {
                                dispatchFallbackSmsAndClose()
                                return
                            }
                        }

                        val rowNode = findVoiceNotePickerRow(freshRoot, targetContact.lowercase(Locale.ROOT))
                            ?: findContactRowNode(freshRoot, targetContact.lowercase(Locale.ROOT))
                            ?: findFirstWhatsAppChatRow(freshRoot)

                        if (rowNode != null) {
                            if (clickNodeOrAncestor(rowNode) || rowNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                                pendingVoiceStage = 3
                                cleanVoiceSearchAttempts = 0
                            }
                        }
                    }
                    ensureRunner().postDelayed(this, 500L)
                    return
                }

                if (stage == 3) {
                    // Stage 3: Click the green Send button (com.whatsapp:id/send or contentDescription matching "Send") -> reset pendingVoiceStage = 0
                    val sendBtn = findMatchingActionNode(
                        root = root,
                        terms = listOf("send"),
                        idHints = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send", ":id/send", "send_button"),
                        excludeTerms = listOf("voice", "mic", "record", "emoji", "sticker", "camera", "search")
                    ) ?: findNodeByContentDescription(root, "send")

                    if (sendBtn != null) {
                        if (clickNodeOrAncestor(sendBtn) || sendBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                            pendingVoiceStage = 0
                            pendingVoiceContact = ""
                            fallbackSmsNumber = ""
                            fallbackSmsMessage = ""
                            cleanVoiceSearchAttempts = 0
                            return
                        }
                    }
                    ensureRunner().postDelayed(this, 400L)
                    return
                }

                ensureRunner().postDelayed(this, 350L)
            }
        }, 400L)
    }

    private fun dispatchFallbackSmsAndClose() {
        val smsNum = fallbackSmsNumber.trim()
        val smsMsg = fallbackSmsMessage.trim()
        if (smsNum.isNotEmpty() && smsMsg.isNotEmpty()) {
            try {
                val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    getSystemService(SmsManager::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    SmsManager.getDefault()
                }
                smsManager?.sendTextMessage(smsNum, null, smsMsg, null, null)
                Log.i("SachuVoice", "No WhatsApp results found; sent SMS fallback to $smsNum")
                AndroidBridge.speakFromService(this, "Could not find WhatsApp contact; sent SMS instead.")
            } catch (e: Exception) {
                Log.e("SachuVoice", "SMS fallback failed: ${e.message}")
            }
        }
        pendingVoiceStage = 0
        pendingVoiceContact = ""
        fallbackSmsNumber = ""
        fallbackSmsMessage = ""
        cleanVoiceSearchAttempts = 0
        performGlobalNavigation("back")
    }

    private fun hasNoResultsFound(root: AccessibilityNodeInfo?): Boolean {
        if (root == null) return false
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited < 80) {
            val node = queue.removeFirst()
            visited++
            val txt = (node.text?.toString().orEmpty() + " " + node.contentDescription?.toString().orEmpty())
                .lowercase(Locale.ROOT)
            if (txt.contains("no results found") || txt.contains("no contacts found") || txt.contains("not found on whatsapp") || txt.contains("no chats, contacts")) {
                return true
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it) }
            }
        }
        return false
    }

    private fun findNodeByContentDescription(node: AccessibilityNodeInfo?, query: String): AccessibilityNodeInfo? {
        if (node == null) return null
        val desc = node.contentDescription?.toString()?.lowercase(Locale.ROOT) ?: ""
        if (desc.contains(query.lowercase(Locale.ROOT))) {
            return node
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val found = findNodeByContentDescription(child, query)
            if (found != null) return found
        }
        return null
    }

    fun scheduleVoiceNotePickerPoll() {
        if (!pendingVoiceNoteAutoSend) return
        if (!voiceNoteAutomationRunning.compareAndSet(false, true)) return

        ensureRunner().post {
            try {
                // 1. Wait up to 8s for WhatsApp contact picker / share screen to become active
                val pkgDeadline = System.currentTimeMillis() + 8000L
                var activeRoot: AccessibilityNodeInfo? = null
                while (System.currentTimeMillis() < pkgDeadline && pendingVoiceNoteAutoSend) {
                    if (!AndroidBridge.isMasterPowerOn(this@SachuAccessibilityService) ||
                        AndroidBridge.isDeviceLocked(this@SachuAccessibilityService)
                    ) {
                        clearVoiceNoteAutoSend()
                        return@post
                    }
                    val root = safeRoot()
                    val pkg = root?.packageName?.toString().orEmpty()
                    if (pkg == "com.whatsapp" || pkg == "com.whatsapp.w4b") {
                        activeRoot = root
                        break
                    }
                    try { Thread.sleep(250L) } catch (_: InterruptedException) { return@post }
                }

                if (activeRoot == null || !pendingVoiceNoteAutoSend) return@post
                try { Thread.sleep(600L) } catch (_: InterruptedException) { return@post }

                val targetContact = pendingVoiceNoteContact.trim()
                val lowerContact = targetContact.lowercase(Locale.ROOT)

                // Stage 1: On "Send to..." contact picker screen -> find and click Search icon
                if (pendingVoiceNoteStage <= 1) {
                    val root = safeRoot() ?: activeRoot
                    val searchNode = findMatchingActionNode(
                        root = root,
                        terms = listOf("search"),
                        idHints = listOf("menuitem_search", ":id/search", "search_icon", "toolbar_search", "search_bar"),
                        excludeTerms = listOf("voice", "camera", "status", "meta")
                    ) ?: findSearchTriggerNode(root)

                    if (searchNode != null) {
                        clickNodeOrAncestor(searchNode) || searchNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                        pendingVoiceNoteStage = 2
                        try { Thread.sleep(600L) } catch (_: InterruptedException) { return@post }
                    }
                }

                // Stage 2: Search EditText visible -> type pendingVoiceNoteContact, wait 1.0s, click first matching contact row
                if (pendingVoiceNoteStage == 2) {
                    var searchEdit: AccessibilityNodeInfo? = null
                    val editDeadline = System.currentTimeMillis() + 3500L
                    while (System.currentTimeMillis() < editDeadline && pendingVoiceNoteAutoSend) {
                        val root = safeRoot()
                        if (root != null) {
                            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                            searchEdit = if (focused != null && focused.isEditable) focused
                            else findSearchEditNode(root) ?: findEditableNode(root)
                            if (searchEdit != null) break
                        }
                        try { Thread.sleep(200L) } catch (_: InterruptedException) { return@post }
                    }

                    if (searchEdit != null && targetContact.isNotEmpty()) {
                        val args = Bundle().apply {
                            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, targetContact)
                        }
                        if (!searchEdit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                            clickNodeOrAncestor(searchEdit)
                            try { Thread.sleep(250L) } catch (_: InterruptedException) { return@post }
                            searchEdit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                        }

                        // Wait 1.0s for WhatsApp search results to filter
                        try { Thread.sleep(1000L) } catch (_: InterruptedException) { return@post }

                        val rowDeadline = System.currentTimeMillis() + 4000L
                        var rowClicked = false
                        while (System.currentTimeMillis() < rowDeadline && pendingVoiceNoteAutoSend) {
                            val root = safeRoot()
                            if (root != null) {
                                val contactRow = findVoiceNotePickerRow(root, lowerContact)
                                    ?: findContactRowNode(root, lowerContact)
                                    ?: findFirstWhatsAppChatRow(root)
                                if (contactRow != null && (clickNodeOrAncestor(contactRow) || contactRow.performAction(AccessibilityNodeInfo.ACTION_CLICK))) {
                                    rowClicked = true
                                    break
                                }
                            }
                            try { Thread.sleep(250L) } catch (_: InterruptedException) { return@post }
                        }
                        if (rowClicked) {
                            pendingVoiceNoteStage = 3
                            try { Thread.sleep(700L) } catch (_: InterruptedException) { return@post }
                        }
                    }
                }

                // Stage 3: Green Send FAB visible -> find and click green Send button
                if (pendingVoiceNoteStage == 3 || pendingVoiceNoteStage >= 2) {
                    val sendDeadline = System.currentTimeMillis() + 5000L
                    while (System.currentTimeMillis() < sendDeadline && pendingVoiceNoteAutoSend) {
                        val root = safeRoot()
                        if (root != null) {
                            val sendBtn = findMatchingActionNode(
                                root = root,
                                terms = listOf("send"),
                                idHints = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send", ":id/send", "send_button"),
                                excludeTerms = listOf("voice", "mic", "record", "emoji", "sticker", "camera", "search")
                            )
                            if (sendBtn != null &&
                                (clickNodeOrAncestor(sendBtn) || sendBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                            ) {
                                // Check for secondary confirmation send button
                                try { Thread.sleep(600L) } catch (_: InterruptedException) {}
                                val confirmRoot = safeRoot()
                                if (confirmRoot != null) {
                                    val dialogSend = findMatchingActionNode(
                                        root = confirmRoot,
                                        terms = listOf("send"),
                                        idHints = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send", ":id/send", "android:id/button1"),
                                        excludeTerms = listOf("voice", "mic", "record", "emoji", "sticker", "camera", "search", "send to")
                                    )
                                    if (dialogSend != null) {
                                        clickNodeOrAncestor(dialogSend) || dialogSend.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                                    }
                                }
                                clearVoiceNoteAutoSend()
                                Log.i(TAG, "Voice note 3-stage auto-send completed for $targetContact.")
                                return@post
                            }
                        }
                        try { Thread.sleep(250L) } catch (_: InterruptedException) { return@post }
                    }
                }

                clearVoiceNoteAutoSend()
                Log.w(TAG, "Voice note picker automation finished without locating Send button for $targetContact.")
            } catch (e: Exception) {
                clearVoiceNoteAutoSend()
                Log.e(TAG, "scheduleVoiceNotePickerPoll failed: ${e.message}")
            } finally {
                voiceNoteAutomationRunning.set(false)
            }
        }
    }

    private fun findVoiceNotePickerRow(
        node: AccessibilityNodeInfo?,
        lowerContact: String,
        depth: Int = 0
    ): AccessibilityNodeInfo? {
        if (node == null || depth > 25 || !node.isVisibleToUser) return null
        val cls = node.className?.toString().orEmpty()
        val isContainerOrLabel = cls.contains("RelativeLayout") ||
            cls.contains("LinearLayout") ||
            cls.contains("TextView")
        if (isContainerOrLabel && node.isEnabled && !node.isEditable) {
            val txt = node.text?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val desc = node.contentDescription?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val contactDigits = lowerContact.replace(Regex("[^0-9]"), "")
            val nodeDigits = (txt + " " + desc).replace(Regex("[^0-9]"), "")
            val isDigitMatch = contactDigits.length in 7..15 && nodeDigits.contains(contactDigits)
            val isTextMatch = lowerContact.isNotEmpty() && (txt.contains(lowerContact) || desc.contains(lowerContact))
            if (isTextMatch || isDigitMatch) {
                val rect = Rect()
                node.getBoundsInScreen(rect)
                if (rect.top > dp(90)) {
                    return node
                }
            }
        }
        for (i in 0 until node.childCount) {
            val found = findVoiceNotePickerRow(node.getChild(i), lowerContact, depth + 1)
            if (found != null) return found
        }
        return null
    }

    override fun onInterrupt() {
        cancelActivePlan()
    }

    private fun relaunchPendingPaymentApp() {
        val targetPkg = pendingPaymentPackage
        if (!targetPkg.isNullOrBlank()) {
            pendingPaymentPackage = null
            try {
                packageManager.getLaunchIntentForPackage(targetPkg)?.let { launchIntent ->
                    startActivity(launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to auto-launch payment app $targetPkg: ${e.message}")
            }
        }
    }

    override fun onUnbind(intent: Intent?): Boolean {
        relaunchPendingPaymentApp()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        relaunchPendingPaymentApp()
        cancelActivePlan()
        orderState = OrderState.IDLE
        FloatingHologramService.hide(this)
        runnerThread?.quitSafely()
        runnerThread = null
        runnerHandler = null
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    private fun ensureRunner(): Handler {
        val existing = runnerHandler
        if (existing != null && runnerThread?.isAlive == true) {
            return existing
        }
        val thread = HandlerThread("SachuActionRunner").apply { start() }
        val handler = Handler(thread.looper)
        runnerThread = thread
        runnerHandler = handler
        return handler
    }

    fun cancelActivePlan() {
        activePlanId += 1L
        pausedPipelineSteps = null
        pausedPipelineIndex = -1
        pausedPipelineResults = null
        pausedPipelineContext = null
        pausedPipelineDynamicLoop = false
        runnerHandler?.removeCallbacksAndMessages(null)
    }

    private fun isPlanCancelled(planId: Long): Boolean {
        return activePlanId != planId
    }

    private fun sleepCancellable(ms: Long, planId: Long): Boolean {
        val targetEnd = System.currentTimeMillis() + ms.coerceAtLeast(0L)
        while (System.currentTimeMillis() < targetEnd) {
            if (isPlanCancelled(planId)) return false
            val remaining = (targetEnd - System.currentTimeMillis()).coerceAtMost(120L)
            try {
                Thread.sleep(remaining)
            } catch (_: InterruptedException) {
                return false
            }
        }
        return !isPlanCancelled(planId)
    }

    fun performGlobalNavigation(action: String): Boolean {
        if (!AndroidBridge.isMasterPowerOn(this)) return false
        val code = when (action.lowercase(Locale.ROOT)) {
            "home" -> GLOBAL_ACTION_HOME
            "back" -> GLOBAL_ACTION_BACK
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings" -> GLOBAL_ACTION_QUICK_SETTINGS
            "split_screen" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN
            } else {
                return false
            }
            else -> return false
        }
        return performGlobalAction(code)
    }

    /**
     * Resolves a human-friendly app name or package name and launches it.
     */
    fun resolveAndOpenApp(appNameOrPackage: String, explicitPackage: String = ""): Triple<Boolean, String, String?> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return Triple(false, AndroidBridge.POWER_OFF_ERROR_MESSAGE, null)
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return Triple(false, AndroidBridge.LOCKED_ERROR_MESSAGE, null)
        }
        val cleanPkg = explicitPackage.trim()
        val cleanName = appNameOrPackage.trim()
        val lowerName = cleanName.lowercase(Locale.ROOT)

        val candidatePkg = when {
            cleanPkg.isNotEmpty() && packageManager.getLaunchIntentForPackage(cleanPkg) != null -> cleanPkg
            KNOWN_APP_PACKAGES.containsKey(lowerName) &&
                packageManager.getLaunchIntentForPackage(KNOWN_APP_PACKAGES[lowerName]!!) != null ->
                KNOWN_APP_PACKAGES[lowerName]!!
            cleanName.contains(".") && packageManager.getLaunchIntentForPackage(cleanName) != null -> cleanName
            else -> findInstalledPackageByName(if (cleanName.isNotEmpty()) cleanName else cleanPkg)
        }

        if (candidatePkg.isNullOrEmpty()) {
            val label = cleanName.ifEmpty { cleanPkg }
            return Triple(false, "App not found: $label.", null)
        }

        val launchIntent = packageManager.getLaunchIntentForPackage(candidatePkg)
            ?: return Triple(false, "Unable to launch $candidatePkg.", null)

        return try {
            launchIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
            )
            startActivity(launchIntent)
            val label = cleanName.ifEmpty { resolveAppLabel(candidatePkg) }
            Triple(true, "Opened $label.", candidatePkg)
        } catch (e: Exception) {
            Triple(false, "Failed to open $candidatePkg: ${e.message}", null)
        }
    }

    private fun findInstalledPackageByName(query: String): String? {
        val lower = query.trim().lowercase(Locale.ROOT)
        if (lower.isEmpty()) return null
        return try {
            val mainIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            val activities = packageManager.queryIntentActivities(mainIntent, 0)
            var partialMatch: String? = null
            for (info in activities) {
                val pkg = info.activityInfo.packageName
                val label = try {
                    info.loadLabel(packageManager).toString().lowercase(Locale.ROOT)
                } catch (_: Exception) {
                    pkg.lowercase(Locale.ROOT)
                }
                if (label == lower || pkg.lowercase(Locale.ROOT) == lower) {
                    return pkg
                }
                if (partialMatch == null && (label.contains(lower) || pkg.lowercase(Locale.ROOT).contains(lower))) {
                    partialMatch = pkg
                }
            }
            partialMatch
        } catch (e: Exception) {
            Log.e(TAG, "queryIntentActivities failed: ${e.message}")
            null
        }
    }

    private fun resolveAppLabel(packageName: String): String {
        return try {
            val appInfo = packageManager.getApplicationInfo(packageName, 0)
            packageManager.getApplicationLabel(appInfo).toString()
        } catch (_: Exception) {
            packageName
        }
    }

    private fun waitForPackageWindow(targetPackage: String?, timeoutMs: Long, planId: Long): Boolean {
        if (targetPackage.isNullOrEmpty()) {
            return sleepCancellable(1500L, planId)
        }
        val deadline = System.currentTimeMillis() + timeoutMs
        // Give the launch animation a brief head start
        if (!sleepCancellable(1000L, planId)) return false
        while (System.currentTimeMillis() < deadline) {
            if (isPlanCancelled(planId)) return false
            val rootPkg = try { rootInActiveWindow?.packageName?.toString() } catch (_: Exception) { null }
            if (rootPkg != null && rootPkg.equals(targetPackage, ignoreCase = true)) {
                // Allow UI controls to finish inflating
                return sleepCancellable(900L, planId)
            }
            if (!sleepCancellable(250L, planId)) return false
        }
        return !isPlanCancelled(planId)
    }

    /**
     * Locates a search button/bar by contentDescription/text/hint/viewId containing "search",
     * clicks it, injects query text via ACTION_SET_TEXT, and submits via IME_ACTION_SEARCH / Enter.
     */
    private fun tapSearchAndType(query: String, submit: Boolean, planId: Long): Pair<Boolean, String> {
        val cleanQuery = query.trim()
        if (cleanQuery.isEmpty()) return false to "Empty search query."

        // Step 1: Wait for a search icon, bar, or editable search input
        var searchNode: AccessibilityNodeInfo? = null
        val waitDeadline = System.currentTimeMillis() + 6500L
        while (System.currentTimeMillis() < waitDeadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            val root = safeRoot()
            if (root != null) {
                searchNode = findSearchTriggerNode(root)
                if (searchNode != null) break
            }
            if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
        }

        if (searchNode == null) {
            return false to "Could not find a Search button or search box on screen."
        }

        // Click search icon/container to open/focus search field
        if (!searchNode.isEditable || !searchNode.isFocused) {
            clickNodeOrAncestor(searchNode)
            if (!sleepCancellable(750L, planId)) return false to "Action plan cancelled."
        }

        // Step 2: Locate the active editable search field
        var editNode: AccessibilityNodeInfo? = null
        val editDeadline = System.currentTimeMillis() + 3500L
        while (System.currentTimeMillis() < editDeadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            val root = safeRoot()
            if (root != null) {
                val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                editNode = if (focused != null && focused.isEditable) focused
                else findSearchEditNode(root) ?: findEditableNode(root)
                if (editNode != null) break
            }
            if (!sleepCancellable(250L, planId)) return false to "Action plan cancelled."
        }

        if (editNode == null) {
            return false to "Opened Search, but could not find an editable input field."
        }

        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanQuery)
        }
        val textSet = editNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        if (!textSet) {
            // Try clicking to focus once more and retry ACTION_SET_TEXT
            editNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            clickNodeOrAncestor(editNode)
            if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
            if (!editNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                return false to "Failed to type '$cleanQuery' into search field."
            }
        }

        if (!submit) {
            return true to "Typed '$cleanQuery' into search."
        }

        if (!sleepCancellable(450L, planId)) return false to "Action plan cancelled."

        // Step 3: Submit via IME_ACTION_SEARCH / Enter
        var submitted = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            submitted = try {
                editNode.performAction(
                    AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id
                )
            } catch (_: Exception) {
                false
            }
        }

        if (!submitted) {
            // Fallback A: find an explicit "Search" submit button in the active window (not voice search)
            val root = safeRoot()
            if (root != null) {
                val submitBtn = findSearchSubmitButton(root)
                if (submitBtn != null) {
                    submitted = clickNodeOrAncestor(submitBtn)
                }
            }
        }

        if (!submitted) {
            // Fallback B: tap the first autocomplete suggestion matching the query (works reliably on YouTube)
            if (!sleepCancellable(450L, planId)) return false to "Action plan cancelled."
            val root = safeRoot()
            if (root != null) {
                val suggestion = findSearchSuggestion(root, cleanQuery)
                if (suggestion != null) {
                    submitted = clickNodeOrAncestor(suggestion)
                }
            }
        }

        if (!submitted) {
            // Fallback C: tap the bottom-right keyboard Enter / Search key position
            val dm = resources.displayMetrics
            tapAtSync(dm.widthPixels * 0.90f, dm.heightPixels * 0.91f)
            submitted = true
        }

        return submitted to if (submitted) "Searched for '$cleanQuery'." else "Typed '$cleanQuery', but could not submit search."
    }

    /**
     * Public convenience wrapper to click the N-th visible option/result immediately or after render.
     */
    fun clickNthOption(indexOneBased: Int): Pair<Boolean, String> {
        return clickNthResult(indexOneBased, activePlanId)
    }

    /**
     * Waits ~2.5s for search results to render, collects clickable video/result containers
     * (skipping top navigation/search bar and filter chips), and clicks the 1-based N-th result.
     */
    private fun clickNthResult(indexOneBased: Int, planId: Long): Pair<Boolean, String> {
        val targetIndex = indexOneBased.coerceIn(1, 20)
        // Wait ~2.5s for results to finish rendering
        if (!sleepCancellable(2500L, planId)) return false to "Action plan cancelled."

        val dm = resources.displayMetrics
        val minWidth = (dm.widthPixels * 0.55f).toInt()
        val minHeight = dp(68)
        val topCutoff = (dm.heightPixels * 0.14f).toInt()
        val bottomCutoff = (dm.heightPixels * 0.87f).toInt()

        var collected = emptyList<Pair<AccessibilityNodeInfo, Rect>>()
        val retryDeadline = System.currentTimeMillis() + 3500L
        while (System.currentTimeMillis() < retryDeadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            val root = safeRoot()
            if (root != null) {
                collected = collectResultContainers(root, minWidth, minHeight, topCutoff, bottomCutoff)
                if (collected.size >= targetIndex || collected.isNotEmpty()) break
            }
            if (!sleepCancellable(400L, planId)) return false to "Action plan cancelled."
        }

        if (collected.isEmpty()) {
            return false to "No clickable search results found on screen."
        }

        // Scroll forward if the requested N-th result is below the current viewport
        var remainingIdx = targetIndex
        var scrollAttempts = 0
        val seenSignatures = mutableSetOf<String>()

        while (scrollAttempts <= 3) {
            val fresh = mutableListOf<Pair<AccessibilityNodeInfo, Rect>>()
            for (item in collected) {
                val sig = nodeSignature(item.first, item.second)
                if (seenSignatures.add(sig)) {
                    fresh.add(item)
                }
            }
            if (fresh.size >= remainingIdx) {
                val (node, rect) = fresh[remainingIdx - 1]
                val clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                if (!clicked) {
                    tapAtSync(rect.exactCenterX(), rect.exactCenterY())
                }
                return true to "Opened result #$targetIndex."
            }
            remainingIdx -= fresh.size
            if (remainingIdx < 1) break
            scrollAttempts++
            if (scrollAttempts > 3) break
            val (scrolled, _) = scroll("down")
            if (!scrolled) break
            if (!sleepCancellable(1100L, planId)) return false to "Action plan cancelled."
            val root = safeRoot() ?: break
            collected = collectResultContainers(root, minWidth, minHeight, topCutoff, bottomCutoff)
        }

        return false to "Found only ${seenSignatures.size} result(s); could not open #$targetIndex."
    }

    /**
     * Waits ~3s for video playback to start, taps center of the player to show controls,
     * and either seeks the SeekBar forward/backward using ACTION_SET_PROGRESS or performs
     * sequential right-side/left-side double-tap gestures (10s per double-tap).
     */
    private fun seekVideoSeconds(seconds: Int, planId: Long): Pair<Boolean, String> {
        if (seconds == 0) return true to "No skip requested."
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return false to "Video seeking gestures require Android 7.0+."
        }

        // Wait ~3s for player & ad/buffer transition to start
        if (!sleepCancellable(3000L, planId)) return false to "Action plan cancelled."

        val dm = resources.displayMetrics
        val isLandscape = dm.widthPixels > dm.heightPixels
        val playerRect = findPlayerBounds()
        val centerX = playerRect?.exactCenterX() ?: (dm.widthPixels * 0.5f)
        val centerY = playerRect?.exactCenterY() ?: if (isLandscape) dm.heightPixels * 0.5f else dm.heightPixels * 0.23f

        // 1. Tap center of the player once to wake controls
        tapAtSync(centerX, centerY)
        if (!sleepCancellable(550L, planId)) return false to "Action plan cancelled."

        // 2. Try SeekBar ACTION_SET_PROGRESS if RangeInfo exposes a clear numeric scale
        val root = safeRoot()
        if (root != null) {
            val seekBar = findSeekBarNode(root)
            if (seekBar != null) {
                val range = seekBar.rangeInfo
                if (range != null && range.max > range.min) {
                    val span = range.max - range.min
                    val parsedDurationSec = parseDurationSeconds(seekBar.contentDescription?.toString().orEmpty())
                    val targetProgress: Float? = when {
                        // Direct second-based SeekBar scale
                        span >= 30f && parsedDurationSec == null ->
                            (range.current + seconds.toFloat()).coerceIn(range.min, range.max)
                        // Scale mapped using parsed duration from contentDescription
                        parsedDurationSec != null && parsedDurationSec > 0 -> {
                            val deltaRatio = seconds.toFloat() / parsedDurationSec.toFloat()
                            (range.current + deltaRatio * span).coerceIn(range.min, range.max)
                        }
                        else -> null
                    }
                    if (targetProgress != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        val args = Bundle().apply {
                            putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_PROGRESS_VALUE, targetProgress)
                        }
                        val ok = seekBar.performAction(
                            AccessibilityNodeInfo.AccessibilityAction.ACTION_SET_PROGRESS.id,
                            args
                        )
                        if (ok) {
                            val label = if (seconds > 0) "forward $seconds seconds" else "back ${abs(seconds)} seconds"
                            return true to "Seeked video $label."
                        }
                    }
                }
            }
        }

        // 3. Reliable fallback: sequential double-tap gestures (10s per double-tap)
        val forward = seconds > 0
        val doubleTaps = ceil(abs(seconds) / 10.0).toInt().coerceIn(1, 30)
        val tapX = if (playerRect != null) {
            if (forward) playerRect.left + playerRect.width() * 0.80f
            else playerRect.left + playerRect.width() * 0.20f
        } else {
            if (forward) dm.widthPixels * 0.80f else dm.widthPixels * 0.20f
        }

        var performed = 0
        for (i in 0 until doubleTaps) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            val ok = doubleTapAtSync(tapX, centerY)
            if (ok) performed++
            if (i < doubleTaps - 1) {
                if (!sleepCancellable(520L, planId)) return false to "Action plan cancelled."
            }
        }

        val jumped = performed * 10
        val dirWord = if (forward) "forward" else "back"
        return (performed > 0) to if (performed > 0) {
            "Skipped video $dirWord ${jumped} seconds."
        } else {
            "Could not dispatch double-tap seek gestures."
        }
    }

    fun clickByText(targetText: String, confirmed: Boolean = false): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val trimmed = targetText.trim()
        if (trimmed.isEmpty()) return false to "Empty target text."

        val lower = trimmed.lowercase(Locale.ROOT)
        if (!confirmed && SENSITIVE_KEYWORDS.any { lower.contains(it) }) {
            return false to "CONFIRMATION_REQUIRED:Action '$trimmed' requires explicit user confirmation."
        }

        val root = safeRoot() ?: return false to "No active window available."
        val matches = root.findAccessibilityNodeInfosByText(trimmed)
        if (!matches.isNullOrEmpty()) {
            for (node in matches) {
                if (clickNodeOrAncestor(node)) {
                    return true to "Clicked '$trimmed'."
                }
            }
        }

        // Fallback: match contentDescription case-insensitively
        val descMatch = findByContentDescription(root, lower)
        if (descMatch != null && clickNodeOrAncestor(descMatch)) {
            return true to "Clicked '$trimmed'."
        }

        return false to "Could not find clickable element matching '$trimmed'."
    }

    private fun clickByTextWithWait(targetText: String, confirmed: Boolean, planId: Long): Pair<Boolean, String> {
        val deadline = System.currentTimeMillis() + 3000L
        var lastResult = false to "Could not find '$targetText'."
        while (System.currentTimeMillis() < deadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            lastResult = clickByText(targetText, confirmed)
            if (lastResult.first || lastResult.second.startsWith("CONFIRMATION_REQUIRED:")) {
                return lastResult
            }
            if (!sleepCancellable(350L, planId)) return false to "Action plan cancelled."
        }
        return lastResult
    }

    fun inputText(text: String): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val root = safeRoot() ?: return false to "No active window available."
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        val target = focused ?: findEditableNode(root)
            ?: return false to "No editable text field found on screen."

        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return ok to if (ok) "Entered text." else "Failed to enter text into focused field."
    }

    private fun inputTextWithWait(text: String, planId: Long): Pair<Boolean, String> {
        val deadline = System.currentTimeMillis() + 2500L
        var lastResult = false to "No editable text field found on screen."
        while (System.currentTimeMillis() < deadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            lastResult = inputText(text)
            if (lastResult.first) return lastResult
            if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
        }
        return lastResult
    }

    fun scroll(direction: String): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val root = safeRoot() ?: return false to "No active window available."
        val scrollable = findScrollableNode(root)
            ?: return false to "No scrollable view found on screen."

        val action = when (direction.lowercase(Locale.ROOT)) {
            "down", "forward", "next" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            "up", "backward", "prev", "previous" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            else -> return false to "Unsupported scroll direction '$direction'."
        }
        val ok = scrollable.performAction(action)
        return ok to if (ok) "Scrolled $direction." else "Scroll $direction failed."
    }

    fun tapAt(x: Float, y: Float): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return false to "Coordinate tap requires Android 7.0+."
        }
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 80)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val ok = dispatchGesture(gesture, null, null)
        return ok to if (ok) "Tapped ($x, $y)." else "Gesture dispatch failed."
    }

    private fun tapAtSync(x: Float, y: Float): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 65)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGestureSync(gesture)
    }

    private fun doubleTapAtSync(x: Float, y: Float): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        val path1 = Path().apply { moveTo(x, y) }
        val path2 = Path().apply { moveTo(x + 2f, y + 1f) }
        val s1 = GestureDescription.StrokeDescription(path1, 0, 50)
        val s2 = GestureDescription.StrokeDescription(path2, 110, 50)
        val gesture = GestureDescription.Builder()
            .addStroke(s1)
            .addStroke(s2)
            .build()
        return dispatchGestureSync(gesture)
    }

    private fun dispatchGestureSync(gesture: GestureDescription): Boolean {
        val lock = Object()
        var done = false
        var success = false
        val dispatched = dispatchGesture(
            gesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    synchronized(lock) {
                        done = true
                        success = true
                        lock.notifyAll()
                    }
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    synchronized(lock) {
                        done = true
                        success = false
                        lock.notifyAll()
                    }
                }
            },
            mainHandler
        )
        if (!dispatched) return false
        synchronized(lock) {
            val deadline = System.currentTimeMillis() + 1200L
            while (!done && System.currentTimeMillis() < deadline) {
                try {
                    lock.wait(100L)
                } catch (_: InterruptedException) {
                    break
                }
            }
        }
        return success
    }

    /**
     * Executes a JSON array (or `{ "steps": [...] }`) asynchronously on the dedicated HandlerThread
     * with live status callbacks for TTS/WebView HUD updates.
     */
    fun executeActionPlanAsync(
        json: String,
        onStatus: (JSONObject) -> Unit
    ): Pair<Boolean, Int> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to 0
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            onStatus(
                JSONObject().apply {
                    put("phase", "step_failed")
                    put("ok", false)
                    put("locked", true)
                    put("message", AndroidBridge.LOCKED_ERROR_MESSAGE)
                    put("speak", AndroidBridge.LOCKED_ERROR_MESSAGE)
                }
            )
            return false to 0
        }
        val steps = parseStepsArray(json) ?: return false to 0
        if (steps.length() == 0) return false to 0

        cancelActivePlan()
        val planId = activePlanId
        lastStatusCallback = onStatus
        val total = steps.length()
        val handler = ensureRunner()

        handler.post {
            runPipelineFromIndex(
                steps = steps,
                startIndex = 0,
                planId = planId,
                results = JSONArray(),
                ctx = PlanContext(),
                initialDynamicLoop = false,
                onStatus = onStatus
            )
        }

        return true to total
    }

    private fun isSendStepType(type: String): Boolean {
        return type in setOf(
            "send_whatsapp_message",
            "send_whatsapp_media",
            "send_sms",
            "send_email",
            "send_whatsapp_direct",
            "send_whatsapp_voice_note"
        )
    }

    private fun buildApprovalMetadata(step: JSONObject, type: String): JSONObject {
        val rawContact = step.optString("contact")
            .ifEmpty { step.optString("contactName") }
            .ifEmpty { step.optString("recipient") }
            .ifEmpty { step.optString("to") }
            .ifEmpty { step.optString("name") }
            .trim()
        val rawText = step.optString("text")
            .ifEmpty { step.optString("body") }
            .ifEmpty { step.optString("message") }
            .ifEmpty { step.optString("inputText") }
            .ifEmpty { step.optString("spokenMessage") }
            .ifEmpty { step.optString("caption") }
            .trim()
        val subject = step.optString("subject").trim()
        val mediaType = step.optString("mediaType", "photo").trim().lowercase(Locale.ROOT).ifEmpty { "photo" }

        val (appLabel, approvalType, attachmentLabel) = when (type) {
            "send_whatsapp_media" -> Triple(
                "WhatsApp",
                "media",
                if (mediaType == "file") "Recent downloaded file"
                else "Captured ${AndroidBridge.lastCapturedPhotoLens} camera photo"
            )
            "send_sms" -> Triple("Messages (SMS)", "sms", "")
            "send_email" -> Triple("Gmail", "email", "")
            else -> Triple("WhatsApp", "whatsapp", "")
        }

        return JSONObject().apply {
            put("approvalType", approvalType)
            put("app", appLabel)
            put("recipient", rawContact.ifEmpty { "Recipient" })
            put("message", rawText)
            if (subject.isNotEmpty()) put("subject", subject)
            if (type == "send_whatsapp_media") {
                put("mediaType", mediaType)
                put("attachmentLabel", attachmentLabel)
            }
        }
    }

    private fun runPipelineFromIndex(
        steps: JSONArray,
        startIndex: Int,
        planId: Long,
        results: JSONArray,
        ctx: PlanContext,
        initialDynamicLoop: Boolean,
        onStatus: (JSONObject) -> Unit
    ) {
        val total = steps.length()
        var allOk = true
        var triggeredDynamicLoop = initialDynamicLoop

        for (i in startIndex until total) {
            if (isPlanCancelled(planId)) {
                onStatus(
                    JSONObject().apply {
                        put("phase", "cancelled")
                        put("step", i)
                        put("total", total)
                        put("ok", false)
                        put("message", "Previous action plan cancelled.")
                    }
                )
                return
            }

            val step = steps.optJSONObject(i) ?: continue
            val type = resolveStepType(step)
            if (type == "read_screen_and_decide") {
                triggeredDynamicLoop = true
            }

            // Pause immediately BEFORE any outgoing send step so the user sees Recipient + Payload in Grant & Send
            if (isSendStepType(type)) {
                val meta = buildApprovalMetadata(step, type)
                pausedPipelineSteps = steps
                pausedPipelineIndex = i
                pausedPipelinePlanId = planId
                pausedPipelineResults = results
                pausedPipelineContext = ctx
                pausedPipelineDynamicLoop = triggeredDynamicLoop
                lastStatusCallback = onStatus

                AndroidBridge.bringMainActivityToFront(this)

                val statusObj = JSONObject().apply {
                    put("phase", "approval_required")
                    put("step", i + 1)
                    put("total", total)
                    put("type", type)
                    put("ok", true)
                    put(
                        "message",
                        "Paused at step ${i + 1}/$total for user permission to send via ${meta.optString("app")}."
                    )
                    val keys = meta.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        put(k, meta.get(k))
                    }
                }
                onStatus(statusObj)
                return
            }

            // If the next step requires live online results and device is offline, stop cleanly before failing/hanging
            if ((type == "click_nth_result" || type == "seek_video_seconds" ||
                    type == "youtube_click_video" || type == "youtube_skip_seconds") &&
                !AndroidBridge.checkNetworkAvailable(this)
            ) {
                val offlineMsg = if (ctx.lastAppName.isNotEmpty() && ctx.lastSearchQuery.isNotEmpty()) {
                    "I opened ${ctx.lastAppName} and searched for ${ctx.lastSearchQuery}, but you are offline so I stopped here until your internet connection returns."
                } else if (ctx.lastAppName.isNotEmpty()) {
                    "I opened ${ctx.lastAppName}, but you are offline so I stopped here until your internet connection returns."
                } else {
                    "You are offline, so I stopped before loading online results until your internet connection returns."
                }
                onStatus(
                    JSONObject().apply {
                        put("phase", "plan_complete")
                        put("step", i + 1)
                        put("total", total)
                        put("type", type)
                        put("ok", true)
                        put("offlineStopped", true)
                        put("message", offlineMsg)
                        put("speak", offlineMsg)
                        put("results", results)
                    }
                )
                return
            }

            val (ok, message, extraJson) = executeSingleStep(step, type, planId, ctx)
            results.put(
                JSONObject().apply {
                    put("step", i)
                    put("type", type)
                    put("ok", ok)
                    put("message", message)
                }
            )

            // After searching inside an online app while offline, stop right here if further online steps remain
            if (ok && (type == "tap_search_and_type" || type == "youtube_search") &&
                !AndroidBridge.checkNetworkAvailable(this)
            ) {
                var hasOnlineFollowUp = false
                for (j in (i + 1) until total) {
                    val nextObj = steps.optJSONObject(j) ?: continue
                    val nextType = resolveStepType(nextObj)
                    if (nextType in setOf("click_nth_result", "seek_video_seconds", "youtube_click_video", "youtube_skip_seconds")) {
                        hasOnlineFollowUp = true
                        break
                    }
                }
                val isOnlineApp = ctx.lastAppName.isEmpty() ||
                    ONLINE_APPS.contains(ctx.lastAppName.lowercase(Locale.ROOT))
                if (hasOnlineFollowUp || isOnlineApp) {
                    val appLabel = ctx.lastAppName.ifEmpty { "the app" }
                    val queryLabel = ctx.lastSearchQuery.ifEmpty { step.optString("query") }
                    val offlineMsg = "I opened $appLabel and searched for $queryLabel, but you are offline so I stopped here until your internet connection returns."
                    onStatus(
                        JSONObject().apply {
                            put("phase", "plan_complete")
                            put("step", i + 1)
                            put("total", total)
                            put("type", type)
                            put("ok", true)
                            put("offlineStopped", true)
                            put("message", offlineMsg)
                            put("speak", offlineMsg)
                            put("results", results)
                        }
                    )
                    return
                }
            }

            val statusObj = JSONObject().apply {
                put("phase", if (ok) "step_done" else "step_failed")
                put("step", i + 1)
                put("total", total)
                put("type", type)
                put("ok", ok)
                put("message", message)
                if (extraJson != null) {
                    val keys = extraJson.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        if (!has(k)) put(k, extraJson.get(k))
                    }
                }
            }
            onStatus(statusObj)

            if (!ok) {
                allOk = false
                break
            }

            if (i < total - 1 && type in setOf(
                    "open_camera", "switch_selfie", "capture_photo",
                    "open_app", "youtube_search", "youtube_click_video",
                    "toggle_setting", "set_alarm_timer", "system_back_home"
                )
            ) {
                val delayMs = when (type) {
                    "capture_photo" -> 1200L
                    "open_camera" -> 1800L
                    "youtube_search", "youtube_click_video" -> 1300L
                    "open_app", "system_back_home" -> 1200L
                    else -> 900L
                }
                if (!sleepCancellable(delayMs, planId)) {
                    onStatus(
                        JSONObject().apply {
                            put("phase", "cancelled")
                            put("step", i + 1)
                            put("total", total)
                            put("ok", false)
                            put("message", "Previous action plan cancelled.")
                        }
                    )
                    return
                }
            }
        }

        if (!isPlanCancelled(planId) && !(triggeredDynamicLoop && allOk)) {
            onStatus(
                JSONObject().apply {
                    put("phase", "plan_complete")
                    put("total", total)
                    put("ok", allOk)
                    put("results", results)
                    put(
                        "message",
                        if (allOk) "Executed all $total action step(s) cleanly."
                        else "Stopped before completing all steps."
                    )
                }
            )
        }
    }

    /**
     * Resumes (or cancels) a multi-step action pipeline paused at an approval_required send step.
     */
    fun resumeActionPipeline(
        approved: Boolean,
        onStatus: (JSONObject) -> Unit
    ): Pair<Boolean, String> {
        val steps = pausedPipelineSteps
        val idx = pausedPipelineIndex
        val planId = pausedPipelinePlanId
        val results = pausedPipelineResults ?: JSONArray()
        val ctx = pausedPipelineContext ?: PlanContext()
        val dynamicLoop = pausedPipelineDynamicLoop

        pausedPipelineSteps = null
        pausedPipelineIndex = -1
        pausedPipelineResults = null
        pausedPipelineContext = null
        pausedPipelineDynamicLoop = false

        if (steps == null || idx < 0 || idx >= steps.length() || isPlanCancelled(planId)) {
            return false to "No pending paused action step found to resume."
        }

        lastStatusCallback = onStatus
        val total = steps.length()
        val step = steps.optJSONObject(idx)
            ?: return false to "Paused step payload missing."
        val type = resolveStepType(step)

        if (!approved) {
            onStatus(
                JSONObject().apply {
                    put("phase", "cancelled")
                    put("step", idx + 1)
                    put("total", total)
                    put("type", type)
                    put("ok", false)
                    put("message", "Cancelled sending step ${idx + 1}/$total.")
                }
            )
            return true to "Cancelled pending send step."
        }

        val handler = ensureRunner()
        handler.post {
            if (isPlanCancelled(planId)) return@post

            val (ok, message, extraJson) = executePausedSendStep(step, type, planId)
            results.put(
                JSONObject().apply {
                    put("step", idx)
                    put("type", type)
                    put("ok", ok)
                    put("message", message)
                }
            )

            val stepStatus = JSONObject().apply {
                put("phase", if (ok) "step_done" else "step_failed")
                put("step", idx + 1)
                put("total", total)
                put("type", type)
                put("ok", ok)
                put("message", message)
                if (extraJson != null) {
                    val keys = extraJson.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        if (!has(k)) put(k, extraJson.get(k))
                    }
                }
            }
            onStatus(stepStatus)

            if (!ok) {
                onStatus(
                    JSONObject().apply {
                        put("phase", "plan_complete")
                        put("total", total)
                        put("ok", false)
                        put("results", results)
                        put("message", message)
                    }
                )
                return@post
            }

            if (idx + 1 < total) {
                if (!sleepCancellable(1400L, planId)) return@post
                runPipelineFromIndex(
                    steps = steps,
                    startIndex = idx + 1,
                    planId = planId,
                    results = results,
                    ctx = ctx,
                    initialDynamicLoop = dynamicLoop,
                    onStatus = onStatus
                )
            } else {
                onStatus(
                    JSONObject().apply {
                        put("phase", "plan_complete")
                        put("total", total)
                        put("ok", true)
                        put("results", results)
                        put("message", message)
                    }
                )
            }
        }

        return true to "Permission granted; dispatching step ${idx + 1}/$total."
    }

    /**
     * Synchronous runner preserved for legacy `runPilotAction` calls.
     */
    fun runPilotSteps(json: String): String {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val results = JSONArray()
        return try {
            val steps = parseStepsArray(json) ?: return JSONObject().apply {
                put("ok", false)
                put("error", "Invalid action plan JSON.")
            }.toString()

            val planId = activePlanId
            val ctx = PlanContext()
            var allOk = true
            for (i in 0 until steps.length()) {
                val step = steps.optJSONObject(i) ?: continue
                val type = resolveStepType(step)
                val (ok, message, _) = executeSingleStep(step, type, planId, ctx)
                results.put(
                    JSONObject().apply {
                        put("step", i)
                        put("type", type)
                        put("ok", ok)
                        put("message", message)
                    }
                )
                if (!ok) {
                    allOk = false
                    break
                }
            }

            JSONObject().apply {
                put("ok", allOk)
                put("results", results)
            }.toString()
        } catch (e: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("error", e.message ?: "Failed to execute pilot action.")
                put("results", results)
            }.toString()
        }
    }

    private fun parseStepsArray(json: String): JSONArray? {
        return try {
            val trimmed = json.trim()
            if (trimmed.startsWith("[")) {
                JSONArray(trimmed)
            } else {
                val obj = JSONObject(trimmed)
                obj.optJSONArray("steps") ?: JSONArray().put(obj)
            }
        } catch (e: Exception) {
            Log.e(TAG, "parseStepsArray error: ${e.message}")
            null
        }
    }

    private fun resolveStepType(step: JSONObject): String {
        val raw = step.optString("type").ifEmpty { step.optString("action") }
        return raw.trim().lowercase(Locale.ROOT)
    }

    private fun executePausedSendStep(
        step: JSONObject,
        type: String,
        planId: Long
    ): Triple<Boolean, String, JSONObject?> {
        return when (type) {
            "send_whatsapp_media" -> {
                val contact = step.optString("contact")
                    .ifEmpty { step.optString("recipient") }
                    .ifEmpty { step.optString("to") }
                    .ifEmpty { step.optString("name") }
                val uri = AndroidBridge.lastCapturedPhotoUri ?: queryLatestImageUri()
                val (ok, msg) = if (uri == null) {
                    false to "No captured photo or recent image found to send on WhatsApp."
                } else {
                    shareSpecificImageUriOnWhatsApp(uri, contact, planId)
                }
                Triple(ok, msg, null)
            }
            "send_whatsapp_message", "send_whatsapp_direct" -> {
                val contactName = step.optString("contact")
                    .ifEmpty { step.optString("contactName") }
                    .ifEmpty { step.optString("recipient") }
                    .ifEmpty { step.optString("to") }
                val msgText = step.optString("text")
                    .ifEmpty { step.optString("message") }
                    .ifEmpty { step.optString("inputText") }
                    .ifEmpty { step.optString("spokenMessage") }
                val deepResult = AndroidBridge.tryWhatsAppDeepLinkFromService(this, contactName, msgText)
                val (ok, msg) = if (deepResult != null && deepResult.first) {
                    sleepCancellable(2400L, planId)
                    deepResult
                } else {
                    executeWhatsAppUiChainBlocking(contactName, msgText, planId)
                }
                Triple(ok, msg, null)
            }
            "send_whatsapp_voice_note" -> {
                val contactName = step.optString("contactName")
                    .ifEmpty { step.optString("contact") }
                    .ifEmpty { step.optString("recipient") }
                val spokenMessage = step.optString("spokenMessage")
                    .ifEmpty { step.optString("message") }
                    .ifEmpty { step.optString("text") }
                val (ok, msg) = AndroidBridge.sendWhatsAppVoiceNoteFromService(this, contactName, spokenMessage)
                Triple(ok, msg, null)
            }
            "send_sms" -> {
                val contact = step.optString("contact")
                    .ifEmpty { step.optString("recipient") }
                    .ifEmpty { step.optString("to") }
                val msgText = step.optString("text")
                    .ifEmpty { step.optString("message") }
                    .ifEmpty { step.optString("body") }
                val (ok, msg) = AndroidBridge.sendSmsFromService(this, contact, msgText)
                Triple(ok, msg, null)
            }
            "send_email" -> {
                val recipient = step.optString("recipient")
                    .ifEmpty { step.optString("contact") }
                    .ifEmpty { step.optString("to") }
                val subject = step.optString("subject").ifEmpty { "Message from Sachu AI" }
                val body = step.optString("body")
                    .ifEmpty { step.optString("text") }
                    .ifEmpty { step.optString("message") }
                val (ok, msg) = sendEmailViaGmail(recipient, subject, body, planId)
                Triple(ok, msg, null)
            }
            else -> Triple(false, "Unsupported send step type: $type", null)
        }
    }

    private fun executeSingleStep(
        step: JSONObject,
        type: String,
        planId: Long,
        ctx: PlanContext
    ): Triple<Boolean, String, JSONObject?> {
        val confirmed = step.optBoolean("confirmed", false)
        return when (type) {
            "global", "system_back_home" -> {
                val action = step.optString("intent").ifEmpty { step.optString("action", "HOME") }
                val ok = performGlobalNavigation(action)
                Triple(ok, if (ok) "Performed navigation action '$action'." else "Navigation action '$action' failed.", null)
            }
            "open_app" -> {
                val appName = step.optString("appName").ifEmpty { step.optString("app") }
                val pkg = step.optString("packageName").ifEmpty { step.optString("package") }
                val (ok, msg, resolvedPkg) = resolveAndOpenApp(appName, pkg)
                if (ok) {
                    ctx.lastAppName = appName.ifEmpty {
                        if (!resolvedPkg.isNullOrEmpty()) resolveAppLabel(resolvedPkg) else ""
                    }
                    waitForPackageWindow(resolvedPkg, 4500L, planId)
                }
                Triple(ok, msg, null)
            }
            "youtube_search" -> {
                val query = step.optString("query").ifEmpty { step.optString("text") }
                val activePkg = safeRoot()?.packageName?.toString().orEmpty()
                if (activePkg != "com.google.android.youtube") {
                    val (opened, openMsg, resolvedPkg) = resolveAndOpenApp("YouTube", "com.google.android.youtube")
                    if (!opened) {
                        return Triple(false, openMsg, null)
                    }
                    ctx.lastAppName = "YouTube"
                    waitForPackageWindow(resolvedPkg ?: "com.google.android.youtube", 4500L, planId)
                    if (!sleepCancellable(1200L, planId)) {
                        return Triple(false, "Action plan cancelled.", null)
                    }
                }
                val (ok, msg) = tapSearchAndType(query, step.optBoolean("submit", true), planId)
                if (ok) {
                    ctx.lastAppName = "YouTube"
                    ctx.lastSearchQuery = query
                }
                Triple(ok, msg, null)
            }
            "youtube_click_video", "click_nth_result" -> {
                val idx = step.optInt("index", 1)
                val (ok, msg) = clickNthResult(idx, planId)
                Triple(ok, msg, null)
            }
            "youtube_skip_seconds", "seek_video_seconds" -> {
                val secs = step.optInt("seconds", 60)
                val (ok, msg) = seekVideoSeconds(secs, planId)
                Triple(ok, msg, null)
            }
            "tap_search_and_type" -> {
                val query = step.optString("query").ifEmpty { step.optString("text") }
                val submit = step.optBoolean("submit", true)
                val (ok, msg) = tapSearchAndType(query, submit, planId)
                if (ok) {
                    ctx.lastSearchQuery = query
                }
                Triple(ok, msg, null)
            }
            "toggle_setting" -> {
                val setting = step.optString("setting").ifEmpty { step.optString("target") }
                val state = step.optString("state").ifEmpty { step.optString("value", "on") }
                val (ok, msg) = AndroidBridge.toggleSettingStatic(this, setting, state)
                Triple(ok, msg, null)
            }
            "set_alarm_timer" -> {
                val mode = step.optString("mode").ifEmpty { step.optString("typeHint") }
                val secs = step.optInt("secondsFromNow", 0)
                val hour = step.optInt("hour", 7)
                val minute = step.optInt("minute", 0)
                val label = step.optString("label")
                val (ok, msg) = AndroidBridge.setAlarmOrTimerStatic(this, mode, secs, hour, minute, label)
                Triple(ok, msg, null)
            }
            "click_text" -> {
                val (ok, msg) = clickByTextWithWait(step.optString("text"), confirmed, planId)
                Triple(ok, msg, null)
            }
            "type_text", "input_text" -> {
                val (ok, msg) = inputTextWithWait(step.optString("text"), planId)
                Triple(ok, msg, null)
            }
            "scroll" -> {
                val (ok, msg) = scroll(step.optString("direction", "down"))
                Triple(ok, msg, null)
            }
            "tap" -> {
                val (ok, msg) = tapAt(step.optDouble("x", 0.0).toFloat(), step.optDouble("y", 0.0).toFloat())
                Triple(ok, msg, null)
            }
            "wait_ms", "wait" -> {
                val ms = step.optLong("ms", 800L).coerceIn(100L, 15_000L)
                val finished = sleepCancellable(ms, planId)
                Triple(finished, if (finished) "Waited ${ms}ms." else "Wait interrupted.", null)
            }
            "prepare_delete_recent_file" -> {
                val category = step.optString("category", "any")
                val folder = step.optString("folder", "Download")
                val jsonStr = AndroidBridge.prepareDeleteRecentFileStatic(this, category, folder)
                val parsed = try { JSONObject(jsonStr) } catch (_: Exception) { JSONObject() }
                val ok = parsed.optBoolean("ok", false)
                val speakMsg = parsed.optString("speak").ifEmpty { parsed.optString("message", "Checked recent downloads.") }
                Triple(ok, speakMsg, parsed)
            }
            "open_camera" -> {
                val (ok, msg) = openCamera()
                Triple(ok, msg, null)
            }
            "switch_selfie" -> {
                val (ok, msg) = switchToSelfieCamera(planId)
                Triple(ok, msg, null)
            }
            "capture_photo" -> {
                val requestedLens = step.optString("camera").ifEmpty { step.optString("lens") }.trim()
                val activePkg = safeRoot()?.packageName?.toString().orEmpty().lowercase(Locale.ROOT)
                val (ok, msg) = if (requestedLens.isNotEmpty() || !activePkg.contains("camera")) {
                    capturePhotoViaBridgeActivity(requestedLens.ifEmpty { "rear" }, planId)
                } else {
                    captureCameraPhoto(planId)
                }
                Triple(ok, msg, null)
            }
            "send_whatsapp_media",
            "send_whatsapp_message",
            "send_whatsapp_direct",
            "send_whatsapp_voice_note",
            "send_sms",
            "send_email" -> executePausedSendStep(step, type, planId)
            "capture_gallery_photo" -> {
                val lens = step.optString("lens", "back")
                val saveToGallery = step.optBoolean("saveToGallery", true)
                val shareContact = step.optString("shareToWhatsAppContact")
                    .ifEmpty { step.optString("contact") }
                val (ok, msg) = launchDirectGalleryCapture(lens, saveToGallery, shareContact)
                Triple(ok, msg, null)
            }
            "call_and_speak_relay" -> {
                val contactName = step.optString("contactName")
                    .ifEmpty { step.optString("contact") }
                val spokenMessage = step.optString("spokenMessage")
                    .ifEmpty { step.optString("message") }
                    .ifEmpty { step.optString("text") }
                val (ok, msg) = executeCallAndSpeakRelay(contactName, spokenMessage, planId)
                Triple(ok, msg, null)
            }
            "order_food_or_product" -> {
                val platform = step.optString("platform", "swiggy")
                val itemQuery = step.optString("itemQuery").ifEmpty { step.optString("query") }
                val (ok, msg) = startAutonomousOrderAsync(platform, itemQuery)
                Triple(ok, msg, null)
            }
            "book_travel_or_ride" -> {
                val mode = step.optString("travelMode", "bus")
                val origin = step.optString("origin")
                val destination = step.optString("destination")
                val travelDate = step.optString("travelDate", "Today")
                val preferredPkg = step.optString("preferredPackage")
                val passengerJson = step.optString("passengerJson", "{}")
                val (ok, msg) = startTravelBookingAsync(
                    mode = mode,
                    origin = origin,
                    destination = destination,
                    travelDate = travelDate,
                    preferredPackage = preferredPkg,
                    passengerJson = passengerJson
                )
                Triple(ok, msg, null)
            }
            "ui_interact" -> {
                val resJson = performDynamicAction(step.toString())
                val parsed = try { JSONObject(resJson) } catch (_: Exception) { JSONObject() }
                Triple(parsed.optBoolean("ok", false), parsed.optString("message", "UI interaction finished."), null)
            }
            "read_screen_and_decide" -> {
                val goal = step.optString("goal").ifEmpty { step.optString("text") }
                val nodesJson = getScreenNodesJson()
                val cb = lastStatusCallback
                cb?.invoke(
                    JSONObject().apply {
                        put("phase", "screen_decide_request")
                        put("goal", goal)
                        put("screenNodes", nodesJson)
                        put("ok", true)
                        put("message", "Inspecting screen to complete: $goal")
                    }
                )
                Triple(true, "Screen inspection started for: $goal", null)
            }
            else -> Triple(false, "Unknown action step type: '$type'.", null)
        }
    }

    // --- Universal Autonomous Agent Helpers ---

    fun isAnyTaskActive(): Boolean {
        return activePlanId != 0L ||
            orderState != OrderState.IDLE ||
            travelState != TravelState.IDLE ||
            pendingVoiceStage > 0 ||
            pendingVoiceNoteAutoSend ||
            pendingWhatsAppAutoSend ||
            !pendingAutoSendText.isNullOrBlank() ||
            voiceNoteAutomationRunning.get()
    }

    fun isAwaitingOrderConfirmation(): Boolean {
        return orderState == OrderState.AWAITING_ORDER_CONFIRMATION &&
            System.currentTimeMillis() <= orderConfirmationExpiryMs
    }

    private fun resolveOrderPlatformTarget(platform: String): Triple<String, String, String> {
        return when (platform.trim().lowercase(Locale.ROOT)) {
            "zomato" -> Triple("zomato", "Zomato", "com.application.zomato")
            "amazon" -> Triple("amazon", "Amazon", "in.amazon.mShop.android.shopping")
            "flipkart" -> Triple("flipkart", "Flipkart", "com.flipkart.android")
            else -> Triple("swiggy", "Swiggy", "in.swiggy.android")
        }
    }

    /**
     * Launches Swiggy/Zomato/Amazon/Flipkart with the translucent top-right floating hologram,
     * searches `query`, waits 3s, scrapes the top visible title/rating/price (`₹...`),
     * speaks the confirmation prompt using the active Sir/Ma'am voice, and enters
     * AWAITING_ORDER_CONFIRMATION listening via SpeechRecognizer.
     */
    fun startAutonomousOrderAsync(platform: String, query: String): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val cleanQuery = query.trim()
        if (cleanQuery.isEmpty()) {
            return false to "Item query is required."
        }

        val (canonicalPlatform, label, pkg) = resolveOrderPlatformTarget(platform)
        val honorific = AndroidBridge.getActiveHonorificLabel(this)

        cancelActivePlan()
        val planId = activePlanId
        orderState = OrderState.SCANNING
        pendingOrderPlatform = canonicalPlatform
        pendingOrderQuery = cleanQuery
        pendingOrderItemTitle = ""
        pendingOrderShopName = ""
        pendingOrderPrice = ""

        FloatingHologramService.show(
            context = this,
            caption = "SCANNING $label",
            state = FloatingHologramService.OverlayState.SCANNING,
            listenContinuously = true
        )

        val handler = ensureRunner()
        handler.post {
            val (opened, openMsg, resolvedPkg) = resolveAndOpenApp(label, pkg)
            if (!opened) {
                orderState = OrderState.IDLE
                FloatingHologramService.speakAndListen(
                    this,
                    "$honorific, I could not open $label. $openMsg",
                    listenAfter = false
                )
                return@post
            }

            if (!waitForPackageWindow(resolvedPkg ?: pkg, 6000L, planId)) {
                orderState = OrderState.IDLE
                FloatingHologramService.hide(this)
                return@post
            }

            val (searched, searchMsg) = tapSearchAndType(cleanQuery, submit = true, planId = planId)
            if (!searched) {
                orderState = OrderState.IDLE
                FloatingHologramService.speakAndListen(
                    this,
                    "$honorific, I opened $label, but $searchMsg",
                    listenAfter = false
                )
                return@post
            }

            // Wait 3 seconds for restaurant/product listings to render
            if (!sleepCancellable(3000L, planId)) {
                orderState = OrderState.IDLE
                FloatingHologramService.hide(this)
                return@post
            }

            val root = safeRoot()
            val scraped = if (root != null) {
                scrapeTopOrderListing(root, cleanQuery, label)
            } else {
                ScrapedOrderListing(cleanQuery, label, "", "the listed price")
            }

            pendingOrderItemTitle = scraped.itemTitle
            pendingOrderShopName = scraped.shopName
            pendingOrderPrice = scraped.price
            orderState = OrderState.AWAITING_ORDER_CONFIRMATION
            orderConfirmationExpiryMs = System.currentTimeMillis() + 90_000L

            lastStatusCallback?.invoke(
                JSONObject().apply {
                    put("phase", "entity_update")
                    put("ok", true)
                    put("shopName", scraped.shopName)
                    put("itemQuery", cleanQuery)
                }
            )

            FloatingHologramService.updateState(
                this,
                FloatingHologramService.OverlayState.AWAITING_CONFIRM,
                FloatingHologramService.CAPTION_AWAITING_CONFIRM
            )

            val ratingSnippet = if (scraped.rating.isNotBlank()) " (rated ${scraped.rating})" else ""
            val prompt =
                "$honorific, ${scraped.itemTitle} is available from ${scraped.shopName}$ratingSnippet for ${scraped.price}. Shall I add it to cart and proceed to order for your current location?"
            FloatingHologramService.speakAndListen(this, prompt, listenAfter = true)
        }

        return true to "Launching $label to scan nearby options for $cleanQuery, $honorific."
    }

    private fun scrapeTopOrderListing(
        root: AccessibilityNodeInfo,
        query: String,
        platformLabel: String
    ): ScrapedOrderListing {
        val texts = mutableListOf<Pair<Int, String>>()
        val priceRegex = Regex("(?:₹|Rs\\.?|INR)\\s*\\d[\\d,]*(?:\\.\\d{1,2})?", RegexOption.IGNORE_CASE)
        val ratingRegex = Regex("\\b[1-5]\\.\\d\\b")
        val minTop = dp(90)

        fun collect(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 28 || texts.size > 160 || !node.isVisibleToUser) return
            if (!node.isEditable) {
                val t = node.text?.toString()?.trim().orEmpty()
                val d = node.contentDescription?.toString()?.trim().orEmpty()
                val combined = if (t.length >= d.length) t else d
                if (combined.length in 2..120) {
                    val rect = Rect()
                    node.getBoundsInScreen(rect)
                    if (rect.top >= minTop) {
                        texts.add(rect.top to combined)
                    }
                }
            }
            for (i in 0 until node.childCount) {
                collect(node.getChild(i), depth + 1)
            }
        }
        collect(root, 0)
        texts.sortBy { it.first }

        val ignoredLabels = setOf(
            "filter", "filters", "sort", "sort by", "search", "back", "clear", "add",
            "added", "cart", "view cart", "home", "offers", "rating", "delivery", "sponsored",
            "ad", "prime", "plus", "assured", "menu", "veg", "non-veg", "bestseller"
        )
        val queryTokens = query.lowercase(Locale.ROOT)
            .split(Regex("\\s+"))
            .filter { it.length >= 3 }

        var foundPrice = ""
        var foundRating = ""
        var bestItem = ""
        var bestShop = ""

        for ((_, raw) in texts) {
            val clean = raw.replace(Regex("\\s+"), " ").trim()
            val lower = clean.lowercase(Locale.ROOT)
            if (ignoredLabels.contains(lower)) continue

            if (foundPrice.isEmpty()) {
                priceRegex.find(clean)?.let { foundPrice = it.value.replace(Regex("\\s+"), "") }
            }
            if (foundRating.isEmpty() && clean.length <= 16) {
                ratingRegex.find(clean)?.let { foundRating = it.value }
            }

            val looksNumericOnly = clean.all { it.isDigit() || it in "₹.,+-:%() /" }
            val looksMeta = lower.contains("mins") || lower.contains("km away") ||
                lower.contains("ratings") || lower.contains("reviews") ||
                lower.contains("off up to") || lower.contains("free delivery")

            if (!looksNumericOnly && !looksMeta && clean.length in 3..80) {
                if (bestItem.isEmpty() && queryTokens.isNotEmpty() && queryTokens.any { lower.contains(it) }) {
                    bestItem = clean
                } else if (bestShop.isEmpty() && clean != bestItem && !lower.contains("₹")) {
                    bestShop = clean
                } else if (bestItem.isEmpty() && !lower.contains("₹")) {
                    bestItem = clean
                }
            }
        }

        val itemTitle = bestItem.ifEmpty { query }
        val shopName = bestShop.ifEmpty { platformLabel }
        val priceText = foundPrice.ifEmpty { "the listed price" }
        return ScrapedOrderListing(itemTitle, shopName, foundRating, priceText)
    }

    /**
     * Proceeds from AWAITING_ORDER_CONFIRMATION to Add / View Cart / Proceed to Pay,
     * stopping strictly at the final UPI/payment screen for manual user authorization.
     */
    fun confirmPendingOrder(optionIndex: Int = 1) {
        if (!isAwaitingOrderConfirmation()) return
        if (!AndroidBridge.isMasterPowerOn(this) || AndroidBridge.isDeviceLocked(this)) {
            cancelPendingOrder()
            return
        }

        val honorific = AndroidBridge.getActiveHonorificLabel(this)
        orderState = OrderState.CHECKING_OUT
        FloatingHologramService.updateCaption(this, FloatingHologramService.CAPTION_SCANNING)

        val planId = activePlanId
        val handler = ensureRunner()
        handler.post {
            FloatingHologramService.speakAndListen(
                this,
                "Confirmed, $honorific. Adding option $optionIndex to cart and proceeding to checkout.",
                listenAfter = true
            )

            if (optionIndex > 1) {
                clickNthOption(optionIndex)
                if (!sleepCancellable(1400L, planId)) return@post
            }

            // Step 1: If already on payment screen, stop immediately
            var root = safeRoot()
            if (root != null && isPaymentAuthorizationScreen(root)) {
                finishAtPaymentScreen(honorific)
                return@post
            }

            // Step 2: Try clicking "Add" / "Add to Cart" (if not directly visible, tap top listing once first)
            var added = clickMatchingOrderAction(
                terms = listOf("add to cart", "add item", "add"),
                idHints = listOf("add_to_cart", "add_button", "btn_add", "atc_button"),
                excludeTerms = listOf("address", "promo", "coupon", "note", "tip", "delivery", "more", "favorite", "wishlist")
            )
            if (!added) {
                val queryMatch = pendingOrderItemTitle.ifEmpty { pendingOrderQuery }
                if (queryMatch.isNotBlank()) {
                    clickByText(queryMatch, confirmed = true)
                    if (!sleepCancellable(1800L, planId)) return@post
                }
                added = clickMatchingOrderAction(
                    terms = listOf("add to cart", "add item", "buy now", "add"),
                    idHints = listOf("add_to_cart", "buy_now", "add_button", "btn_add"),
                    excludeTerms = listOf("address", "promo", "coupon", "note", "tip", "delivery", "wishlist")
                )
            }

            if (!sleepCancellable(1600L, planId)) return@post
            root = safeRoot()
            if (root != null && isPaymentAuthorizationScreen(root)) {
                finishAtPaymentScreen(honorific)
                return@post
            }

            // Step 3: Tap "View Cart" / "Go to Cart" / "Cart"
            clickMatchingOrderAction(
                terms = listOf("view cart", "go to cart", "open cart", "checkout", "cart"),
                idHints = listOf("view_cart", "cart_button", "nav_cart", "go_to_cart"),
                excludeTerms = listOf("add to cart", "clear", "empty")
            )
            if (!sleepCancellable(1800L, planId)) return@post

            // Step 4: Advance through "Proceed to Pay" / "Proceed to Buy" / "Continue" up to (but NOT past) payment authorization
            for (attempt in 0 until 3) {
                if (isPlanCancelled(planId)) return@post
                root = safeRoot()
                if (root != null && isPaymentAuthorizationScreen(root)) {
                    finishAtPaymentScreen(honorific)
                    return@post
                }
                val clickedNext = clickMatchingOrderAction(
                    terms = listOf("proceed to pay", "proceed to buy", "proceed to checkout", "checkout", "place order", "continue"),
                    idHints = listOf("proceed_to_pay", "proceed_to_buy", "checkout_button", "btn_checkout"),
                    excludeTerms = listOf("pay now", "upi", "gpay", "phonepe", "paytm", "card", "netbanking", "cod")
                )
                if (!clickedNext) break
                if (!sleepCancellable(1800L, planId)) return@post
            }

            root = safeRoot()
            if (root != null && isPaymentAuthorizationScreen(root)) {
                finishAtPaymentScreen(honorific)
            } else {
                orderState = OrderState.IDLE
                FloatingHologramService.hide(this)
                val endMsg = if (added) {
                    "$honorific, the item is in your cart. Please review and complete checkout manually."
                } else {
                    "$honorific, I could not find the Add to Cart button automatically. Please select an option manually."
                }
                AndroidBridge.speakFromService(this, endMsg)
            }
        }
    }

    private fun clickMatchingOrderAction(
        terms: List<String>,
        idHints: List<String>,
        excludeTerms: List<String>
    ): Boolean {
        val root = safeRoot() ?: return false
        val node = findMatchingActionNode(root, terms = terms, idHints = idHints, excludeTerms = excludeTerms)
        return node != null && clickNodeOrAncestor(node)
    }

    private fun isPaymentAuthorizationScreen(root: AccessibilityNodeInfo): Boolean {
        val strongTokens = listOf(
            "payment method", "select payment", "choose payment", "enter upi id",
            "payment options", "credit/debit", "debit/credit", "netbanking",
            "net banking", "razorpay", "pay with upi", "upi apps", "pay using"
        )
        val generalTokens = listOf(
            "upi", "gpay", "google pay", "phonepe", "paytm", "cash on delivery", "pay now"
        )
        var strongHit = false
        var generalCount = 0
        fun scan(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 24 || strongHit || generalCount >= 2 || !node.isVisibleToUser) return
            val label = (node.text?.toString().orEmpty() + " " + node.contentDescription?.toString().orEmpty())
                .lowercase(Locale.ROOT)
            if (label.isNotBlank()) {
                if (strongTokens.any { label.contains(it) }) {
                    strongHit = true
                    return
                }
                if (generalTokens.any { label.contains(it) }) {
                    generalCount++
                }
            }
            for (i in 0 until node.childCount) {
                scan(node.getChild(i), depth + 1)
            }
        }
        scan(root, 0)
        return strongHit || generalCount >= 2
    }

    private fun finishAtPaymentScreen(honorific: String) {
        orderState = OrderState.IDLE
        pendingOrderPlatform = ""
        pendingOrderQuery = ""
        FloatingHologramService.hide(this)
        AndroidBridge.speakFromService(
            this,
            "$honorific, I have reached the payment screen. Please authorize payment manually."
        )
    }

    fun cancelPendingOrder() {
        val honorific = AndroidBridge.getActiveHonorificLabel(this)
        orderState = OrderState.IDLE
        orderConfirmationExpiryMs = 0L
        pendingOrderPlatform = ""
        pendingOrderQuery = ""
        cancelActivePlan()
        FloatingHologramService.hide(this)
        AndroidBridge.speakFromService(this, "Order cancelled, $honorific.")
    }

    fun stopViewingAndCancel() {
        orderState = OrderState.IDLE
        orderConfirmationExpiryMs = 0L
        pendingOrderPlatform = ""
        pendingOrderQuery = ""
        travelState = TravelState.IDLE
        travelConfirmationExpiryMs = 0L
        pendingTravelOptions = emptyList()
        pendingTravelAppLabel = ""
        pendingTravelMode = ""
        cancelActivePlan()
        FloatingHologramService.hide(this)
    }

    // --- Travel & Ride Booking Agent (`BOOK_TRAVEL_OR_RIDE`) ---

    fun isAwaitingTravelConfirmation(): Boolean {
        return travelState == TravelState.AWAITING_TRAVEL_CONFIRMATION &&
            System.currentTimeMillis() <= travelConfirmationExpiryMs
    }

    private fun isPackageInstalled(pkg: String): Boolean {
        if (pkg.isBlank()) return false
        return try {
            packageManager.getLaunchIntentForPackage(pkg) != null
        } catch (_: Exception) {
            false
        }
    }

    private fun resolveTravelTarget(mode: String, preferredPackage: String): Triple<String, String, String> {
        val m = mode.trim().lowercase(Locale.ROOT)
        val candidates: List<Triple<String, String, String>> = when (m) {
            "train" -> listOf(
                Triple("train", "ixigo", "com.ixigo.train.ixitrain"),
                Triple("train", "IRCTC", "cris.org.in.prs.ima")
            )
            "bike" -> listOf(
                Triple("bike", "Rapido", "com.rapido.passenger"),
                Triple("cab", "Uber", "com.ubercab")
            )
            "cab" -> listOf(
                Triple("cab", "Uber", "com.ubercab"),
                Triple("bike", "Rapido", "com.rapido.passenger")
            )
            else -> listOf(
                Triple("bus", "redBus", "in.redbus.android"),
                Triple("bus", "AbhiBus", "com.app.abhibus")
            )
        }
        val prefClean = preferredPackage.trim()
        if (prefClean.isNotEmpty() && isPackageInstalled(prefClean)) {
            candidates.firstOrNull { it.third == prefClean }?.let { return it }
            return Triple(m, candidates.first().second, prefClean)
        }
        candidates.firstOrNull { isPackageInstalled(it.third) }?.let { return it }
        return candidates.first()
    }

    private fun resolveOriginWithGps(rawOrigin: String): String {
        val trimmed = rawOrigin.trim()
        if (trimmed.isNotEmpty()) return trimmed
        if (!LocationReminderService.hasLocationPermission(this)) return ""
        return try {
            val lm = getSystemService(Context.LOCATION_SERVICE) as? android.location.LocationManager
            val loc = LocationReminderService.getBestLastKnownLocation(lm) ?: return ""
            val geocoder = Geocoder(this, Locale.getDefault())
            @Suppress("DEPRECATION")
            val addrs = geocoder.getFromLocation(loc.latitude, loc.longitude, 1)
            val first = addrs?.firstOrNull()
            first?.locality?.ifBlank { first.subAdminArea ?: first.adminArea }
                ?: first?.subAdminArea
                ?: first?.adminArea
                ?: ""
        } catch (_: Exception) {
            ""
        }
    }

    /**
     * Launches redBus/AbhiBus/ixigo/IRCTC/Uber/Rapido with the subtle continuous floating hologram,
     * fills From, To, and Date via Accessibility, taps Search, waits 3.5s, reads the top 2-3 options,
     * and speaks via FloatingHologramService (auto-opening SpeechRecognizer 400ms after onDone).
     */
    fun startTravelBookingAsync(
        mode: String,
        origin: String,
        destination: String,
        travelDate: String,
        preferredPackage: String = "",
        passengerJson: String = "{}"
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val cleanDest = destination.trim()
        if (cleanDest.isEmpty()) {
            return false to "Destination city or drop location is required."
        }

        val (canonicalMode, appLabel, pkg) = resolveTravelTarget(mode, preferredPackage)
        val honorific = AndroidBridge.getActiveHonorificLabel(this)

        cancelActivePlan()
        val planId = activePlanId
        travelState = TravelState.SCANNING
        pendingTravelMode = canonicalMode
        pendingTravelAppLabel = appLabel
        pendingTravelPassengerJson = passengerJson.ifBlank { "{}" }
        pendingTravelOptions = emptyList()

        FloatingHologramService.show(
            context = this,
            caption = "SCANNING $appLabel",
            state = FloatingHologramService.OverlayState.SCANNING,
            listenContinuously = true
        )

        ensureRunner().post {
            val resolvedOrigin = resolveOriginWithGps(origin)
            val (opened, openMsg, resolvedPkg) = resolveAndOpenApp(appLabel, pkg)
            if (!opened) {
                travelState = TravelState.IDLE
                FloatingHologramService.speakAndListen(
                    this,
                    "$honorific, I could not open $appLabel. $openMsg",
                    listenAfter = false
                )
                return@post
            }

            if (!waitForPackageWindow(resolvedPkg ?: pkg, 6000L, planId)) {
                travelState = TravelState.IDLE
                FloatingHologramService.hide(this)
                return@post
            }

            if (!sleepCancellable(1200L, planId)) return@post

            // Fill From (Origin) if provided or resolved via GPS
            if (resolvedOrigin.isNotEmpty() && canonicalMode != "cab" && canonicalMode != "bike") {
                fillTravelFieldAndPickSuggestion(
                    terms = listOf("from", "source", "origin", "boarding", "leaving from", "enter from"),
                    idHints = listOf("from", "source", "origin", "src"),
                    value = resolvedOrigin,
                    planId = planId
                )
            } else if (resolvedOrigin.isNotEmpty()) {
                fillTravelFieldAndPickSuggestion(
                    terms = listOf("pickup", "from", "current location", "enter pickup"),
                    idHints = listOf("pickup", "origin", "source"),
                    value = resolvedOrigin,
                    planId = planId
                )
            }

            if (isPlanCancelled(planId)) return@post

            // Fill To (Destination / Drop)
            fillTravelFieldAndPickSuggestion(
                terms = listOf("to", "destination", "where to", "where are you going", "drop", "going to", "enter destination", "search destination"),
                idHints = listOf("to", "dest", "destination", "drop"),
                value = cleanDest,
                planId = planId
            )

            if (isPlanCancelled(planId)) return@post

            // Fill / Select Travel Date for Bus / Train
            if ((canonicalMode == "bus" || canonicalMode == "train") && travelDate.isNotBlank()) {
                applyTravelDateSelection(travelDate, planId)
            }

            if (isPlanCancelled(planId)) return@post

            // Tap Search / Find Rides
            val rootBeforeSearch = safeRoot()
            if (rootBeforeSearch != null) {
                val searchBtn = findMatchingActionNode(
                    root = rootBeforeSearch,
                    terms = listOf("search buses", "search trains", "search", "find rides", "choose uber", "confirm pickup", "confirm", "continue"),
                    idHints = listOf("search", "btn_search", "submit", "confirm"),
                    excludeTerms = listOf("voice", "filter", "sort", "clear")
                )
                if (searchBtn != null) {
                    clickNodeOrAncestor(searchBtn)
                }
            }

            // Wait 3.5 seconds for live bus/train/ride listings to load
            if (!sleepCancellable(3500L, planId)) return@post

            val resultsRoot = safeRoot()
            val options = if (resultsRoot != null) {
                scrapeTopTravelOptions(resultsRoot, canonicalMode, appLabel)
            } else {
                emptyList()
            }

            pendingTravelOptions = options
            travelState = TravelState.AWAITING_TRAVEL_CONFIRMATION
            travelConfirmationExpiryMs = System.currentTimeMillis() + 120_000L

            FloatingHologramService.updateState(
                this,
                FloatingHologramService.OverlayState.AWAITING_CONFIRM,
                "AWAITING CONFIRM"
            )

            val top = options.firstOrNull()
            val prompt = if (top != null) {
                val farePart = if (top.fare.isNotBlank()) " for ${top.fare}" else ""
                val timePart = if (top.departureTime.isNotBlank()) " departing at ${top.departureTime}" else ""
                val availPart = if (top.availability.isNotBlank()) " (${top.availability})" else ""
                "$honorific, top option on $appLabel is ${top.name}$timePart$availPart$farePart. Shall I select it and proceed?"
            } else {
                "$honorific, I have loaded options on $appLabel for $cleanDest. Say select first one, confirm, or scroll down."
            }

            FloatingHologramService.speakAndListen(this, prompt, listenAfter = true)
        }

        return true to "Launching $appLabel for your $canonicalMode trip to $cleanDest, $honorific."
    }

    private fun fillTravelFieldAndPickSuggestion(
        terms: List<String>,
        idHints: List<String>,
        value: String,
        planId: Long
    ) {
        val root = safeRoot() ?: return
        val fieldNode = findMatchingActionNode(
            root = root,
            terms = terms,
            idHints = idHints,
            excludeTerms = listOf("history", "recent", "calendar", "date")
        ) ?: return

        clickNodeOrAncestor(fieldNode)
        if (!sleepCancellable(900L, planId)) return

        val focusedRoot = safeRoot()
        val edit = (focusedRoot?.let { findEditableNode(it) }) ?: fieldNode.takeIf { it.isEditable }
        if (edit != null) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
            }
            edit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            if (!sleepCancellable(1300L, planId)) return

            val afterTypeRoot = safeRoot()
            if (afterTypeRoot != null) {
                val suggestion = findContactRowNode(afterTypeRoot, value.lowercase(Locale.ROOT))
                if (suggestion != null) {
                    clickNodeOrAncestor(suggestion)
                    sleepCancellable(700L, planId)
                }
            }
        }
    }

    private fun applyTravelDateSelection(travelDate: String, planId: Long) {
        val root = safeRoot() ?: return
        val lower = travelDate.trim().lowercase(Locale.ROOT)
        // First look for quick Today/Tomorrow pill buttons on the search card
        if (lower.contains("today") || lower.contains("tomorrow")) {
            val quickToken = if (lower.contains("today")) "today" else "tomorrow"
            val quickChip = findMatchingActionNode(
                root = root,
                terms = listOf(quickToken),
                idHints = listOf("today", "tomorrow", "date"),
                excludeTerms = emptyList()
            )
            if (quickChip != null) {
                clickNodeOrAncestor(quickChip)
                sleepCancellable(500L, planId)
                return
            }
        }

        // Otherwise tap date picker field and match day number
        val dayMatch = Regex("\\b(\\d{1,2})\\b").find(travelDate)
        val dayToken = dayMatch?.groupValues?.getOrNull(1) ?: return
        val dateField = findMatchingActionNode(
            root = root,
            terms = listOf("date", "onward", "departure", "journey date"),
            idHints = listOf("date", "calendar"),
            excludeTerms = emptyList()
        ) ?: return
        clickNodeOrAncestor(dateField)
        if (!sleepCancellable(900L, planId)) return
        val calRoot = safeRoot() ?: return
        clickByText(dayToken, confirmed = true)
        val doneBtn = findMatchingActionNode(calRoot, listOf("done", "ok", "confirm"), listOf("done", "ok"))
        if (doneBtn != null) clickNodeOrAncestor(doneBtn)
        sleepCancellable(500L, planId)
    }

    private fun scrapeTopTravelOptions(
        root: AccessibilityNodeInfo,
        mode: String,
        appLabel: String
    ): List<ScrapedTravelOption> {
        val rows = mutableListOf<Pair<Int, String>>()
        val minTop = dp(110)
        fun collect(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 28 || rows.size > 180 || !node.isVisibleToUser) return
            if (!node.isEditable) {
                val t = node.text?.toString()?.trim().orEmpty()
                val d = node.contentDescription?.toString()?.trim().orEmpty()
                val text = if (t.length >= d.length) t else d
                if (text.length in 2..140) {
                    val rect = Rect()
                    node.getBoundsInScreen(rect)
                    if (rect.top >= minTop) {
                        rows.add(rect.top to text)
                    }
                }
            }
            for (i in 0 until node.childCount) {
                collect(node.getChild(i), depth + 1)
            }
        }
        collect(root, 0)
        rows.sortBy { it.first }

        val fareRegex = Regex("(?:₹|Rs\\.?|INR)\\s*\\d[\\d,]*(?:\\.\\d{1,2})?", RegexOption.IGNORE_CASE)
        val timeRegex = Regex("\\b(?:\\d{1,2}:\\d{2}(?:\\s*[AP]M)?|\\d+\\s*(?:min|mins)\\s*away)\\b", RegexOption.IGNORE_CASE)
        val availRegex = Regex("\\b(?:\\d+\\s*(?:seats?|avl|available)|available|rac\\s*\\d+|wl\\s*\\d+)\\b", RegexOption.IGNORE_CASE)

        val bandBuckets = linkedMapOf<Int, MutableList<String>>()
        for ((top, txt) in rows) {
            val band = top / dp(95)
            bandBuckets.getOrPut(band) { mutableListOf() }.add(txt.replace(Regex("\\s+"), " ").trim())
        }

        val options = mutableListOf<ScrapedTravelOption>()
        for ((_, lines) in bandBuckets) {
            val joined = lines.joinToString(" | ")
            val fare = fareRegex.find(joined)?.value?.replace(Regex("\\s+"), "") ?: ""
            val time = timeRegex.find(joined)?.value ?: ""
            val avail = availRegex.find(joined)?.value ?: ""
            val nameCandidate = lines.firstOrNull { line ->
                val low = line.lowercase(Locale.ROOT)
                line.length in 3..64 &&
                    !fareRegex.matches(line) &&
                    !timeRegex.matches(line) &&
                    !low.contains("filter") &&
                    !low.contains("sort") &&
                    !low.contains("modify")
            } ?: ""

            if (nameCandidate.isNotEmpty() && (fare.isNotEmpty() || time.isNotEmpty())) {
                options.add(
                    ScrapedTravelOption(
                        name = nameCandidate,
                        departureTime = time,
                        availability = avail,
                        fare = fare,
                        clickTarget = nameCandidate
                    )
                )
            }
            if (options.size >= 3) break
        }
        return options
    }

    /**
     * Selects the chosen travel option (1-based index), fills any saved passenger details from
     * `sachu_memory_vault` (`passengerJson`), and stops strictly before any Captcha or UPI payment screen.
     */
    fun confirmPendingTravelBooking(optionIndex: Int = 1) {
        if (!AndroidBridge.isMasterPowerOn(this) || AndroidBridge.isDeviceLocked(this)) {
            cancelPendingTravelBooking()
            return
        }
        val honorific = AndroidBridge.getActiveHonorificLabel(this)
        travelState = TravelState.BOOKING_PROCEEDING
        FloatingHologramService.updateState(
            this,
            FloatingHologramService.OverlayState.SCANNING,
            "SELECTING OPTION"
        )

        val planId = activePlanId
        val selected = pendingTravelOptions.getOrNull((optionIndex - 1).coerceAtLeast(0))
        val targetLabel = selected?.clickTarget.orEmpty()

        ensureRunner().post {
            FloatingHologramService.speakAndListen(
                this,
                "Confirmed, $honorific. Selecting option $optionIndex on $pendingTravelAppLabel.",
                listenAfter = false
            )

            if (targetLabel.isNotEmpty()) {
                clickByText(targetLabel, confirmed = true)
            } else {
                clickNthResult(optionIndex.coerceIn(1, 5), planId)
            }
            if (!sleepCancellable(1800L, planId)) return@post

            for (step in 0 until 4) {
                if (isPlanCancelled(planId)) return@post
                val root = safeRoot() ?: break

                if (isCaptchaOrOtpScreen(root) || isPaymentAuthorizationScreen(root)) {
                    finishAtTravelSecurityOrPaymentScreen(honorific)
                    return@post
                }

                // Auto-fill saved passenger details from sachu_memory_vault if inputs are visible
                autoFillSavedPassengerDetails(root, pendingTravelPassengerJson)

                val clickedAdvance = clickMatchingOrderAction(
                    terms = listOf(
                        "proceed to book", "proceed", "continue booking", "continue",
                        "book now", "confirm ride", "confirm uber", "request", "next", "done"
                    ),
                    idHints = listOf("proceed", "continue", "book", "confirm_ride", "next"),
                    excludeTerms = listOf("pay", "upi", "gpay", "phonepe", "paytm", "card", "netbanking", "captcha")
                )
                if (!clickedAdvance) break
                if (!sleepCancellable(1700L, planId)) return@post
            }

            val finalRoot = safeRoot()
            if (finalRoot != null && (isCaptchaOrOtpScreen(finalRoot) || isPaymentAuthorizationScreen(finalRoot))) {
                finishAtTravelSecurityOrPaymentScreen(honorific)
            } else {
                travelState = TravelState.IDLE
                FloatingHologramService.hide(this)
                AndroidBridge.speakFromService(
                    this,
                    "$honorific, I have prepared your selection on $pendingTravelAppLabel. Review seat or passenger details and complete payment manually."
                )
            }
        }
    }

    private fun autoFillSavedPassengerDetails(root: AccessibilityNodeInfo, passengerJson: String) {
        val parsed = try { JSONObject(passengerJson) } catch (_: Exception) { JSONObject() }
        val name = parsed.optString("name").trim()
        val age = parsed.optString("age").trim()
        val gender = parsed.optString("gender").trim().lowercase(Locale.ROOT)
        if (name.isEmpty() && age.isEmpty() && gender.isEmpty()) return

        fun scanAndFill(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 25 || !node.isVisibleToUser) return
            if (node.isEditable && node.isEnabled) {
                val hint = (node.hintText?.toString().orEmpty() + " " +
                    node.contentDescription?.toString().orEmpty() + " " +
                    node.text?.toString().orEmpty() + " " +
                    node.viewIdResourceName.orEmpty()).lowercase(Locale.ROOT)
                val existingText = node.text?.toString()?.trim().orEmpty()
                if (name.isNotEmpty() &&
                    (hint.contains("name") || hint.contains("passenger")) &&
                    (existingText.isEmpty() || existingText.equals(node.hintText?.toString().orEmpty(), ignoreCase = true))
                ) {
                    val args = Bundle().apply {
                        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, name)
                    }
                    node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                } else if (age.isNotEmpty() &&
                    hint.contains("age") &&
                    (existingText.isEmpty() || existingText.equals(node.hintText?.toString().orEmpty(), ignoreCase = true))
                ) {
                    val args = Bundle().apply {
                        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, age)
                    }
                    node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                }
            }
            for (i in 0 until node.childCount) {
                scanAndFill(node.getChild(i), depth + 1)
            }
        }
        scanAndFill(root, 0)

        if (gender == "male" || gender == "female") {
            val genderBtn = findMatchingActionNode(root, listOf(gender), listOf(gender))
            if (genderBtn != null) clickNodeOrAncestor(genderBtn)
        }
    }

    private fun isCaptchaOrOtpScreen(root: AccessibilityNodeInfo): Boolean {
        val tokens = listOf("captcha", "enter the characters", "verify you are human", "enter otp", "security check")
        var hit = false
        fun scan(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 22 || hit || !node.isVisibleToUser) return
            val label = (node.text?.toString().orEmpty() + " " + node.contentDescription?.toString().orEmpty())
                .lowercase(Locale.ROOT)
            if (tokens.any { label.contains(it) }) {
                hit = true
                return
            }
            for (i in 0 until node.childCount) {
                scan(node.getChild(i), depth + 1)
            }
        }
        scan(root, 0)
        return hit
    }

    private fun finishAtTravelSecurityOrPaymentScreen(honorific: String) {
        travelState = TravelState.IDLE
        pendingTravelOptions = emptyList()
        FloatingHologramService.hide(this)
        AndroidBridge.speakFromService(
            this,
            "$honorific, I have reached the Captcha or payment screen on $pendingTravelAppLabel. Please complete final verification manually."
        )
    }

    fun cancelPendingTravelBooking() {
        val honorific = AndroidBridge.getActiveHonorificLabel(this)
        travelState = TravelState.IDLE
        travelConfirmationExpiryMs = 0L
        pendingTravelOptions = emptyList()
        cancelActivePlan()
        FloatingHologramService.hide(this)
        AndroidBridge.speakFromService(this, "Travel booking cancelled, $honorific.")
    }

    /**
     * Launches CameraCaptureActivity to capture a high-resolution photo directly into
     * MediaStore (`DCIM/SachuAI`) and optionally forward it to WhatsApp via Accessibility.
     */
    private fun launchDirectGalleryCapture(
        lens: String,
        saveToGallery: Boolean,
        shareToWhatsAppContact: String
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            return false to "CAMERA permission is required for direct gallery capture."
        }
        return try {
            val intent = CameraCaptureActivity.createIntent(
                context = this,
                lens = lens,
                saveToGallery = saveToGallery,
                shareToWhatsAppContact = shareToWhatsAppContact
            )
            startActivity(intent)
            val label = if (lens.equals("front", true)) "front" else "rear"
            if (shareToWhatsAppContact.isNotBlank()) {
                true to "Launching $label camera capture to gallery and WhatsApp ($shareToWhatsAppContact)."
            } else {
                true to "Launching $label camera capture directly to gallery."
            }
        } catch (e: Exception) {
            false to "Failed to launch CameraCaptureActivity: ${e.message}"
        }
    }

    /**
     * Public async entry point invoked by CameraCaptureActivity immediately after saving
     * a newly captured photo URI to MediaStore (`DCIM/SachuAI`).
     */
    fun shareImageUriOnWhatsAppAsync(imageUri: Uri, contactName: String) {
        val handler = ensureRunner()
        val planId = activePlanId
        handler.post {
            val (ok, msg) = shareSpecificImageUriOnWhatsApp(imageUri, contactName, planId)
            AndroidBridge.speakFromService(this, msg)
            lastStatusCallback?.invoke(
                JSONObject().apply {
                    put("phase", if (ok) "step_done" else "step_failed")
                    put("type", "CAPTURE_GALLERY_PHOTO")
                    put("ok", ok)
                    put("message", msg)
                }
            )
        }
    }

    /**
     * Resolves a contact via ContactsContract, places a speakerphone call via ACTION_CALL,
     * waits for answer (TelephonyCallback / PhoneStateListener + dialer 00:01 timer),
     * waits 1.5s, and speaks `spokenMessage` at max volume (or alerts if unanswered in 25s).
     */
    private fun executeCallAndSpeakRelay(
        contactName: String,
        spokenMessage: String,
        planId: Long
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val honorific = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
            .getString(AndroidBridge.KEY_USER_HONORIFIC, "Sir").orEmpty()
        val parsedName = AndroidBridge.parseCallRelayCommand(contactName, honorific)
        val cleanName = (parsedName?.contactName ?: contactName).trim()
        val cleanMsg = spokenMessage.trim().ifEmpty { parsedName?.spokenMessage.orEmpty() }
        if (cleanName.isEmpty() || cleanMsg.isEmpty()) {
            return false to "Contact name and spoken message are required for call relay."
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            return false to "CALL_PHONE permission is required to place speakerphone relay calls."
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            return false to "READ_CONTACTS permission is required to resolve $cleanName."
        }

        val resolved = resolveContactEntry(cleanName)
            ?: return false to "Could not find a contact matching $cleanName."
        val (displayName, phoneNumber) = resolved

        val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val telephonyManager = getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
        val answered = AtomicBoolean(false)
        val endedEarly = AtomicBoolean(false)
        val sawOffHook = AtomicBoolean(false)

        var modernCallback: Any? = null
        @Suppress("DEPRECATION")
        var legacyListener: PhoneStateListener? = null

        val hasPhoneState = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.READ_PHONE_STATE
        ) == PackageManager.PERMISSION_GRANTED

        if (telephonyManager != null && hasPhoneState) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                        override fun onCallStateChanged(state: Int) {
                            when (state) {
                                TelephonyManager.CALL_STATE_OFFHOOK -> sawOffHook.set(true)
                                TelephonyManager.CALL_STATE_IDLE -> {
                                    if (sawOffHook.get()) endedEarly.set(true)
                                }
                            }
                        }
                    }
                    telephonyManager.registerTelephonyCallback(mainExecutor, cb)
                    modernCallback = cb
                } else {
                    @Suppress("DEPRECATION")
                    val listener = object : PhoneStateListener() {
                        @Deprecated("Deprecated in Java")
                        override fun onCallStateChanged(state: Int, phoneNumberArg: String?) {
                            when (state) {
                                TelephonyManager.CALL_STATE_OFFHOOK -> sawOffHook.set(true)
                                TelephonyManager.CALL_STATE_IDLE -> {
                                    if (sawOffHook.get()) endedEarly.set(true)
                                }
                            }
                        }
                    }
                    mainHandler.post {
                        @Suppress("DEPRECATION")
                        telephonyManager.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
                    }
                    legacyListener = listener
                }
            } catch (e: Exception) {
                Log.w(TAG, "Call state listener setup failed: ${e.message}")
            }
        }

        return try {
            val cleanNumber = AndroidBridge.normalizeSinglePhoneNumber(phoneNumber)
                ?: return false to "Could not extract a valid single phone number for $displayName."
            if (!AndroidBridge.isDialablePhoneLength(cleanNumber)) {
                return false to "Refusing to dial invalid phone number length (${cleanNumber.length}) for $displayName."
            }

            val callIntent = Intent(Intent.ACTION_CALL, Uri.parse("tel:${Uri.encode(cleanNumber)}")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(callIntent)

            // Immediately force speakerphone ON and mute OFF via AudioManager
            enableSpeakerphone(audioManager)

            val pendingStateRegex = Regex("\\b(calling|dialing|ringing)\\b", RegexOption.IGNORE_CASE)
            val exactTimerRegex = Regex("^\\d{1,2}:\\d{2}$")
            var clickedDialerSpeaker = false
            var clickedUnmute = false
            val deadline = System.currentTimeMillis() + 35_000L
            while (System.currentTimeMillis() < deadline) {
                if (isPlanCancelled(planId)) {
                    AndroidBridge.stopSpeakingFromService(this)
                    return false to "Call relay cancelled."
                }
                if (endedEarly.get()) {
                    AndroidBridge.stopSpeakingFromService(this)
                    val honorificLabel = if (honorific.equals("Ma'am", true) || honorific.equals("maam", true)) "Ma'am" else "Sir"
                    val unanswered = "Call went unanswered, $honorificLabel."
                    AndroidBridge.speakFromService(this, unanswered)
                    return false to unanswered
                }
                enableSpeakerphone(audioManager)

                val root = safeRoot()
                if (root != null) {
                    val stillPending = findNodeMatchingRegex(root, pendingStateRegex)
                    val hasActiveTimer = findNodeWithExactTrimmedRegex(root, exactTimerRegex)
                    // STRICT GATE: Only confirm answered when Calling/Dialing/Ringing are gone AND active timer (00:01 / 0:01) is visible
                    if (!stillPending && hasActiveTimer) {
                        answered.set(true)
                        break
                    }
                    // Tap Google Dialer "Speaker" button once if visible and not already selected
                    if (!clickedDialerSpeaker) {
                        val speakerBtn = findMatchingActionNode(
                            root,
                            terms = listOf("speaker"),
                            idHints = listOf("audioButton", "speaker"),
                            excludeTerms = listOf("mute", "bluetooth", "end", "hang")
                        )
                        if (speakerBtn != null && !isNodeOrAncestorSelected(speakerBtn)) {
                            clickedDialerSpeaker = clickNodeOrAncestor(speakerBtn)
                        } else if (speakerBtn != null && isNodeOrAncestorSelected(speakerBtn)) {
                            clickedDialerSpeaker = true
                        }
                    }
                    // Ensure dialer Mute is OFF if accidentally engaged
                    if (!clickedUnmute) {
                        val muteBtn = findMatchingActionNode(
                            root,
                            terms = listOf("mute"),
                            idHints = listOf("muteButton", "mute"),
                            excludeTerms = listOf("unmute", "speaker", "end", "hang")
                        )
                        if (muteBtn != null && isNodeOrAncestorSelected(muteBtn)) {
                            clickedUnmute = clickNodeOrAncestor(muteBtn)
                        }
                    }
                }
                if (!sleepCancellable(500L, planId)) {
                    AndroidBridge.stopSpeakingFromService(this)
                    return false to "Call relay cancelled."
                }
            }

            if (!answered.get()) {
                AndroidBridge.stopSpeakingFromService(this)
                val honorificLabel = if (honorific.equals("Ma'am", true) || honorific.equals("maam", true)) "Ma'am" else "Sir"
                val alert = "Call went unanswered, $honorificLabel."
                AndroidBridge.speakFromService(this, alert)
                return false to alert
            }

            // Wait 1.2s after active call timer (00:01/00:02) is strictly confirmed, verify Speakerphone ON & Mute OFF, then speak
            if (!sleepCancellable(1200L, planId)) {
                AndroidBridge.stopSpeakingFromService(this)
                return false to "Call relay cancelled."
            }
            enableSpeakerphone(audioManager)
            val finalRoot = safeRoot()
            if (finalRoot != null) {
                val muteBtn = findMatchingActionNode(
                    finalRoot,
                    terms = listOf("mute"),
                    idHints = listOf("muteButton", "mute"),
                    excludeTerms = listOf("unmute", "speaker", "end", "hang")
                )
                if (muteBtn != null && isNodeOrAncestorSelected(muteBtn)) {
                    clickNodeOrAncestor(muteBtn)
                }
            }
            AndroidBridge.speakRelayAtMaxVolume(this, cleanMsg)
            true to "Connected to $displayName on speakerphone and delivered your message."
        } catch (e: Exception) {
            false to "Failed to place speakerphone relay call: ${e.message}"
        } finally {
            if (telephonyManager != null && hasPhoneState) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && modernCallback is TelephonyCallback) {
                        telephonyManager.unregisterTelephonyCallback(modernCallback)
                    } else if (legacyListener != null) {
                        mainHandler.post {
                            @Suppress("DEPRECATION")
                            telephonyManager.listen(legacyListener, PhoneStateListener.LISTEN_NONE)
                        }
                    }
                } catch (_: Exception) {
                    // ignore cleanup race
                }
            }
        }
    }

    private fun findNodeWithExactTrimmedRegex(node: AccessibilityNodeInfo?, regex: Regex, depth: Int = 0): Boolean {
        if (node == null || depth > 22 || !node.isVisibleToUser) return false
        val txt = node.text?.toString()?.trim().orEmpty()
        val desc = node.contentDescription?.toString()?.trim().orEmpty()
        if ((txt.isNotEmpty() && regex.matches(txt)) || (desc.isNotEmpty() && regex.matches(desc))) {
            return true
        }
        for (i in 0 until node.childCount) {
            if (findNodeWithExactTrimmedRegex(node.getChild(i), regex, depth + 1)) return true
        }
        return false
    }

    private fun isNodeOrAncestorSelected(node: AccessibilityNodeInfo?): Boolean {
        var cursor = node
        var depth = 0
        while (cursor != null && depth < 4) {
            if (cursor.isSelected || cursor.isChecked) return true
            cursor = cursor.parent
            depth++
        }
        return false
    }

    private fun enableSpeakerphone(audioManager: AudioManager?) {
        if (audioManager == null) return
        try {
            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
            audioManager.isMicrophoneMute = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val speaker = audioManager.availableCommunicationDevices
                    .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                if (speaker != null) {
                    audioManager.setCommunicationDevice(speaker)
                }
            }
            @Suppress("DEPRECATION")
            audioManager.isSpeakerphoneOn = true
            val maxVoice = audioManager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
            val maxAlarm = audioManager.getStreamMaxVolume(AudioManager.STREAM_ALARM)
            val maxMusic = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            audioManager.setStreamVolume(AudioManager.STREAM_VOICE_CALL, maxVoice, 0)
            audioManager.setStreamVolume(AudioManager.STREAM_ALARM, maxAlarm, 0)
            audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, maxMusic, 0)
        } catch (e: Exception) {
            Log.w(TAG, "enableSpeakerphone failed: ${e.message}")
        }
    }

    private fun resolveContactEntry(nameQuery: String): Pair<String, String>? {
        val cleanQuery = nameQuery.trim()
        if (cleanQuery.isEmpty()) return null
        return try {
            val lowerQuery = cleanQuery.lowercase(Locale.ROOT)
            val cursor = contentResolver.query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                arrayOf(
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                ),
                "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?",
                arrayOf("%$cleanQuery%"),
                "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC"
            )
            cursor?.use {
                var firstPartial: Pair<String, String>? = null
                while (it.moveToNext()) {
                    val name = it.getString(0)?.trim().orEmpty()
                    val rawNum = it.getString(1)?.trim().orEmpty()
                    if (name.isEmpty() || rawNum.isEmpty()) continue
                    val singleNumber = AndroidBridge.normalizeSinglePhoneNumber(rawNum) ?: continue
                    val lowerName = name.lowercase(Locale.ROOT)
                    if (lowerName == lowerQuery) {
                        return name to singleNumber
                    }
                    if (firstPartial == null) {
                        firstPartial = name to singleNumber
                    }
                }
                return firstPartial
            }
            null
        } catch (e: Exception) {
            Log.e(TAG, "resolveContactEntry failed: ${e.message}")
            null
        }
    }

    private fun findNodeMatchingRegex(node: AccessibilityNodeInfo?, regex: Regex, depth: Int = 0): Boolean {
        if (node == null || depth > 22 || !node.isVisibleToUser) return false
        val txt = node.text?.toString().orEmpty()
        val desc = node.contentDescription?.toString().orEmpty()
        if (regex.containsMatchIn(txt) || regex.containsMatchIn(desc)) return true
        for (i in 0 until node.childCount) {
            if (findNodeMatchingRegex(node.getChild(i), regex, depth + 1)) return true
        }
        return false
    }

    /**
     * Captures the active screen's UI node hierarchy plus an optional downscaled JPEG screenshot
     * (Android 11+ / API 30+) for Instant Screen Vision (`ANALYZE_CURRENT_SCREEN`).
     */
    fun captureScreenSnapshot(callback: (screenNodesJson: String, imageBase64: String?) -> Unit) {
        val nodesJson = getScreenNodesJson()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            callback(nodesJson, null)
            return
        }
        try {
            takeScreenshot(
                Display.DEFAULT_DISPLAY,
                mainExecutor,
                object : TakeScreenshotCallback {
                    override fun onSuccess(screenshot: ScreenshotResult) {
                        val base64 = try {
                            val hwBuffer = screenshot.hardwareBuffer
                            val colorSpace = screenshot.colorSpace
                            val wrapped = Bitmap.wrapHardwareBuffer(hwBuffer, colorSpace)
                            val software = wrapped?.copy(Bitmap.Config.ARGB_8888, false)
                            hwBuffer.close()
                            if (software != null) {
                                val maxW = 720
                                val scaled = if (software.width > maxW) {
                                    val ratio = maxW.toFloat() / software.width.toFloat()
                                    val targetH = (software.height * ratio).toInt().coerceAtLeast(1)
                                    Bitmap.createScaledBitmap(software, maxW, targetH, true)
                                } else {
                                    software
                                }
                                val baos = ByteArrayOutputStream()
                                scaled.compress(Bitmap.CompressFormat.JPEG, 65, baos)
                                if (scaled !== software) scaled.recycle()
                                software.recycle()
                                Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                            } else {
                                null
                            }
                        } catch (e: Exception) {
                            Log.w(TAG, "Screenshot encode failed: ${e.message}")
                            null
                        }
                        callback(nodesJson, base64)
                    }

                    override fun onFailure(errorCode: Int) {
                        Log.w(TAG, "takeScreenshot failed with errorCode=$errorCode")
                        callback(nodesJson, null)
                    }
                }
            )
        } catch (e: Exception) {
            Log.w(TAG, "takeScreenshot threw: ${e.message}")
            callback(nodesJson, null)
        }
    }

    /**
     * Serializes the active window's visible Accessibility nodes into a compact JSON snapshot
     * (capped at 120 nodes) for the Gemini Dynamic Screen Co-Pilot loop.
     */
    fun getScreenNodesJson(): String {
        val root = safeRoot() ?: return JSONObject().apply {
            put("ok", false)
            put("error", "No active screen window available.")
        }.toString()

        val nodes = JSONArray()
        fun collect(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 18 || nodes.length() >= 120 || !node.isVisibleToUser) return
            val text = node.text?.toString()?.trim().orEmpty()
            val desc = node.contentDescription?.toString()?.trim().orEmpty()
            val viewId = node.viewIdResourceName.orEmpty().substringAfterLast('/')
            if (text.isNotEmpty() || desc.isNotEmpty() || node.isClickable || node.isEditable || node.isScrollable) {
                val rect = Rect()
                node.getBoundsInScreen(rect)
                nodes.put(
                    JSONObject().apply {
                        if (text.isNotEmpty()) put("text", text.take(80))
                        if (desc.isNotEmpty()) put("desc", desc.take(80))
                        if (viewId.isNotEmpty()) put("id", viewId.take(40))
                        put("clickable", node.isClickable)
                        if (node.isEditable) put("editable", true)
                        if (node.isScrollable) put("scrollable", true)
                        if (node.isCheckable) put("checked", node.isChecked)
                        put("bounds", "${rect.left},${rect.top},${rect.right},${rect.bottom}")
                    }
                )
            }
            for (i in 0 until node.childCount) {
                collect(node.getChild(i), depth + 1)
            }
        }
        collect(root, 0)

        return JSONObject().apply {
            put("ok", true)
            put("package", root.packageName?.toString().orEmpty())
            put("nodeCount", nodes.length())
            put("nodes", nodes)
        }.toString()
    }

    /**
     * Fallback reply flow used when a notification has no RemoteInput action:
     * waits for the launched conversation thread, focuses an editable reply box
     * (tapping a "Reply" trigger first if needed), pastes [replyText], and taps Send/Reply.
     */
    fun pasteAndSendReplyInCurrentThreadAsync(replyText: String, appLabel: String = "") {
        val cleanText = replyText.trim()
        if (cleanText.isEmpty()) return
        if (!AndroidBridge.isMasterPowerOn(this) || AndroidBridge.isDeviceLocked(this)) return

        ensureRunner().post {
            try {
                try { Thread.sleep(1800L) } catch (_: InterruptedException) { return@post }

                var root = safeRoot() ?: return@post
                var editNode = findEditableNode(root)

                if (editNode == null) {
                    val replyTrigger = findMatchingActionNode(
                        root = root,
                        terms = listOf("reply", "reply all", "send a chat", "message", "type a message", "write a message"),
                        idHints = listOf("reply", "message_input", "composer", "chat_input", "comment_box"),
                        excludeTerms = listOf("voice", "call", "video", "delete", "forward", "archive")
                    )
                    if (replyTrigger != null) {
                        clickNodeOrAncestor(replyTrigger)
                        try { Thread.sleep(1100L) } catch (_: InterruptedException) { return@post }
                        root = safeRoot() ?: return@post
                        editNode = findEditableNode(root)
                    }
                }

                if (editNode == null) {
                    Log.w(TAG, "Fallback reply: no editable input found for $appLabel")
                    return@post
                }

                clickNodeOrAncestor(editNode)
                try { Thread.sleep(250L) } catch (_: InterruptedException) { return@post }

                val args = Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanText)
                }
                val pasted = editNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                if (!pasted) {
                    val refreshed = safeRoot()?.let { findEditableNode(it) }
                    refreshed?.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                }

                try { Thread.sleep(500L) } catch (_: InterruptedException) { return@post }

                val postPasteRoot = safeRoot() ?: return@post
                val sendBtn = findMatchingActionNode(
                    root = postPasteRoot,
                    terms = listOf("send", "reply"),
                    idHints = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send", ":id/send", "send_button", "send_btn", "btn_send", "action_send"),
                    excludeTerms = listOf("voice", "emoji", "sticker", "search", "forward", "reply all", "send file")
                )

                if (sendBtn != null) {
                    val clicked = clickNodeOrAncestor(sendBtn)
                    if (!clicked) {
                        sendBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    }
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val activeEdit = findEditableNode(postPasteRoot)
                    activeEdit?.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                }
            } catch (e: Exception) {
                Log.w(TAG, "Fallback reply failed for $appLabel: ${e.message}")
            }
        }
    }

    /**
     * Executes a single dynamic UI step chosen by Gemini (`CLICK`, `TYPE`, `SCROLL`, `BACK`, `HOME`).
     */
    fun performDynamicAction(actionJson: String): String {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return JSONObject().apply {
                put("ok", false)
                put("message", AndroidBridge.POWER_OFF_ERROR_MESSAGE)
            }.toString()
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return JSONObject().apply {
                put("ok", false)
                put("message", AndroidBridge.LOCKED_ERROR_MESSAGE)
            }.toString()
        }
        return try {
            val obj = JSONObject(actionJson)
            val intent = obj.optString("intent").ifEmpty { obj.optString("action") }.trim().uppercase(Locale.ROOT)
            val targetText = obj.optString("targetText").ifEmpty { obj.optString("text") }.trim()
            val inputText = obj.optString("inputText")
            val direction = obj.optString("direction", "down")

            val (ok, msg) = when (intent) {
                "CLICK" -> clickByText(targetText, confirmed = true)
                "TYPE" -> {
                    if (targetText.isNotEmpty()) {
                        clickByText(targetText, confirmed = true)
                        try { Thread.sleep(300L) } catch (_: InterruptedException) {}
                    }
                    inputText(inputText.ifEmpty { targetText })
                }
                "SCROLL" -> scroll(direction)
                "BACK" -> {
                    val done = performGlobalNavigation("back")
                    done to if (done) "Navigated back." else "Back action failed."
                }
                "HOME" -> {
                    val activePkg = safeRoot()?.packageName?.toString().orEmpty()
                    if (activePkg == "com.whatsapp" || activePkg == "com.whatsapp.w4b") {
                        false to "Staying on WhatsApp chat screen."
                    } else {
                        val done = performGlobalNavigation("home")
                        done to if (done) "Navigated home." else "Home action failed."
                    }
                }
                else -> false to "Unsupported dynamic intent: $intent"
            }

            JSONObject().apply {
                put("ok", ok)
                put("message", msg)
            }.toString()
        } catch (e: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("message", e.message ?: "Failed to perform dynamic action.")
            }.toString()
        }
    }

    // --- Camera & WhatsApp Media Automation Helpers ---

    private fun openCamera(): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        return try {
            val intent = Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            if (intent.resolveActivity(packageManager) != null) {
                startActivity(intent)
                true to "Opened camera."
            } else {
                val fallback = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                if (fallback.resolveActivity(packageManager) != null) {
                    startActivity(fallback)
                    true to "Opened camera."
                } else {
                    val (ok, msg, _) = resolveAndOpenApp("camera", "")
                    ok to msg
                }
            }
        } catch (e: Exception) {
            false to "Failed to open camera: ${e.message}"
        }
    }

    private fun switchToSelfieCamera(planId: Long): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val matchTerms = listOf("switch camera", "front camera", "flip", "selfie")
        val matchIds = listOf("front_back_switcher", "camera_switch", "switch_camera", "toggle_camera", "flip_camera")

        val deadline = System.currentTimeMillis() + 5000L
        while (System.currentTimeMillis() < deadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            val root = safeRoot()
            if (root != null) {
                val node = findMatchingActionNode(root, matchTerms, matchIds, excludeTerms = listOf("video", "record", "shutter", "capture"))
                if (node != null && clickNodeOrAncestor(node)) {
                    return true to "Switched to selfie camera."
                }
            }
            if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
        }
        return false to "Could not find the selfie or camera flip button on screen."
    }

    private fun captureCameraPhoto(planId: Long): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val matchTerms = listOf("shutter", "take photo", "take picture", "capture")
        val matchIds = listOf("shutter_button", "btn_shutter", "camera_shutter", "take_photo", "capture_button", "shutter")

        val deadline = System.currentTimeMillis() + 5000L
        while (System.currentTimeMillis() < deadline) {
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."
            val root = safeRoot()
            if (root != null) {
                val node = findMatchingActionNode(root, matchTerms, matchIds, excludeTerms = listOf("switch", "flip", "selfie", "front camera", "video"))
                if (node != null && clickNodeOrAncestor(node)) {
                    return true to "Captured photo."
                }
            }
            if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
        }
        return false to "Could not find the camera shutter button to take a photo."
    }

    private fun queryLatestImageUri(): Uri? {
        val projection = arrayOf(
            MediaStore.Images.Media._ID,
            MediaStore.Images.Media.DATE_ADDED,
            MediaStore.Images.Media.DATE_MODIFIED
        )
        return try {
            contentResolver.query(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                projection,
                null,
                null,
                "${MediaStore.Images.Media.DATE_ADDED} DESC, ${MediaStore.Images.Media._ID} DESC"
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val id = cursor.getLong(0)
                    ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
                } else {
                    null
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "queryLatestImageUri failed: ${e.message}")
            null
        }
    }

    private fun resolveWhatsAppPackage(): String? {
        val candidates = listOf("com.whatsapp", "com.whatsapp.w4b")
        return candidates.firstOrNull { pkg ->
            packageManager.getLaunchIntentForPackage(pkg) != null
        }
    }

    private fun sendLatestPhotoOnWhatsApp(contactName: String, planId: Long): Pair<Boolean, String> {
        val imageUri = queryLatestImageUri()
            ?: return false to "No recent photo found in MediaStore. Check Photos/Storage permission."
        return shareSpecificImageUriOnWhatsApp(imageUri, contactName, planId)
    }

    private fun shareSpecificImageUriOnWhatsApp(
        imageUri: Uri,
        contactName: String,
        planId: Long
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }

        val targetPkg = resolveWhatsAppPackage()
            ?: return false to "WhatsApp is not installed on this device."

        return try {
            try {
                grantUriPermission(targetPkg, imageUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {
                // ignore if provider rejects explicit pre-grant; FLAG_GRANT_READ_URI_PERMISSION still applies
            }

            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = "image/*"
                setPackage(targetPkg)
                putExtra(Intent.EXTRA_STREAM, imageUri)
                clipData = ClipData.newRawUri("photo", imageUri)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(shareIntent)

            val cleanContact = contactName.trim()
            if (cleanContact.isEmpty()) {
                return true to "Opened WhatsApp share screen with your latest photo."
            }

            waitForPackageWindow(targetPkg, 6000L, planId)
            if (isPlanCancelled(planId)) return false to "Action plan cancelled."

            // Step 1: Search for the requested contact inside WhatsApp's share picker
            val (searched, searchMsg) = tapSearchAndType(cleanContact, submit = false, planId = planId)
            if (!searched) {
                return false to "Opened WhatsApp, but could not search for $cleanContact: $searchMsg"
            }

            if (!sleepCancellable(1500L, planId)) return false to "Action plan cancelled."

            // Step 2: Select the matching contact row
            var contactClicked = false
            val rowDeadline = System.currentTimeMillis() + 4500L
            val lowerContact = cleanContact.lowercase(Locale.ROOT)
            while (System.currentTimeMillis() < rowDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    val rowNode = findContactRowNode(root, lowerContact)
                    if (rowNode != null && clickNodeOrAncestor(rowNode)) {
                        contactClicked = true
                        break
                    }
                }
                if (!sleepCancellable(350L, planId)) return false to "Action plan cancelled."
            }

            if (!contactClicked) {
                return false to "Could not find WhatsApp contact matching $cleanContact."
            }

            // Step 3: Tap WhatsApp's green Next / Forward FAB to open the media preview screen
            if (!sleepCancellable(1200L, planId)) return false to "Action plan cancelled."
            val nextFab = waitForWhatsAppSendButton(planId, 3000L)
            if (nextFab != null) {
                clickNodeOrAncestor(nextFab)
            }

            // Step 4: Wait for media caption/preview screen and tap final Send button
            if (!sleepCancellable(1800L, planId)) return false to "Action plan cancelled."
            val finalSend = waitForWhatsAppSendButton(planId, 4000L)
            if (finalSend != null && clickNodeOrAncestor(finalSend)) {
                true to "Sent the photo to $cleanContact on WhatsApp."
            } else {
                false to "Selected $cleanContact on WhatsApp, but could not find the Send button."
            }
        } catch (e: Exception) {
            false to "Failed to share photo on WhatsApp: ${e.message}"
        }
    }

    private fun findMatchingActionNode(
        root: AccessibilityNodeInfo,
        terms: List<String>,
        idHints: List<String>,
        excludeTerms: List<String> = emptyList()
    ): AccessibilityNodeInfo? {
        val matches = mutableListOf<Pair<Int, AccessibilityNodeInfo>>()
        collectActionNodesRecursive(root, terms, idHints, excludeTerms, matches, 0)
        matches.sortBy { it.first }
        return matches.firstOrNull()?.second
    }

    private fun collectActionNodesRecursive(
        node: AccessibilityNodeInfo?,
        terms: List<String>,
        idHints: List<String>,
        excludeTerms: List<String>,
        out: MutableList<Pair<Int, AccessibilityNodeInfo>>,
        depth: Int
    ) {
        if (node == null || depth > 25 || out.size > 25) return
        if (node.isVisibleToUser && node.isEnabled) {
            val desc = node.contentDescription?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val text = node.text?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)
            val combined = "$desc $text"

            val excluded = excludeTerms.any { combined.contains(it) || id.contains(it) }
            if (!excluded) {
                val exactTermHit = terms.any { desc == it || text == it }
                val partialTermHit = terms.any { desc.contains(it) || text.contains(it) }
                val idHit = idHints.any { id.contains(it) }
                if (exactTermHit || partialTermHit || idHit) {
                    val score = when {
                        exactTermHit && node.isClickable -> 0
                        idHit && node.isClickable -> 1
                        partialTermHit && node.isClickable -> 2
                        exactTermHit -> 3
                        idHit -> 4
                        else -> 5
                    }
                    out.add(score to node)
                }
            }
        }
        for (i in 0 until node.childCount) {
            collectActionNodesRecursive(node.getChild(i), terms, idHints, excludeTerms, out, depth + 1)
        }
    }

    private fun findContactRowNode(node: AccessibilityNodeInfo?, lowerContact: String, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25 || !node.isVisibleToUser) return null
        if (!node.isEditable && node.isEnabled) {
            val text = node.text?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val desc = node.contentDescription?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            if (text.contains(lowerContact) || desc.contains(lowerContact)) {
                val rect = Rect()
                node.getBoundsInScreen(rect)
                // Ignore the top search bar itself
                if (rect.top > dp(90)) {
                    return node
                }
            }
        }
        for (i in 0 until node.childCount) {
            val found = findContactRowNode(node.getChild(i), lowerContact, depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun waitForWhatsAppSendButton(planId: Long, timeoutMs: Long): AccessibilityNodeInfo? {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (isPlanCancelled(planId)) return null
            val root = safeRoot()
            if (root != null) {
                val btn = findMatchingActionNode(
                    root,
                    terms = listOf("send", "next"),
                    idHints = listOf(":id/send", "send_button", "fab"),
                    excludeTerms = listOf("voice", "emoji", "sticker", "search")
                )
                if (btn != null) return btn
            }
            if (!sleepCancellable(300L, planId)) return null
        }
        return null
    }

    private fun hasWhatsAppNoAccountDialog(node: AccessibilityNodeInfo?, depth: Int = 0): Boolean {
        if (node == null || depth > 14) return false
        if (node.isVisibleToUser) {
            val combined = "${node.text?.toString().orEmpty()} ${node.contentDescription?.toString().orEmpty()}"
                .lowercase(Locale.ROOT)
            if (combined.contains("isn't on whatsapp") ||
                combined.contains("is not on whatsapp") ||
                combined.contains("not on whatsapp") ||
                combined.contains("couldn't find")
            ) {
                return true
            }
        }
        for (i in 0 until node.childCount) {
            if (hasWhatsAppNoAccountDialog(node.getChild(i), depth + 1)) return true
        }
        return false
    }

    private fun findWhatsAppComposerNode(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)
        if (node.isEditable && node.isEnabled && (id.endsWith(":id/entry") || id.contains("entry"))) {
            return node
        }
        for (i in 0 until node.childCount) {
            val found = findWhatsAppComposerNode(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findFirstWhatsAppChatRow(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25 || !node.isVisibleToUser) return null
        val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)
        if (node.isClickable && node.isEnabled && !node.isEditable) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val txt = node.text?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val desc = node.contentDescription?.toString().orEmpty().trim().lowercase(Locale.ROOT)
            val combined = "$txt $desc".trim()
            val ignored = setOf(
                "all", "unread", "favorites", "groups", "chats", "updates",
                "communities", "calls", "search", "back", "clear", "meta ai", "new chat"
            )
            val isExcludedLabel = ignored.any { combined == it }
            val isRowId = id.contains("contact_row") ||
                id.contains("row_item") ||
                id.contains("chat_row") ||
                id.contains("conversations_row")
            if (!isExcludedLabel && rect.top > dp(115) && (isRowId || (rect.height() >= dp(44) && rect.width() >= dp(180)))) {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            val found = findFirstWhatsAppChatRow(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    /**
     * Zero-Cloud Native Kotlin WhatsApp UI Automation Chain:
     * 1. Launch WhatsApp -> wait 1.5s
     * 2. Click Search icon -> type contactName via ACTION_SET_TEXT
     * 3. Wait 1.5s -> click first matching chat row
     * 4. Type messageText into com.whatsapp:id/entry (or editable composer)
     * 5. Click Send button (com.whatsapp:id/send or "Send") -> remain on WhatsApp chat (no HOME)
     */
    private fun capturePhotoViaBridgeActivity(
        lens: String,
        planId: Long
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            return false to "CAMERA permission is required to capture a photo."
        }
        return try {
            val cleanLens = if (lens.trim().equals("front", true)) "front" else "rear"
            AndroidBridge.lastCapturedPhotoUri = null
            val latch = AndroidBridge.beginCaptureWait()
            val intent = CameraCaptureActivity.createIntent(
                context = this,
                lens = cleanLens,
                saveToGallery = true,
                shareToWhatsAppContact = ""
            )
            startActivity(intent)

            val deadline = System.currentTimeMillis() + 9500L
            while (System.currentTimeMillis() < deadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                if (latch.await(150L, TimeUnit.MILLISECONDS)) break
            }

            val captured = AndroidBridge.lastCapturedPhotoUri
            if (captured != null) {
                true to "Captured $cleanLens photo and stored it ready for sharing."
            } else {
                false to "Camera capture timed out before saving the photo."
            }
        } catch (e: Exception) {
            false to "Failed to capture $lens photo: ${e.message}"
        }
    }

    private fun resolveContactEmailAddress(nameOrEmail: String): String? {
        val clean = nameOrEmail.trim()
        if (clean.contains("@")) return clean
        if (clean.isEmpty()) return null
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            return null
        }
        return try {
            contentResolver.query(
                ContactsContract.CommonDataKinds.Email.CONTENT_URI,
                arrayOf(
                    ContactsContract.CommonDataKinds.Email.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Email.ADDRESS
                ),
                "${ContactsContract.CommonDataKinds.Email.DISPLAY_NAME} LIKE ?",
                arrayOf("%$clean%"),
                "${ContactsContract.CommonDataKinds.Email.DISPLAY_NAME} ASC"
            )?.use { cursor ->
                val lowerQuery = clean.lowercase(Locale.ROOT)
                var fallbackEmail: String? = null
                while (cursor.moveToNext()) {
                    val name = cursor.getString(0)?.trim().orEmpty()
                    val addr = cursor.getString(1)?.trim().orEmpty()
                    if (addr.isEmpty()) continue
                    if (name.lowercase(Locale.ROOT) == lowerQuery) return addr
                    if (fallbackEmail == null) fallbackEmail = addr
                }
                fallbackEmail
            }
        } catch (e: Exception) {
            Log.w(TAG, "resolveContactEmailAddress failed: ${e.message}")
            null
        }
    }

    private fun sendEmailViaGmail(
        recipient: String,
        subject: String,
        body: String,
        planId: Long
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        if (AndroidBridge.isDeviceLocked(this)) return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        val resolvedEmail = resolveContactEmailAddress(recipient)
            ?: if (recipient.contains("@")) recipient.trim() else null
        return try {
            val gmailPkg = "com.google.android.gm"
            val hasGmail = packageManager.getLaunchIntentForPackage(gmailPkg) != null
            val emailIntent = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:${Uri.encode(resolvedEmail.orEmpty())}")).apply {
                if (!resolvedEmail.isNullOrEmpty()) {
                    putExtra(Intent.EXTRA_EMAIL, arrayOf(resolvedEmail))
                }
                putExtra(Intent.EXTRA_SUBJECT, subject)
                putExtra(Intent.EXTRA_TEXT, body)
                if (hasGmail) setPackage(gmailPkg)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(emailIntent)
            if (hasGmail) {
                waitForPackageWindow(gmailPkg, 4500L, planId)
            }
            if (!sleepCancellable(1500L, planId)) return false to "Action plan cancelled."

            if (resolvedEmail.isNullOrEmpty()) {
                return true to "Opened email draft for $recipient (recipient address not found in contacts)."
            }

            val sendDeadline = System.currentTimeMillis() + 4500L
            while (System.currentTimeMillis() < sendDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    val sendBtn = findMatchingActionNode(
                        root = root,
                        terms = listOf("send"),
                        idHints = listOf(":id/send", "send_button", "action_send"),
                        excludeTerms = listOf("schedule", "feedback", "voice", "attach")
                    )
                    if (sendBtn != null && clickNodeOrAncestor(sendBtn)) {
                        return true to "Sent email to $resolvedEmail."
                    }
                }
                if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
            }
            false to "Opened email draft to $resolvedEmail, but could not tap the Send button."
        } catch (e: Exception) {
            false to "Failed to send email: ${e.message}"
        }
    }

    /**
     * Zero-Cloud Native Kotlin WhatsApp UI Automation Chain:
     * 1. Launch WhatsApp -> wait 1.5s
     * 2. Click Search icon -> type contactName via ACTION_SET_TEXT
     * 3. Wait 1.5s -> click first matching chat row
     * 4. Type messageText into com.whatsapp:id/entry (or editable composer)
     * 5. Click Send button (com.whatsapp:id/send or "Send") -> remain on WhatsApp chat (no HOME)
     */
    fun executeWhatsAppUiChainAsync(contactName: String, messageText: String): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val cleanContact = contactName.trim()
        val cleanMsg = messageText.trim()
        if (cleanContact.isEmpty() || cleanMsg.isEmpty()) {
            return false to "Contact name and message text are required."
        }
        resolveWhatsAppPackage()
            ?: return false to "WhatsApp is not installed on this device."

        cancelActivePlan()
        val planId = activePlanId
        val handler = ensureRunner()
        handler.post {
            executeWhatsAppUiChainBlocking(cleanContact, cleanMsg, planId)
        }
        return true to "Executing native WhatsApp chain for $cleanContact."
    }

    private fun executeWhatsAppUiChainBlocking(
        contactName: String,
        messageText: String,
        planId: Long
    ): Pair<Boolean, String> {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            return false to AndroidBridge.POWER_OFF_ERROR_MESSAGE
        }
        if (AndroidBridge.isDeviceLocked(this)) {
            return false to AndroidBridge.LOCKED_ERROR_MESSAGE
        }
        val cleanContact = contactName.trim()
        val cleanMsg = messageText.trim()
        if (cleanContact.isEmpty() || cleanMsg.isEmpty()) {
            return false to "Contact name and message text are required."
        }
        val targetPkg = resolveWhatsAppPackage()
            ?: return false to "WhatsApp is not installed on this device."

        return try {
            val (opened, openMsg, resolvedPkg) = resolveAndOpenApp("WhatsApp", targetPkg)
            if (!opened) {
                return false to openMsg
            }
            val pkgToWait = resolvedPkg ?: targetPkg
            if (!waitForPackageWindow(pkgToWait, 3500L, planId)) return false to "Action plan cancelled."
            if (!sleepCancellable(1500L, planId)) return false to "Action plan cancelled."

            var searchNode: AccessibilityNodeInfo? = null
            val searchDeadline = System.currentTimeMillis() + 5000L
            while (System.currentTimeMillis() < searchDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    searchNode = findMatchingActionNode(
                        root = root,
                        terms = listOf("search"),
                        idHints = listOf("menuitem_search", ":id/search", "search_icon", "toolbar_search", "search_bar"),
                        excludeTerms = listOf("voice", "camera", "status", "meta")
                    ) ?: findSearchTriggerNode(root)
                    if (searchNode != null) break
                }
                if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
            }
            if (searchNode == null) {
                return false to "Could not find WhatsApp Search icon."
            }
            if (!searchNode.isEditable || !searchNode.isFocused) {
                clickNodeOrAncestor(searchNode)
                if (!sleepCancellable(500L, planId)) return false to "Action plan cancelled."
            }

            var searchEdit: AccessibilityNodeInfo? = null
            val editDeadline = System.currentTimeMillis() + 3500L
            while (System.currentTimeMillis() < editDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    searchEdit = if (focused != null && focused.isEditable) focused
                    else findSearchEditNode(root) ?: findEditableNode(root)
                    if (searchEdit != null) break
                }
                if (!sleepCancellable(250L, planId)) return false to "Action plan cancelled."
            }
            if (searchEdit == null) {
                return false to "Could not find WhatsApp Search input box."
            }
            val searchArgs = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanContact)
            }
            if (!searchEdit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, searchArgs)) {
                clickNodeOrAncestor(searchEdit)
                if (!sleepCancellable(250L, planId)) return false to "Action plan cancelled."
                searchEdit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, searchArgs)
            }

            if (!sleepCancellable(1500L, planId)) return false to "Action plan cancelled."
            val lowerContact = cleanContact.lowercase(Locale.ROOT)
            var chatClicked = false
            val chatDeadline = System.currentTimeMillis() + 3500L
            while (System.currentTimeMillis() < chatDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    val chatRow = findContactRowNode(root, lowerContact)
                        ?: findFirstWhatsAppChatRow(root)
                    if (chatRow != null && clickNodeOrAncestor(chatRow)) {
                        chatClicked = true
                        break
                    }
                }
                if (!sleepCancellable(300L, planId)) return false to "Action plan cancelled."
            }
            if (!chatClicked) {
                return false to "Could not find WhatsApp chat row matching $cleanContact."
            }

            if (!sleepCancellable(900L, planId)) return false to "Action plan cancelled."
            var composerNode: AccessibilityNodeInfo? = null
            val composerDeadline = System.currentTimeMillis() + 4000L
            while (System.currentTimeMillis() < composerDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    composerNode = findWhatsAppComposerNode(root) ?: findEditableNode(root)
                    if (composerNode != null) break
                }
                if (!sleepCancellable(250L, planId)) return false to "Action plan cancelled."
            }
            if (composerNode == null) {
                return false to "Could not find WhatsApp message composer for $cleanContact."
            }
            clickNodeOrAncestor(composerNode)
            if (!sleepCancellable(250L, planId)) return false to "Action plan cancelled."
            val msgArgs = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cleanMsg)
            }
            if (!composerNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, msgArgs)) {
                composerNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                composerNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, msgArgs)
            }

            if (!sleepCancellable(450L, planId)) return false to "Action plan cancelled."
            val sendDeadline = System.currentTimeMillis() + 3500L
            while (System.currentTimeMillis() < sendDeadline) {
                if (isPlanCancelled(planId)) return false to "Action plan cancelled."
                val root = safeRoot()
                if (root != null) {
                    val sendBtn = findMatchingActionNode(
                        root = root,
                        terms = listOf("send"),
                        idHints = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send", ":id/send", "send_button"),
                        excludeTerms = listOf("voice", "mic", "record", "emoji", "sticker", "camera", "search")
                    )
                    if (sendBtn != null && clickNodeOrAncestor(sendBtn)) {
                        clearWhatsAppAutoSend()
                        return true to "Sent WhatsApp message to $cleanContact."
                    }
                }
                if (!sleepCancellable(250L, planId)) return false to "Action plan cancelled."
            }
            false to "Typed message for $cleanContact on WhatsApp, but Send button was not found."
        } catch (e: Exception) {
            false to "WhatsApp automation failed: ${e.message}"
        }
    }

    // --- Node search & heuristic helpers ---

    fun safeRoot(): AccessibilityNodeInfo? {
        return try {
            rootInActiveWindow
        } catch (_: Exception) {
            null
        }
    }

    private fun clickNodeOrAncestor(node: AccessibilityNodeInfo?): Boolean {
        var cursor = node
        var depth = 0
        while (cursor != null && depth < 6) {
            if (cursor.isClickable && cursor.isEnabled) {
                if (cursor.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return true
                }
            }
            cursor = cursor.parent
            depth++
        }
        if (node != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (!rect.isEmpty) {
                return tapAtSync(rect.exactCenterX(), rect.exactCenterY())
            }
        }
        return false
    }

    private fun findSearchTriggerNode(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val candidates = mutableListOf<AccessibilityNodeInfo>()
        collectSearchNodes(root, candidates, 0)
        // Prefer explicit EditText search bars, then buttons with contentDescription "Search"
        candidates.sortBy { node ->
            val desc = node.contentDescription?.toString().orEmpty().lowercase(Locale.ROOT)
            val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)
            when {
                node.isEditable && (desc.contains("search") || id.contains("search")) -> 0
                desc == "search" || id.endsWith("menu_item_search") || id.contains("search_button") -> 1
                desc.contains("search") && !desc.contains("voice") -> 2
                id.contains("search_edit") || id.contains("search_src") || id.contains("search_box") -> 3
                else -> 4
            }
        }
        return candidates.firstOrNull()
    }

    private fun collectSearchNodes(node: AccessibilityNodeInfo?, out: MutableList<AccessibilityNodeInfo>, depth: Int) {
        if (node == null || depth > 25 || out.size > 30) return
        val desc = node.contentDescription?.toString().orEmpty().lowercase(Locale.ROOT)
        val text = node.text?.toString().orEmpty().lowercase(Locale.ROOT)
        val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            node.hintText?.toString().orEmpty().lowercase(Locale.ROOT)
        } else {
            ""
        }
        val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)

        val matchesSearch =
            desc.contains("search") ||
            text.contains("search") ||
            hint.contains("search") ||
            id.contains("search_edit") ||
            id.contains("search_src_text") ||
            id.contains("search_box") ||
            id.endsWith("menu_item_search") ||
            id.contains("search_button")

        val isVoiceSearch = desc.contains("voice search") || desc.contains("microphone") || id.contains("voice_search")
        val isSearchResultInfo = text.length > 36

        if (matchesSearch && !isVoiceSearch && !isSearchResultInfo && node.isVisibleToUser && node.isEnabled) {
            if (node.isClickable || node.isEditable || node.parent?.isClickable == true) {
                out.add(node)
            }
        }

        for (i in 0 until node.childCount) {
            collectSearchNodes(node.getChild(i), out, depth + 1)
        }
    }

    private fun findSearchEditNode(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)
        val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            node.hintText?.toString().orEmpty().lowercase(Locale.ROOT)
        } else {
            ""
        }
        val desc = node.contentDescription?.toString().orEmpty().lowercase(Locale.ROOT)
        if (node.isEditable && node.isEnabled && (id.contains("search") || hint.contains("search") || desc.contains("search"))) {
            return node
        }
        for (i in 0 until node.childCount) {
            val found = findSearchEditNode(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findSearchSubmitButton(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        val desc = node.contentDescription?.toString().orEmpty().lowercase(Locale.ROOT)
        val text = node.text?.toString().orEmpty().lowercase(Locale.ROOT)
        val isVoice = desc.contains("voice") || desc.contains("mic")
        if (!node.isEditable && node.isClickable && node.isEnabled && !isVoice && node.isVisibleToUser) {
            if (desc == "search" || text == "search" || desc == "submit" || desc == "go") {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            val found = findSearchSubmitButton(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findSearchSuggestion(node: AccessibilityNodeInfo?, query: String, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        val lowerQ = query.lowercase(Locale.ROOT)
        val text = node.text?.toString().orEmpty().lowercase(Locale.ROOT)
        if (!node.isEditable && node.isVisibleToUser && text.contains(lowerQ) && text.length <= lowerQ.length + 40) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (rect.top > dp(64) && rect.top < resources.displayMetrics.heightPixels * 0.6) {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            val found = findSearchSuggestion(node.getChild(i), query, depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun collectResultContainers(
        root: AccessibilityNodeInfo,
        minWidth: Int,
        minHeight: Int,
        topCutoff: Int,
        bottomCutoff: Int
    ): List<Pair<AccessibilityNodeInfo, Rect>> {
        val rawCandidates = mutableListOf<Pair<AccessibilityNodeInfo, Rect>>()
        collectResultNodesRecursive(root, minWidth, minHeight, topCutoff, bottomCutoff, false, rawCandidates, 0)

        // Sort top-to-bottom, preferring larger container cards on ties
        rawCandidates.sortWith(compareBy<Pair<AccessibilityNodeInfo, Rect>> { it.second.top }.thenByDescending { it.second.height() })

        // Deduplicate vertically overlapping nested wrappers
        val distinct = mutableListOf<Pair<AccessibilityNodeInfo, Rect>>()
        for (cand in rawCandidates) {
            val rect = cand.second
            val overlapsExisting = distinct.any { (_, existing) ->
                val overlapTop = maxOf(rect.top, existing.top)
                val overlapBottom = minOf(rect.bottom, existing.bottom)
                val overlapH = (overlapBottom - overlapTop).coerceAtLeast(0)
                val minH = minOf(rect.height(), existing.height()).coerceAtLeast(1)
                overlapH.toFloat() / minH.toFloat() > 0.45f
            }
            if (!overlapsExisting) {
                distinct.add(cand)
            }
        }
        return distinct
    }

    private fun collectResultNodesRecursive(
        node: AccessibilityNodeInfo?,
        minWidth: Int,
        minHeight: Int,
        topCutoff: Int,
        bottomCutoff: Int,
        insideChipStrip: Boolean,
        out: MutableList<Pair<AccessibilityNodeInfo, Rect>>,
        depth: Int
    ) {
        if (node == null || depth > 28 || !node.isVisibleToUser) return
        val cls = node.className?.toString().orEmpty().lowercase(Locale.ROOT)
        val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)

        val nowInChipStrip = insideChipStrip ||
            cls.contains("horizontalscrollview") ||
            cls.contains("tablayout") ||
            id.contains("chip") ||
            id.contains("filter") ||
            id.contains("tab_layout") ||
            id.contains("toolbar") ||
            id.contains("action_bar")

        if (node.isClickable && node.isEnabled && !node.isEditable && !nowInChipStrip) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val label = (node.contentDescription?.toString().orEmpty() + " " + node.text?.toString().orEmpty())
                .trim()
                .lowercase(Locale.ROOT)
            val looksLikeNav = IGNORED_RESULT_LABELS.contains(label)
            val isFullScreenRoot = rect.height() > resources.displayMetrics.heightPixels * 0.78f

            if (!looksLikeNav &&
                !isFullScreenRoot &&
                rect.top >= topCutoff &&
                rect.top < bottomCutoff &&
                rect.width() >= minWidth &&
                rect.height() >= minHeight &&
                rect.height() <= resources.displayMetrics.heightPixels * 0.65f
            ) {
                out.add(node to rect)
            }
        }

        for (i in 0 until node.childCount) {
            collectResultNodesRecursive(
                node.getChild(i),
                minWidth,
                minHeight,
                topCutoff,
                bottomCutoff,
                nowInChipStrip,
                out,
                depth + 1
            )
        }
    }

    private fun findPlayerBounds(): Rect? {
        val root = safeRoot() ?: return null
        return findPlayerBoundsRecursive(root, 0)
    }

    private fun findPlayerBoundsRecursive(node: AccessibilityNodeInfo?, depth: Int): Rect? {
        if (node == null || depth > 22 || !node.isVisibleToUser) return null
        val id = node.viewIdResourceName.orEmpty().lowercase(Locale.ROOT)
        val desc = node.contentDescription?.toString().orEmpty().lowercase(Locale.ROOT)
        if (id.contains("watch_player") || id.contains("player_view") || id.contains("video_player") || desc == "video player") {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (rect.width() > dp(180) && rect.height() > dp(120)) {
                return rect
            }
        }
        for (i in 0 until node.childCount) {
            val found = findPlayerBoundsRecursive(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findSeekBarNode(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 24 || !node.isVisibleToUser) return null
        val cls = node.className?.toString().orEmpty()
        if (cls.contains("SeekBar", ignoreCase = true) || node.rangeInfo != null) {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (rect.width() >= dp(120)) return node
        }
        for (i in 0 until node.childCount) {
            val found = findSeekBarNode(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun parseDurationSeconds(desc: String): Int? {
        if (desc.isBlank()) return null
        val lower = desc.lowercase(Locale.ROOT)
        // Match formats like "1 minute 20 seconds of 5 minutes 10 seconds"
        val wordMatch = Regex("of\\s+(?:(\\d+)\\s*hours?\\s*)?(?:(\\d+)\\s*minutes?\\s*)?(?:(\\d+)\\s*seconds?)?").find(lower)
        if (wordMatch != null) {
            val h = wordMatch.groupValues[1].toIntOrNull() ?: 0
            val m = wordMatch.groupValues[2].toIntOrNull() ?: 0
            val s = wordMatch.groupValues[3].toIntOrNull() ?: 0
            val total = h * 3600 + m * 60 + s
            if (total > 0) return total
        }
        // Match formats like "01:20 of 05:10" or "1:02:10 / 2:00:00"
        val timeMatch = Regex("(?:of|/)\\s*(\\d+):(\\d{2})(?::(\\d{2}))?").find(lower)
        if (timeMatch != null) {
            val p1 = timeMatch.groupValues[1].toIntOrNull() ?: 0
            val p2 = timeMatch.groupValues[2].toIntOrNull() ?: 0
            val p3 = timeMatch.groupValues[3].toIntOrNull()
            return if (p3 != null) p1 * 3600 + p2 * 60 + p3 else p1 * 60 + p2
        }
        return null
    }

    private fun findByContentDescription(node: AccessibilityNodeInfo?, lowerQuery: String, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        val desc = node.contentDescription?.toString().orEmpty().lowercase(Locale.ROOT)
        if (desc.contains(lowerQuery) && node.isVisibleToUser) return node
        for (i in 0 until node.childCount) {
            val found = findByContentDescription(node.getChild(i), lowerQuery, depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findEditableNode(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        if (node.isEditable && node.isEnabled) return node
        for (i in 0 until node.childCount) {
            val found = findEditableNode(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findScrollableNode(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 25) return null
        if (node.isScrollable) return node
        for (i in 0 until node.childCount) {
            val found = findScrollableNode(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun nodeSignature(node: AccessibilityNodeInfo, rect: Rect): String {
        val desc = node.contentDescription?.toString().orEmpty().take(48)
        val txt = node.text?.toString().orEmpty().take(48)
        return "$desc|$txt|${rect.top / 40}|${rect.height() / 40}"
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
