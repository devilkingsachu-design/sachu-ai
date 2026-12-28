package com.sachu.assistant

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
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
        const val EXTRA_OPEN_SCREEN_SCANNER = "EXTRA_OPEN_SCREEN_SCANNER"
        const val SCAN_CACHE_FILENAME = "last_scan.jpg"

        @Volatile
        var instance: SachuAccessibilityService? = null
            private set

        /**
         * Captures the active screen via Android 11+ AccessibilityService.takeScreenshot(),
         * saves a compressed JPEG to cacheDir/last_scan.jpg, and launches MainActivity directly
         * into the Sachu Vision Scanner modal.
         */
        fun captureScreenForScan(context: Context, onComplete: (Boolean) -> Unit) {
            val mainHandler = Handler(Looper.getMainLooper())
            if (!AndroidBridge.isMasterPowerOn(context)) {
                mainHandler.post { onComplete(false) }
                return
            }

            val service = instance
            if (service == null) {
                mainHandler.post {
                    Toast.makeText(
                        context,
                        "Enable Accessibility Screen Pilot to use Screen Scanner",
                        Toast.LENGTH_LONG
                    ).show()
                    try {
                        val settingsIntent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        context.startActivity(settingsIntent)
                    } catch (_: Exception) {
                        // ignore
                    }
                    onComplete(false)
                }
                return
            }

            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                mainHandler.post {
                    Toast.makeText(
                        context,
                        "Screen Scanner requires Android 11 or newer.",
                        Toast.LENGTH_SHORT
                    ).show()
                    onComplete(false)
                }
                return
            }

            try {
                service.takeScreenshot(
                    Display.DEFAULT_DISPLAY,
                    service.mainExecutor,
                    object : TakeScreenshotCallback {
                        override fun onSuccess(screenshot: ScreenshotResult) {
                            var saved = false
                            try {
                                val hwBitmap = screenshot.hardwareBuffer.use { buffer ->
                                    Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)
                                }
                                if (hwBitmap != null) {
                                    val softBitmap = hwBitmap.copy(Bitmap.Config.ARGB_8888, false)
                                    hwBitmap.recycle()
                                    if (softBitmap != null) {
                                        val outFile = File(context.cacheDir, SCAN_CACHE_FILENAME)
                                        FileOutputStream(outFile).use { fos ->
                                            softBitmap.compress(Bitmap.CompressFormat.JPEG, 85, fos)
                                            fos.flush()
                                        }
                                        softBitmap.recycle()
                                        saved = outFile.exists() && outFile.length() > 0L
                                    }
                                }
                            } catch (e: Exception) {
                                Log.e(TAG, "Failed saving screenshot: ${e.message}")
                            }

                            mainHandler.post {
                                if (saved && AndroidBridge.isMasterPowerOn(context)) {
                                    try {
                                        val launchIntent = Intent(context, MainActivity::class.java).apply {
                                            addFlags(
                                                Intent.FLAG_ACTIVITY_NEW_TASK or
                                                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                                    Intent.FLAG_ACTIVITY_CLEAR_TOP
                                            )
                                            putExtra(EXTRA_OPEN_SCREEN_SCANNER, true)
                                        }
                                        context.startActivity(launchIntent)
                                    } catch (e: Exception) {
                                        Log.e(TAG, "Failed launching MainActivity for scanner: ${e.message}")
                                    }
                                } else if (!saved) {
                                    Toast.makeText(
                                        context,
                                        "Unable to process captured screenshot.",
                                        Toast.LENGTH_SHORT
                                    ).show()
                                }
                                onComplete(saved)
                            }
                        }

                        override fun onFailure(errorCode: Int) {
                            Log.w(TAG, "takeScreenshot failed with code=$errorCode")
                            mainHandler.post {
                                Toast.makeText(
                                    context,
                                    "Screen capture failed (code $errorCode).",
                                    Toast.LENGTH_SHORT
                                ).show()
                                onComplete(false)
                            }
                        }
                    }
                )
            } catch (e: Exception) {
                Log.e(TAG, "takeScreenshot threw: ${e.message}")
                mainHandler.post {
                    Toast.makeText(
                        context,
                        "Screen capture unavailable right now.",
                        Toast.LENGTH_SHORT
                    ).show()
                    onComplete(false)
                }
            }
        }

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
            "amazon" to "in.amazon.mShop.android.shopping"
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

    private var runnerThread: HandlerThread? = null
    private var runnerHandler: Handler? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var activePlanId: Long = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        if (!AndroidBridge.isMasterPowerOn(this)) return
        ensureRunner()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (!AndroidBridge.isMasterPowerOn(this)) return
        // On-demand automation: steps only run when explicitly invoked via executeActionPlan / runPilotSteps.
    }

    override fun onInterrupt() {
        cancelActivePlan()
    }

    override fun onDestroy() {
        cancelActivePlan()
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
        val total = steps.length()
        val handler = ensureRunner()

        handler.post {
            val results = JSONArray()
            val ctx = PlanContext()
            var allOk = true

            for (i in 0 until total) {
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
                    return@post
                }

                val step = steps.optJSONObject(i) ?: continue
                val type = resolveStepType(step)

                // If the next step requires live online results and device is offline, stop cleanly before failing/hanging
                if ((type == "click_nth_result" || type == "seek_video_seconds") &&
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
                    return@post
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
                if (ok && type == "tap_search_and_type" && !AndroidBridge.checkNetworkAvailable(this)) {
                    var hasOnlineFollowUp = false
                    for (j in (i + 1) until total) {
                        val nextObj = steps.optJSONObject(j) ?: continue
                        val nextType = resolveStepType(nextObj)
                        if (nextType == "click_nth_result" || nextType == "seek_video_seconds") {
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
                        return@post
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
            }

            if (!isPlanCancelled(planId)) {
                onStatus(
                    JSONObject().apply {
                        put("phase", "plan_complete")
                        put("total", total)
                        put("ok", allOk)
                        put("results", results)
                        put("message", if (allOk) "Completed all $total steps." else "Stopped before completing all steps.")
                    }
                )
            }
        }

        return true to total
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

    private fun executeSingleStep(
        step: JSONObject,
        type: String,
        planId: Long,
        ctx: PlanContext
    ): Triple<Boolean, String, JSONObject?> {
        val confirmed = step.optBoolean("confirmed", false)
        return when (type) {
            "global" -> {
                val action = step.optString("action")
                val ok = performGlobalNavigation(action)
                Triple(ok, if (ok) "Performed global action '$action'." else "Global action '$action' failed.", null)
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
            "tap_search_and_type" -> {
                val query = step.optString("query").ifEmpty { step.optString("text") }
                val submit = step.optBoolean("submit", true)
                val (ok, msg) = tapSearchAndType(query, submit, planId)
                if (ok) {
                    ctx.lastSearchQuery = query
                }
                Triple(ok, msg, null)
            }
            "click_nth_result" -> {
                val idx = step.optInt("index", 1)
                val (ok, msg) = clickNthResult(idx, planId)
                Triple(ok, msg, null)
            }
            "seek_video_seconds" -> {
                val secs = step.optInt("seconds", 60)
                val (ok, msg) = seekVideoSeconds(secs, planId)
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
            else -> Triple(false, "Unknown action step type: '$type'.", null)
        }
    }

    // --- Node search & heuristic helpers ---

    private fun safeRoot(): AccessibilityNodeInfo? {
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
