package com.sachu.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.media.ImageReader
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.MediaStore
import android.util.Log
import android.util.Size
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Fast native Camera2 direct gallery capture Activity (zero external CameraX Gradle dependencies).
 * Opens front or back lens, waits ~1s for AE/AF lock, saves a high-resolution JPEG straight into
 * MediaStore (`DCIM/SachuAI`) so it appears immediately in the Android Gallery, and optionally
 * shares the captured URI to a requested WhatsApp contact via Accessibility automation.
 */
class CameraCaptureActivity : Activity() {

    companion object {
        private const val TAG = "SachuCameraCapture"
        const val EXTRA_LENS = "extra_lens"
        const val EXTRA_SAVE_TO_GALLERY = "extra_save_to_gallery"
        const val EXTRA_SHARE_WHATSAPP_CONTACT = "extra_share_whatsapp_contact"

        fun createIntent(
            context: Context,
            lens: String = "back",
            saveToGallery: Boolean = true,
            shareToWhatsAppContact: String = ""
        ): Intent {
            return Intent(context, CameraCaptureActivity::class.java).apply {
                putExtra(EXTRA_LENS, if (lens.equals("front", true)) "front" else "back")
                putExtra(EXTRA_SAVE_TO_GALLERY, saveToGallery)
                if (shareToWhatsAppContact.isNotBlank()) {
                    putExtra(EXTRA_SHARE_WHATSAPP_CONTACT, shareToWhatsAppContact.trim())
                }
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
        }
    }

    private lateinit var textureView: TextureView
    private lateinit var statusLabel: TextView

    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var cameraId: String? = null
    private var sensorOrientation = 90
    private var isFrontLens = false
    private var captureTriggered = false
    private var finishedCapture = false

    private var saveToGallery = true
    private var shareWhatsAppContact = ""

    private val surfaceListener = object : TextureView.SurfaceTextureListener {
        override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
            openRequestedCamera()
        }

        override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {}
        override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean = true
        override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (!AndroidBridge.isMasterPowerOn(this) || AndroidBridge.isDeviceLocked(this)) {
            finish()
            return
        }

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        isFrontLens = intent.getStringExtra(EXTRA_LENS).equals("front", ignoreCase = true)
        saveToGallery = intent.getBooleanExtra(EXTRA_SAVE_TO_GALLERY, true)
        shareWhatsAppContact = intent.getStringExtra(EXTRA_SHARE_WHATSAPP_CONTACT).orEmpty().trim()

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        textureView = TextureView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        statusLabel = TextView(this).apply {
            text = if (isFrontLens) "Sachu AI — Front camera focus lock..." else "Sachu AI — Rear camera focus lock..."
            setTextColor(Color.parseColor("#67E8F9"))
            textSize = 14f
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#99050508"))
            setPadding(36, 20, 36, 20)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            ).apply {
                bottomMargin = 96
            }
        }

