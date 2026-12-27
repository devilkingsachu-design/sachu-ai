package com.sachu.assistant

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

/**
 * Full Accessibility UI Pilot Service allowing Sachu AI to execute user-approved
 * global navigation, scrolling, text input, tapping, and multi-step cross-app automation.
 * High-risk actions (sending, deleting, purchasing) require explicit confirmation=true.
 */
class SachuAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: SachuAccessibilityService? = null
            private set

        private val SENSITIVE_KEYWORDS = listOf(
            "send", "pay", "buy", "purchase", "checkout", "place order",
            "delete", "remove permanently", "uninstall", "transfer", "confirm payment"
        )
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // On-demand automation: pilot steps only execute when explicitly invoked via runPilotSteps.
    }

    override fun onInterrupt() {
        // No continuous loop to interrupt.
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    fun performGlobalNavigation(action: String): Boolean {
        val code = when (action.lowercase()) {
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

    fun clickByText(targetText: String, confirmed: Boolean = false): Pair<Boolean, String> {
        val trimmed = targetText.trim()
        if (trimmed.isEmpty()) return false to "Empty target text."

        val lower = trimmed.lowercase()
        if (!confirmed && SENSITIVE_KEYWORDS.any { lower.contains(it) }) {
            return false to "CONFIRMATION_REQUIRED:Action '$trimmed' requires explicit user confirmation."
        }

        val root = rootInActiveWindow ?: return false to "No active window available."
        val matches = root.findAccessibilityNodeInfosByText(trimmed)
        if (matches.isNullOrEmpty()) {
            return false to "Could not find UI element matching '$trimmed'."
        }

        for (node in matches) {
            var cursor: AccessibilityNodeInfo? = node
            while (cursor != null) {
                if (cursor.isClickable && cursor.isEnabled) {
                    val ok = cursor.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    return ok to if (ok) "Clicked '$trimmed'." else "Click failed on '$trimmed'."
                }
                cursor = cursor.parent
            }
        }
        return false to "Found '$trimmed', but no clickable parent element."
    }

    fun inputText(text: String): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No active window available."
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        val target = focused ?: findEditableNode(root)
            ?: return false to "No editable text field found on screen."

        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return ok to if (ok) "Entered text." else "Failed to enter text into focused field."
    }

    fun scroll(direction: String): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No active window available."
        val scrollable = findScrollableNode(root)
            ?: return false to "No scrollable view found on screen."

        val action = when (direction.lowercase()) {
            "down", "forward", "next" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            "up", "backward", "prev", "previous" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            else -> return false to "Unsupported scroll direction '$direction'."
        }
        val ok = scrollable.performAction(action)
        return ok to if (ok) "Scrolled $direction." else "Scroll $direction failed."
    }

    fun tapAt(x: Float, y: Float): Pair<Boolean, String> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return false to "Coordinate tap requires Android 7.0+."
        }
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 80)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val ok = dispatchGesture(gesture, null, null)
        return ok to if (ok) "Tapped ($x, $y)." else "Gesture dispatch failed."
    }

    fun runPilotSteps(json: String): String {
        val results = JSONArray()
        return try {
            val trimmed = json.trim()
            val steps = if (trimmed.startsWith("[")) {
                JSONArray(trimmed)
            } else {
                val obj = JSONObject(trimmed)
                obj.optJSONArray("steps") ?: JSONArray().put(obj)
            }

            var allOk = true
            for (i in 0 until steps.length()) {
                val step = steps.optJSONObject(i) ?: continue
                val type = step.optString("type").lowercase()
                val confirmed = step.optBoolean("confirmed", false)

                val (ok, message) = when (type) {
                    "global" -> {
                        val action = step.optString("action")
                        val success = performGlobalNavigation(action)
                        success to if (success) "Performed global action '$action'." else "Global action '$action' failed."
                    }
                    "open_app" -> {
                        val pkg = step.optString("packageName")
                        val launchIntent = packageManager.getLaunchIntentForPackage(pkg)
                        if (launchIntent != null) {
                            launchIntent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                            startActivity(launchIntent)
                            true to "Opened $pkg."
                        } else {
                            false to "App not found: $pkg."
                        }
                    }
                    "click_text" -> clickByText(step.optString("text"), confirmed)
                    "input_text" -> inputText(step.optString("text"))
                    "scroll" -> scroll(step.optString("direction", "down"))
                    "tap" -> tapAt(step.optDouble("x", 0.0).toFloat(), step.optDouble("y", 0.0).toFloat())
                    "wait" -> {
                        val ms = step.optLong("ms", 400L).coerceIn(50L, 4000L)
                        Thread.sleep(ms)
                        true to "Waited ${ms}ms."
                    }
                    else -> false to "Unknown pilot step type: '$type'."
                }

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

    private fun findEditableNode(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        node ?: return null
        if (node.isEditable && node.isEnabled) return node
        for (i in 0 until node.childCount) {
            val found = findEditableNode(node.getChild(i))
            if (found != null) return found
        }
        return null
    }

    private fun findScrollableNode(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        node ?: return null
        if (node.isScrollable) return node
        for (i in 0 until node.childCount) {
            val found = findScrollableNode(node.getChild(i))
            if (found != null) return found
        }
        return null
    }
}
