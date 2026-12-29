package dev.orbit.friends.orbit

// Native Android channels for Adda (priority 1-2).
// Injected into the generated android/ shell by tool/prepare.sh;
// android/ itself is not committed. Fail-closed throughout:
// errors carry bounded codes only, never secret material, and
// there is no plaintext fallback anywhere below.
import android.app.Activity
import android.content.Intent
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
}