        root.addView(textureView)
        root.addView(statusLabel)
        setContentView(root)

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            updateStatus("CAMERA permission required.")
            AndroidBridge.speakFromService(this, "Camera permission is required to capture a gallery photo.")
            mainHandler.postDelayed({ finish() }, 900L)
            return
        }

        startBackgroundThread()
        if (textureView.isAvailable) {
            openRequestedCamera()
        } else {
            textureView.surfaceTextureListener = surfaceListener
        }
    }

    private fun startBackgroundThread() {
        val thread = HandlerThread("SachuCameraThread").apply { start() }
        cameraThread = thread
        cameraHandler = Handler(thread.looper)
    }

    private fun stopBackgroundThread() {
        cameraThread?.quitSafely()
        try {
            cameraThread?.join(500L)
        } catch (_: InterruptedException) {
            // ignore
        }
        cameraThread = null
        cameraHandler = null
    }

    @SuppressLint("MissingPermission")
    private fun openRequestedCamera() {
        val manager = getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: run {
            failAndClose("Camera service unavailable.")
            return
        }
        val desiredFacing = if (isFrontLens) {
            CameraCharacteristics.LENS_FACING_FRONT
        } else {
            CameraCharacteristics.LENS_FACING_BACK
        }

        try {
            var chosenId: String? = null
            var chosenSize = Size(1920, 1080)
            for (id in manager.cameraIdList) {
                val chars = manager.getCameraCharacteristics(id)
                val facing = chars.get(CameraCharacteristics.LENS_FACING)
                if (facing == desiredFacing || chosenId == null) {
                    val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
                    val sizes = map?.getOutputSizes(ImageFormat.JPEG)
                    if (!sizes.isNullOrEmpty()) {
                        // Pick highest crisp resolution up to ~12MP to keep capture & share snappy
                        val best = sizes
                            .filter { it.width.toLong() * it.height.toLong() <= 12_500_000L }
                            .maxByOrNull { it.width.toLong() * it.height.toLong() }
                            ?: sizes.maxByOrNull { it.width.toLong() * it.height.toLong() }
                        if (best != null) chosenSize = best
                    }
                    sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
                    chosenId = id
                    if (facing == desiredFacing) break
                }
            }

            if (chosenId == null) {
                failAndClose("No compatible camera lens found.")
                return
            }
            cameraId = chosenId

            imageReader = ImageReader.newInstance(chosenSize.width, chosenSize.height, ImageFormat.JPEG, 2).apply {
                setOnImageAvailableListener({ reader ->
                    val image = try { reader.acquireLatestImage() } catch (_: Exception) { null } ?: return@setOnImageAvailableListener
                    try {
                        val buffer = image.planes[0].buffer
                        val bytes = ByteArray(buffer.remaining())
                        buffer.get(bytes)
                        handleCapturedBytes(bytes)
                    } catch (e: Exception) {
                        Log.e(TAG, "Failed reading JPEG buffer: ${e.message}")
                        failAndClose("Could not read captured image.")
                    } finally {
                        image.close()
                    }
                }, cameraHandler)
            }

            manager.openCamera(chosenId, object : CameraDevice.StateCallback() {
                override fun onOpened(device: CameraDevice) {
                    cameraDevice = device
                    createPreviewSession(device)
                }

                override fun onDisconnected(device: CameraDevice) {
                    device.close()
                    cameraDevice = null
                    if (!finishedCapture) failAndClose("Camera disconnected.")
                }

                override fun onError(device: CameraDevice, error: Int) {
                    device.close()
                    cameraDevice = null
                    if (!finishedCapture) failAndClose("Camera error ($error).")
                }
            }, cameraHandler)
        } catch (e: Exception) {
            Log.e(TAG, "openRequestedCamera failed: ${e.message}")
            failAndClose("Failed to open camera: ${e.message}")
        }
    }

    private fun createPreviewSession(device: CameraDevice) {
        val surfaceTexture = textureView.surfaceTexture ?: run {
            failAndClose("Camera preview surface unavailable.")
            return
        }
        val previewSurface = Surface(surfaceTexture)
        val jpegSurface = imageReader?.surface ?: run {
            failAndClose("Image reader unavailable.")
            return
        }

        try {
            val previewRequest = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                addTarget(previewSurface)
                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_AUTO_FLASH)
            }

            @Suppress("DEPRECATION")
            device.createCaptureSession(
                listOf(previewSurface, jpegSurface),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        if (cameraDevice == null || isFinishing) return
                        captureSession = session
                        try {
                            session.setRepeatingRequest(previewRequest.build(), null, cameraHandler)
                            // Allow 1.0s focus/AE lock before auto-capture
                            cameraHandler?.postDelayed({ triggerStillCapture() }, 1050L)
                        } catch (e: Exception) {
                            failAndClose("Preview start failed: ${e.message}")
                        }
                    }

                    override fun onConfigureFailed(session: CameraCaptureSession) {
                        failAndClose("Camera session configuration failed.")
                    }
                },
                cameraHandler
            )
        } catch (e: Exception) {
            failAndClose("Camera preview setup failed: ${e.message}")
        }
    }

    private fun triggerStillCapture() {
        if (captureTriggered || finishedCapture) return
        val device = cameraDevice ?: return
        val session = captureSession ?: return
        val jpegSurface = imageReader?.surface ?: return
        captureTriggered = true
        updateStatus("Capturing photo...")

        try {
            val captureBuilder = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
                addTarget(jpegSurface)
                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_AUTO_FLASH)
                set(CaptureRequest.JPEG_QUALITY, 92.toByte())
                val rotation = if (isFrontLens) (sensorOrientation + 0) % 360 else sensorOrientation % 360
                set(CaptureRequest.JPEG_ORIENTATION, rotation)
            }

            session.stopRepeating()
            session.capture(
                captureBuilder.build(),
                object : CameraCaptureSession.CaptureCallback() {
                    override fun onCaptureCompleted(
                        session: CameraCaptureSession,
                        request: CaptureRequest,
                        result: TotalCaptureResult
                    ) {
                        Log.i(TAG, "Still capture completed.")
                    }
                },
                cameraHandler
            )
        } catch (e: Exception) {
            failAndClose("Still capture failed: ${e.message}")
        }
    }

    private fun handleCapturedBytes(bytes: ByteArray) {
        if (finishedCapture) return
        finishedCapture = true

        val fileProviderUri = saveJpegToFileProviderCache(bytes)
        val galleryUri = if (saveToGallery) {
            saveJpegToGallery(bytes)
        } else {
            null
        }
        val uri = galleryUri ?: fileProviderUri ?: saveJpegToCache(bytes)

        if (uri == null) {
            failAndClose("Failed to save captured photo to Gallery.")
            return
        }

        val lensLabel = if (isFrontLens) "front" else "rear"
        val pipelineWaiting = AndroidBridge.notifyPhotoCaptured(fileProviderUri ?: uri, lensLabel)

        val contact = shareWhatsAppContact
        if (contact.isNotEmpty()) {
            updateStatus("Saved to Gallery. Sending to $contact...")
            val service = SachuAccessibilityService.instance
            if (service != null) {
                service.shareImageUriOnWhatsAppAsync(uri, contact)
            } else {
                // Fallback: still open WhatsApp share picker with the new gallery image
                try {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "image/*"
                        setPackage("com.whatsapp")
                        putExtra(Intent.EXTRA_STREAM, uri)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(shareIntent)
                    AndroidBridge.speakFromService(
                        this,
                        "Photo saved to Gallery. Enable Accessibility Service so I can select $contact and tap Send automatically."
                    )
                } catch (e: Exception) {
                    AndroidBridge.speakFromService(this, "Photo saved to Gallery, but WhatsApp could not be opened.")
                }
            }
        } else if (pipelineWaiting) {
            updateStatus("Captured $lensLabel photo.")
        } else {
            updateStatus("Saved to DCIM/SachuAI.")
            AndroidBridge.speakFromService(this, "Photo captured and saved to your gallery.")
        }

        mainHandler.postDelayed({ finish() }, 350L)
    }

    private fun saveJpegToFileProviderCache(bytes: ByteArray): Uri? {
        return try {
            val dir = File(cacheDir, "sachu_captures").apply { mkdirs() }
            val file = File(dir, "sachu_${System.currentTimeMillis()}.jpg")
            FileOutputStream(file).use { out ->
                out.write(bytes)
                out.flush()
            }
            FileProvider.getUriForFile(this, "${packageName}.fileprovider", file)
        } catch (e: Exception) {
            Log.e(TAG, "saveJpegToFileProviderCache failed: ${e.message}")
            null
        }
    }

    private fun saveJpegToGallery(bytes: ByteArray): Uri? {
        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val fileName = "SACHU_$stamp.jpg"

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_DCIM}/SachuAI")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: return null
                contentResolver.openOutputStream(uri)?.use { out ->
                    out.write(bytes)
                    out.flush()
                }
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                contentResolver.update(uri, values, null, null)
                uri
            } else {
                val dcimDir = File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM),
                    "SachuAI"
                )
                if (!dcimDir.exists()) dcimDir.mkdirs()
                val file = File(dcimDir, fileName)
                FileOutputStream(file).use { out ->
                    out.write(bytes)
                    out.flush()
                }
                MediaScannerConnection.scanFile(this, arrayOf(file.absolutePath), arrayOf("image/jpeg"), null)
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DATA, file.absolutePath)
                    put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                }
                contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            }
        } catch (e: Exception) {
            Log.e(TAG, "saveJpegToGallery failed: ${e.message}")
            null
        }
    }

    private fun saveJpegToCache(bytes: ByteArray): Uri? {
        return try {
            val file = File(cacheDir, "sachu_capture_${System.currentTimeMillis()}.jpg")
            FileOutputStream(file).use { it.write(bytes) }
            Uri.fromFile(file)
        } catch (_: Exception) {
            null
        }
    }

    private fun updateStatus(msg: String) {
        mainHandler.post {
            if (this::statusLabel.isInitialized) {
                statusLabel.text = msg
            }
        }
    }

    private fun failAndClose(msg: String) {
        Log.e(TAG, msg)
        AndroidBridge.notifyPhotoCaptured(null, if (isFrontLens) "front" else "rear")
        updateStatus(msg)
        AndroidBridge.speakFromService(this, msg)
        mainHandler.postDelayed({ finish() }, 650L)
    }

    private fun closeCamera() {
        try {
            captureSession?.close()
            captureSession = null
            cameraDevice?.close()
            cameraDevice = null
            imageReader?.close()
            imageReader = null
        } catch (_: Exception) {
            // ignore
        }
    }

    override fun onPause() {
        closeCamera()
        stopBackgroundThread()
        super.onPause()
    }

    override fun onDestroy() {
        if (!finishedCapture) {
            AndroidBridge.notifyPhotoCaptured(null, if (isFrontLens) "front" else "rear")
        }
        closeCamera()
        stopBackgroundThread()
        super.onDestroy()
    }
}
