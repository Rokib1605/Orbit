package dev.orbit.friends.orbit

// Native Android channels for Adda (priority 1-2).
// Injected into the generated android/ shell by tool/prepare.sh;
// android/ itself is not committed. Fail-closed throughout:
// errors carry bounded codes only, never secret material, and
// there is no plaintext fallback anywhere below.
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PictureInPictureParams
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Rational
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.content.pm.PackageManager
import android.media.MediaRecorder
import java.io.File
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object AddaNativeChannels {
    private var appLinkChannel: MethodChannel? = null
    private var initialLink: String? = null

    private val aliasPattern = Regex("^adda-(vault|mls)-[A-Za-z0-9_-]{1,1024}$")
    private const val DEVICE_PROOF_ALIAS = "adda-device-proof-v1"
    private const val MAX_PLAINTEXT = 262144

    fun register(activity: Activity, engine: FlutterEngine, intent: Intent?) {
        initialLink = intent?.dataString
        val messenger = engine.dartExecutor.binaryMessenger
        MethodChannel(messenger, "adda/secure_vault")
            .setMethodCallHandler { call, result -> vault(call, result) }
        MethodChannel(messenger, "adda/device_proof")
            .setMethodCallHandler { call, result -> deviceProof(call, result) }
        MethodChannel(messenger, "adda/biometric")
            .setMethodCallHandler { call, result -> biometric(activity, call, result) }
        MethodChannel(messenger, "adda/voice")
            .setMethodCallHandler { call, result -> voice(activity, call, result) }
        MethodChannel(messenger, "adda/attachment_picker")
            .setMethodCallHandler { call, result -> picker(activity, call, result) }
        MethodChannel(messenger, "adda/temp_files")
            .setMethodCallHandler { call, result -> tempFiles(activity, call, result) }
        MethodChannel(messenger, "adda/notifications")
            .setMethodCallHandler { call, result -> notifications(activity, call, result) }
        MethodChannel(messenger, "adda/push_token")
            .setMethodCallHandler { _, result ->
                // No Firebase project/google-services config in
                // this build: fail closed, never invent a token.
                result.error("provider_unconfigured", null, null)
            }
        MethodChannel(messenger, "adda/camera_permission")
            .setMethodCallHandler { call, result ->
                permission(activity, android.Manifest.permission.CAMERA, 7101, call, result)
            }
        MethodChannel(messenger, "adda/mic_permission")
            .setMethodCallHandler { call, result ->
                permission(activity, android.Manifest.permission.RECORD_AUDIO, 7102, call, result)
            }
        MethodChannel(messenger, "adda/audio_focus")
            .setMethodCallHandler { call, result -> audioFocus(activity, call, result) }
        MethodChannel(messenger, "adda/pip")
            .setMethodCallHandler { call, result -> pip(activity, call, result) }
        MethodChannel(messenger, "adda/call_audio")
            .setMethodCallHandler { call, result -> callAudio(activity, call, result) }
        appLinkChannel = MethodChannel(messenger, "adda/app_links")
        appLinkChannel?.setMethodCallHandler { call, result ->
            when (call.method) {
                "initialLink" -> {
                    val link = initialLink
                    initialLink = null // delivered once, never replayed
                    result.success(link)
                }
                else -> result.notImplemented()
            }
        }
    }

    fun onNewIntent(intent: Intent?) {
        val link = intent?.dataString ?: return
        // Dart validates host/path/state fail-closed before use.
        appLinkChannel?.invokeMethod("onLink", link)
    }

    private fun keyStore(): KeyStore =
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun b64(bytes: ByteArray): String =
        Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun unb64(value: String): ByteArray =
        Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP)

    // ---- adda/secure_vault: AES-256-GCM wrap/unwrap/deleteKey ----
    private fun vaultKey(alias: String, create: Boolean): SecretKey? {
        val ks = keyStore()
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) return null
        val generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build())
        return generator.generateKey()
    }

    private fun vault(call: MethodCall, result: MethodChannel.Result) {
        val alias = call.argument<String>("alias")
        if (alias == null || !aliasPattern.matches(alias)) {
            result.error("invalid_alias", null, null); return
        }
        try {
            when (call.method) {
                "wrap" -> {
                    val plaintext = call.argument<String>("plaintext")
                    if (plaintext.isNullOrEmpty() || plaintext.length > MAX_PLAINTEXT) {
                        result.error("invalid_plaintext", null, null); return
                    }
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(Cipher.ENCRYPT_MODE, vaultKey(alias, true))
                    val sealed = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
                    result.success(b64(cipher.iv) + "." + b64(sealed))
                }
                "unwrap" -> {
                    val wrapped = call.argument<String>("wrapped")
                    val parts = wrapped?.split(".")
                    if (parts == null || parts.size != 2) {
                        result.error("malformed_blob", null, null); return
                    }
                    val key = vaultKey(alias, false)
                    if (key == null) {
                        result.error("key_missing", null, null); return
                    }
                    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                    cipher.init(
                        Cipher.DECRYPT_MODE, key,
                        GCMParameterSpec(128, unb64(parts[0])))
                    result.success(
                        String(cipher.doFinal(unb64(parts[1])), Charsets.UTF_8))
                }
                "deleteKey" -> {
                    val ks = keyStore()
                    if (ks.containsAlias(alias)) ks.deleteEntry(alias)
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        } catch (e: KeyPermanentlyInvalidatedException) {
            result.error("key_invalidated", null, null)
        } catch (e: Exception) {
            result.error("vault_error", null, null)
        }
    }

    // ---- adda/device_proof: EC P-256 Keystore key, DER signature ----
    private fun deviceProof(call: MethodCall, result: MethodChannel.Result) {
        try {
            val ks = keyStore()
            if (!ks.containsAlias(DEVICE_PROOF_ALIAS)) {
                val generator = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
                generator.initialize(
                    KeyGenParameterSpec.Builder(
                        DEVICE_PROOF_ALIAS, KeyProperties.PURPOSE_SIGN)
                        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                        .setDigests(KeyProperties.DIGEST_SHA256)
                        .build())
                generator.generateKeyPair()
            }
            when (call.method) {
                "generateKey" -> {
                    val cert = ks.getCertificate(DEVICE_PROOF_ALIAS)
                    val privateKey = ks.getKey(DEVICE_PROOF_ALIAS, null) as PrivateKey
                    val info = KeyFactory.getInstance(
                        privateKey.algorithm, "AndroidKeyStore")
                        .getKeySpec(privateKey, KeyInfo::class.java)
                    val hardware = if (Build.VERSION.SDK_INT >= 31) {
                        info.securityLevel != KeyProperties.SECURITY_LEVEL_SOFTWARE
                    } else {
                        @Suppress("DEPRECATION") info.isInsideSecureHardware
                    }
                    result.success(mapOf(
                        "spki" to b64(cert.publicKey.encoded),
                        "hardwareBacked" to hardware))
                }
                "sign" -> {
                    val challenge = call.argument<String>("challenge")
                    if (challenge.isNullOrEmpty() || challenge.length > 8192) {
                        result.error("invalid_challenge", null, null); return
                    }
                    val signer = Signature.getInstance("SHA256withECDSA")
                    signer.initSign(ks.getKey(DEVICE_PROOF_ALIAS, null) as PrivateKey)
                    signer.update(challenge.toByteArray(Charsets.UTF_8))
                    result.success(mapOf("signature" to b64(signer.sign())))
                }
                else -> result.notImplemented()
            }
        } catch (e: KeyPermanentlyInvalidatedException) {
            result.error("key_invalidated", null, null)
        } catch (e: Exception) {
            result.error("device_proof_error", null, null)
        }
    }

    // ---- adda/biometric: framework BiometricPrompt (API 28+) ----
    private fun biometric(
        activity: Activity, call: MethodCall, result: MethodChannel.Result) {
        if (Build.VERSION.SDK_INT < 28) {
            when (call.method) {
                "availability" -> result.success("unavailable")
                "authenticate" -> result.success(false)
                else -> result.notImplemented()
            }
            return
        }
        val manager = activity.getSystemService(BiometricManager::class.java)
        val can = manager?.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_WEAK)
            ?: BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
        when (call.method) {
            "availability" -> result.success(when (can) {
                BiometricManager.BIOMETRIC_SUCCESS -> "available"
                BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "notEnrolled"
                else -> "unavailable"
            })
            "authenticate" -> {
                if (can != BiometricManager.BIOMETRIC_SUCCESS) {
                    result.success(false); return
                }
                val reason = call.argument<String>("reason")
                    ?.take(120)?.ifEmpty { null } ?: "Unlock Adda"
                val prompt = BiometricPrompt.Builder(activity)
                    .setTitle(reason)
                    .setNegativeButton("Cancel", activity.mainExecutor) { _, _ ->
                        result.success(false)
                    }
                    .build()
                prompt.authenticate(
                    CancellationSignal(), activity.mainExecutor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(
                            r: BiometricPrompt.AuthenticationResult) {
                            result.success(true)
                        }
                        override fun onAuthenticationError(
                            code: Int, message: CharSequence) {
                            result.success(false)
                        }
                        // onAuthenticationFailed: prompt stays up;
                        // a single bad read is not a final answer.
                    })
            }
            else -> result.notImplemented()
        }
    }

    // P20 voice notes: MediaRecorder to app-private cache only.
    // Runtime RECORD_AUDIO consent is Dart/UI driven; native
    // re-checks permission and fails closed. Bytes never leave
    // device here (no upload/encryption claim).
    private var recorder: MediaRecorder? = null
    private var voiceFile: File? = null
    private var voiceStartMs: Long = 0

    private fun voice(activity: Activity, call: MethodCall,
                      result: MethodChannel.Result) {
        when (call.method) {
            "start" -> {
                if (activity.checkSelfPermission(
                        android.Manifest.permission.RECORD_AUDIO) !=
                    PackageManager.PERMISSION_GRANTED) {
                    result.error("permission_denied", null, null); return
                }
                if (recorder != null) { result.success(false); return }
                try {
                    val maxMs = (call.argument<Int>("maxDurationMs") ?: 120000)
                        .coerceIn(1000, 120000)
                    val f = File(activity.cacheDir, "adda-voice-note.m4a")
                    val r = if (Build.VERSION.SDK_INT >= 31)
                        MediaRecorder(activity) else @Suppress("DEPRECATION") MediaRecorder()
                    r.setAudioSource(MediaRecorder.AudioSource.MIC)
                    r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                    r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                    r.setAudioEncodingBitRate(64000)
                    r.setAudioSamplingRate(44100)
                    r.setMaxDuration(maxMs)
                    r.setOutputFile(f.absolutePath)
                    r.prepare(); r.start()
                    recorder = r; voiceFile = f
                    voiceStartMs = System.currentTimeMillis()
                    result.success(true)
                } catch (e: Exception) {
                    recorder = null
                    result.error("unavailable", null, null)
                }
            }
            "stop" -> {
                val r = recorder
                if (r == null) { result.success(0); return }
                var ms = (System.currentTimeMillis() - voiceStartMs).toInt()
                try { r.stop() } catch (e: Exception) { ms = 0 }
                try { r.release() } catch (e: Exception) {}
                recorder = null
                result.success(ms.coerceIn(0, 120000))
            }
            "discard" -> {
                try { recorder?.stop() } catch (e: Exception) {}
                try { recorder?.release() } catch (e: Exception) {}
                recorder = null
                voiceFile?.delete(); voiceFile = null
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    // ---- P21 picker: system document picker + camera intent ----
    // No broad storage/camera permission: ACTION_OPEN_DOCUMENT
    // grants per-file access; capture writes via MediaStore.
    // Picked bytes are copied to app-private cache under the
    // Dart manifest caps and hashed; nothing is uploaded.
    private var pendingPick: MethodChannel.Result? = null
    private var pendingKind: String = "file"
    private var captureUri: Uri? = null
    private val pickCaps = mapOf(
        "photo" to 25L * 1024 * 1024, "video" to 200L * 1024 * 1024,
        "file" to 100L * 1024 * 1024, "voice" to 25L * 1024 * 1024)
    private val pickMimes = mapOf(
        "photo" to arrayOf("image/jpeg", "image/png", "image/webp"),
        "video" to arrayOf("video/mp4", "video/webm"),
        "file" to arrayOf("application/pdf", "text/plain", "application/zip"),
        "voice" to arrayOf("audio/ogg", "audio/mp4", "audio/mpeg"))

    private fun picker(activity: Activity, call: MethodCall,
                       result: MethodChannel.Result) {
        if (pendingPick != null) {
            result.error("busy", null, null); return
        }
        when (call.method) {
            "pick" -> {
                val kind = call.argument<String>("kind") ?: ""
                val mimes = pickMimes[kind]
                if (mimes == null) {
                    result.error("invalid_kind", null, null); return
                }
                pendingPick = result; pendingKind = kind
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, mimes)
                }
                try {
                    activity.startActivityForResult(intent, 7201)
                } catch (e: Exception) {
                    pendingPick = null
                    result.error("unavailable", null, null)
                }
            }
            "capturePhoto" -> {
                pendingPick = result; pendingKind = "photo"
                try {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME,
                            "adda-" + System.currentTimeMillis() + ".jpg")
                        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                    }
                    captureUri = activity.contentResolver.insert(
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    val uri = captureUri
                    if (uri == null) throw IllegalStateException("no uri")
                    val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                        .putExtra(MediaStore.EXTRA_OUTPUT, uri)
                        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                    activity.startActivityForResult(intent, 7202)
                } catch (e: Exception) {
                    pendingPick = null; captureUri = null
                    result.error("unavailable", null, null)
                }
            }
            else -> result.notImplemented()
        }
    }

    fun onActivityResult(activity: Activity, requestCode: Int,
                         resultCode: Int, data: Intent?): Boolean {
        if (requestCode != 7201 && requestCode != 7202) return false
        val result = pendingPick ?: return true
        pendingPick = null
        val uri = if (requestCode == 7202) captureUri else data?.data
        captureUri = null
        if (resultCode != Activity.RESULT_OK || uri == null) {
            if (requestCode == 7202 && uri != null) {
                try { activity.contentResolver.delete(uri, null, null) }
                catch (e: Exception) {}
            }
            result.success(null) // cancelled: Dart PickCancelled
            return true
        }
        Thread {
            try {
                val picked = copyPicked(activity, uri, pendingKind)
                activity.runOnUiThread { result.success(picked) }
            } catch (e: PickError) {
                activity.runOnUiThread { result.error(e.code, null, null) }
            } catch (e: Exception) {
                activity.runOnUiThread {
                    result.error("pick_failed", null, null)
                }
            }
        }.start()
        return true
    }

    private class PickError(val code: String) : Exception(code)

    private fun copyPicked(activity: Activity, uri: Uri,
                           kind: String): Map<String, Any?> {
        val resolver = activity.contentResolver
        val mime = resolver.getType(uri) ?: throw PickError("unsupported_type")
        if (pickMimes[kind]?.contains(mime) != true) {
            throw PickError("unsupported_type")
        }
        var name = "attachment"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME),
            null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getString(0)?.let { name = it }
            }
        }
        name = name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(120)
            .ifEmpty { "attachment" }
        val dir = File(activity.cacheDir, "adda-picks").apply { mkdirs() }
        val out = File(dir, System.currentTimeMillis().toString() + "-" + name)
        val cap = pickCaps[kind] ?: throw PickError("invalid_kind")
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        var total = 0L
        val input = resolver.openInputStream(uri)
            ?: throw PickError("pick_failed")
        input.use { ins ->
            out.outputStream().use { os ->
                val buf = ByteArray(65536)
                while (true) {
                    val n = ins.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > cap) {
                        out.delete(); throw PickError("too_large")
                    }
                    digest.update(buf, 0, n); os.write(buf, 0, n)
                }
            }
        }
        if (total <= 0L) { out.delete(); throw PickError("empty_file") }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return mapOf(
            "localRef" to out.name,
            "manifest" to mapOf(
                "kind" to kind, "name" to name, "mime" to mime,
                "size" to total.toInt(), "width" to null,
                "height" to null, "durationMs" to null,
                "checksum" to hex,
                "encryption" to "syntheticUnencrypted"))
    }

    // ---- P21 temp files: app-private cache only ----
    private fun tempDir(activity: Activity): File =
        File(activity.cacheDir, "adda-temp").apply { mkdirs() }

    private fun safeName(raw: String?): String? {
        if (raw.isNullOrEmpty() || raw.length > 128) return null
        if (!raw.matches(Regex("^[A-Za-z0-9._-]+$")) ||
            raw.contains("..")) return null
        return raw
    }

    private fun tempFiles(activity: Activity, call: MethodCall,
                          result: MethodChannel.Result) {
        try {
            when (call.method) {
                "create" -> {
                    val client = safeName(call.argument<String>("clientId"))
                    val name = safeName(call.argument<String>("name"))
                    if (client == null || name == null) {
                        result.error("invalid_name", null, null); return
                    }
                    val f = File(tempDir(activity), client + "-" + name)
                    if (!f.exists()) f.createNewFile()
                    result.success(f.name)
                }
                "delete" -> {
                    val ref = safeName(call.argument<String>("ref"))
                    if (ref != null) File(tempDir(activity), ref).delete()
                    result.success(null)
                }
                "deleteAll" -> {
                    tempDir(activity).listFiles()?.forEach { it.delete() }
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        } catch (e: Exception) {
            result.error("temp_files_error", null, null)
        }
    }

    // ---- P22 notifications: permission + content-free channels ----
    private fun notifState(activity: Activity): String {
        if (Build.VERSION.SDK_INT < 33) return "granted"
        val granted = activity.checkSelfPermission(
            android.Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) return "granted"
        return if (requestedBefore.contains("notifications") &&
            !activity.shouldShowRequestPermissionRationale(
                android.Manifest.permission.POST_NOTIFICATIONS)) {
            "permanentlyDenied"
        } else "denied"
    }

    private fun ensureChannels(activity: Activity) {
        if (Build.VERSION.SDK_INT < 26) return
        val manager = activity.getSystemService(NotificationManager::class.java)
            ?: return
        // Content-free by design: channel names carry no
        // sender/message text; previews stay opt-in in Dart.
        listOf(
            Triple("adda_messages", "Messages",
                NotificationManager.IMPORTANCE_DEFAULT),
            Triple("adda_calls", "Calls",
                NotificationManager.IMPORTANCE_HIGH),
            Triple("adda_reminders", "Reminders",
                NotificationManager.IMPORTANCE_DEFAULT),
        ).forEach { (id, label, importance) ->
            manager.createNotificationChannel(
                NotificationChannel(id, label, importance).apply {
                    setShowBadge(true)
                    lockscreenVisibility =
                        android.app.Notification.VISIBILITY_PRIVATE
                })
        }
    }

    private fun notifications(activity: Activity, call: MethodCall,
                              result: MethodChannel.Result) {
        when (call.method) {
            "permissionStatus" -> result.success(notifState(activity))
            "requestPermission" -> {
                ensureChannels(activity)
                if (Build.VERSION.SDK_INT < 33 ||
                    notifState(activity) == "granted") {
                    result.success(notifState(activity)); return
                }
                requestedBefore.add("notifications")
                pendingPermissions[7103] = result to
                    android.Manifest.permission.POST_NOTIFICATIONS
                activity.requestPermissions(
                    arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
                    7103)
            }
            "ensureChannels" -> {
                ensureChannels(activity); result.success(null)
            }
            "openSettings" -> {
                try {
                    activity.startActivity(Intent(
                        Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE,
                            activity.packageName))
                } catch (e: Exception) {}
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    // ---- runtime permissions (camera/mic/notifications) ----
    private val requestedBefore = mutableSetOf<String>()
    private val pendingPermissions =
        mutableMapOf<Int, Pair<MethodChannel.Result, String>>()

    private fun permissionState(activity: Activity, perm: String): String {
        if (activity.checkSelfPermission(perm) ==
            PackageManager.PERMISSION_GRANTED) return "granted"
        return if (requestedBefore.contains(perm) &&
            !activity.shouldShowRequestPermissionRationale(perm)) {
            "permanentlyDenied"
        } else "denied"
    }

    private fun permission(activity: Activity, perm: String, code: Int,
                           call: MethodCall,
                           result: MethodChannel.Result) {
        when (call.method) {
            "state" -> result.success(permissionState(activity, perm))
            "request" -> {
                if (permissionState(activity, perm) == "granted") {
                    result.success("granted"); return
                }
                requestedBefore.add(perm)
                pendingPermissions[code] = result to perm
                activity.requestPermissions(arrayOf(perm), code)
            }
            else -> result.notImplemented()
        }
    }

    fun onRequestPermissionsResult(activity: Activity, requestCode: Int,
                                   permissions: Array<out String>,
                                   grantResults: IntArray): Boolean {
        val pending = pendingPermissions.remove(requestCode) ?: return false
        val state = if (grantResults.isNotEmpty() &&
            grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            "granted"
        } else {
            permissionState(activity, pending.second)
        }
        pending.first.success(state)
        return true
    }

    // ---- P24 audio focus / PiP / call audio routing ----
    private var focusRequest: AudioFocusRequest? = null

    private fun audioFocus(activity: Activity, call: MethodCall,
                           result: MethodChannel.Result) {
        val manager = activity.getSystemService(Context.AUDIO_SERVICE)
            as? AudioManager
        if (manager == null) {
            result.success(false); return
        }
        when (call.method) {
            "request" -> {
                val granted = if (Build.VERSION.SDK_INT >= 26) {
                    val req = AudioFocusRequest.Builder(
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                        .build()
                    focusRequest = req
                    manager.requestAudioFocus(req) ==
                        AudioManager.AUDIOFOCUS_REQUEST_GRANTED
                } else {
                    @Suppress("DEPRECATION")
                    manager.requestAudioFocus(null,
                        AudioManager.STREAM_VOICE_CALL,
                        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) ==
                        AudioManager.AUDIOFOCUS_REQUEST_GRANTED
                }
                result.success(granted)
            }
            "abandon" -> {
                if (Build.VERSION.SDK_INT >= 26) {
                    focusRequest?.let { manager.abandonAudioFocusRequest(it) }
                    focusRequest = null
                } else {
                    @Suppress("DEPRECATION")
                    manager.abandonAudioFocus(null)
                }
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    private fun pip(activity: Activity, call: MethodCall,
                    result: MethodChannel.Result) {
        if (call.method != "enter") { result.notImplemented(); return }
        if (Build.VERSION.SDK_INT < 26) { result.success(false); return }
        try {
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(9, 16)).build()
            result.success(activity.enterPictureInPictureMode(params))
        } catch (e: Exception) {
            result.success(false)
        }
    }

    private fun callAudio(activity: Activity, call: MethodCall,
                          result: MethodChannel.Result) {
        val manager = activity.getSystemService(Context.AUDIO_SERVICE)
            as? AudioManager
        if (manager == null) {
            result.error("unavailable", null, null); return
        }
        try {
            when (call.method) {
                "setRoute" -> {
                    // Routing only; no media exists until the
                    // WebRTC gate opens (see production_p21).
                    manager.mode = AudioManager.MODE_IN_COMMUNICATION
                    when (call.argument<String>("route")) {
                        "speaker" -> {
                            manager.stopBluetoothSco()
                            @Suppress("DEPRECATION")
                            manager.isSpeakerphoneOn = true
                            result.success(true)
                        }
                        "earpiece" -> {
                            manager.stopBluetoothSco()
                            @Suppress("DEPRECATION")
                            manager.isSpeakerphoneOn = false
                            result.success(true)
                        }
                        "bluetooth" -> {
                            if (!manager.isBluetoothScoAvailableOffCall &&
                                !manager.isBluetoothScoOn) {
                                result.success(false)
                            } else {
                                @Suppress("DEPRECATION")
                                manager.isSpeakerphoneOn = false
                                manager.startBluetoothSco()
                                result.success(true)
                            }
                        }
                        else -> result.error("invalid_route", null, null)
                    }
                }
                "reset" -> {
                    manager.stopBluetoothSco()
                    @Suppress("DEPRECATION")
                    manager.isSpeakerphoneOn = false
                    manager.mode = AudioManager.MODE_NORMAL
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        } catch (e: Exception) {
            result.error("call_audio_error", null, null)
        }
    }
}
