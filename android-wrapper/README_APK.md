# SACHU AI — Android APK Wrapper Guide

This folder contains all ready-to-use native Kotlin & Android files needed to wrap the built web app (`dist/`) into a shareable **Android `.apk`** file where every user brings their own API key (persisted permanently on their device in `localStorage`).

## Contents

- `AndroidManifest.xml` — Full autonomous agent permissions, `android.intent.action.ASSIST` Default Assistant intent filter, `SachuAccessibilityService`, `SachuNotificationListenerService`, `FloatingOrbService`, `QuantumWallpaperService`, and `BootReceiver`.
- `res/values/strings.xml` — App name, Default Assistant label, Notification Listener label, accessibility pilot description, and Live Wallpaper label configured as **Sachu AI**.
- `MainActivity.kt` — Hardware-accelerated `WebView` host with `domStorageEnabled = true`, full runtime permissions bundle request, image file picker support, and `AndroidBridge` injection.
- `AndroidBridge.kt` — JavaScript bridge (`window.AndroidBridge`) exposing:
  - Gemini HTTPS native bridge (`httpPost`)
  - All-Access Permission Hub (`getPermissionStatusJson`, `openAccessibilitySettings`, `openNotificationAccessSettings`, `openAllFilesAccessSettings`, `openWriteSettings`, `requestIgnoreBatteryOptimizations`, `requestAllRuntimePermissions`, `toggleFloatingOrb`, `setDefaultAssistant`, `setLiveWallpaper`)
  - Communication (`getRecentNotifications`, `replyToNotification`, `getRecentSms`, `sendSms`, `getContactsJson`, `callContact`, `controlCall`, `getUpcomingEventsJson`)
  - Storage & App Manager (`scanUnwantedFiles`, `deleteFiles`, `getInstalledApps`, `launchApp`, `uninstallApp`)
  - Hardware, Clipboard, Maps & Pilot (`setSystemSetting`, `getDeviceStatusJson`, `navigateTo`, `getClipboardText`, `runPilotAction`, `performSystemAction`)
- `SachuAccessibilityService.kt` + `res/xml/accessibility_service_config.xml` — Cross-app UI pilot service supporting global navigation, scrolling, text input, tapping, and confirmation-gated sensitive actions.
- `SachuNotificationListenerService.kt` — Reads recent WhatsApp, Gmail, Telegram, and SMS notifications and sends inline `RemoteInput` replies.
- `BootReceiver.kt` — Restores the floating assistant orb on device boot when enabled.
- `FloatingOrbService.kt` — Foreground overlay service drawing a draggable, pulsing cyan/magenta holographic orb over all apps.
- `QuantumWallpaperService.kt` + `res/xml/quantum_wallpaper.xml` — Interactive OLED black harmonic particle core Live Wallpaper with tap-to-launch assistant support.
- `build.gradle.kts` — Android application Gradle configuration (`minSdk = 26`, `targetSdk = 34`).

## Step 1: Build the Web App

From the project root:

```bash
npm install
npm run build
```

This creates the production bundle in `dist/`.

## Step 2: Create or Open an Android Project in Android Studio

### Option A: Capacitor (Recommended)
1. Install Capacitor CLI if you have not already:
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/android
   npx cap add android
   npx cap copy android
   ```
2. Copy the files from `/android-wrapper/` into `android/app/src/main/`:
   - `AndroidManifest.xml` → `android/app/src/main/AndroidManifest.xml`
   - `*.kt` → `android/app/src/main/java/com/sachu/assistant/`
   - `res/values/strings.xml` → `android/app/src/main/res/values/strings.xml`
   - `res/xml/accessibility_service_config.xml` → `android/app/src/main/res/xml/accessibility_service_config.xml`
   - `res/xml/quantum_wallpaper.xml` → `android/app/src/main/res/xml/quantum_wallpaper.xml`
3. Open the Android project in Android Studio:
   ```bash
   npx cap open android
   ```

### Option B: Direct Android Studio WebView Project
1. Create a new **Empty Activity** project in Android Studio with package name `com.sachu.assistant`.
2. Copy `dist/*` into `app/src/main/assets/www/`.
3. Replace `AndroidManifest.xml`, `build.gradle.kts`, add the Kotlin files into `app/src/main/java/com/sachu/assistant/`, and copy `res/values/strings.xml`, `res/xml/accessibility_service_config.xml`, and `res/xml/quantum_wallpaper.xml`.

## Step 3: Build a Shareable `.apk`

In Android Studio:
1. Wait for Gradle Sync to finish.
2. Select **Build → Build Bundle(s) / APK(s) → Build APK(s)** (or **Generate Signed Bundle / APK** for a signed release APK).
3. Locate the generated file at `app/build/outputs/apk/debug/app-debug.apk` (or `release/app-release.apk`).
4. Share the `.apk` with friends! Each user installs it, sees the **INITIALIZE CORE** modal on first launch, enters their own Google Gemini or OpenRouter API key, and it stays saved privately in their phone's local storage.

## Rebranding Later

To rename the assistant across the web UI, edit the constants at the top of `src/config/branding.ts`. In Android, update `res/values/strings.xml`.
