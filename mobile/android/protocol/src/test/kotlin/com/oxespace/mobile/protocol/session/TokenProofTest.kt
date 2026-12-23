package com.oxespace.mobile.protocol.session

import com.oxespace.mobile.protocol.REMOTE_CLIENT_FEATURES_FEATURE
import com.oxespace.mobile.protocol.RemoteAuthFrame
import com.oxespace.mobile.protocol.RemoteHelloFrame
import com.oxespace.mobile.protocol.pairing.popSigningInput
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Front D3: a stored token goes with a proof of the device key, bound to this connection's challenge, when both sides list auth.pop.v1. */
class TokenProofTest {
    private val fp = "c".repeat(64)
    private val challenge = "B".repeat(43)
    private val keyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

    private fun tokenAuth(phone: Set<String>, desktop: List<String>): RemoteAuthFrame {
        val tokens = TokenHolder().apply { token = AccessToken("tok-1", 10_000_000L, 900_000L) }
        val session = SessionProtocol(
            deviceId = "dev-1",
            fingerprint = fp,
            sign = { data -> Signature.getInstance("SHA256withECDSA").run { initSign(keyPair.private); update(data); sign() } },
            tokens = tokens,
            now = { 1_000L },
            newId = { "id-1" },
            clientFeatures = phone,
        )
        session.onOpen()
        return session.onFrame(RemoteHelloFrame(versions = listOf(1L), challenge = challenge, features = desktop)).single() as RemoteAuthFrame
    }

    @Test
    fun signsTheTokenForThisConnection() {
        val frame = tokenAuth(setOf("auth.pop.v1"), listOf(REMOTE_CLIENT_FEATURES_FEATURE, "auth.pop.v1"))
        assertEquals("tok-1", frame.accessToken)
        assertEquals(listOf("auth.pop.v1"), frame.features)
        val verified = Signature.getInstance("SHA256withECDSA").run {
            initVerify(keyPair.public)
            update(popSigningInput(fp, "dev-1", challenge, "tok-1").toByteArray(Charsets.UTF_8))
            verify(Base64.getUrlDecoder().decode(frame.proof))
        }
        assertTrue(verified)
    }

    @Test
    fun noProofForADesktopThatDoesNotAsk() {
        assertNull(tokenAuth(setOf("auth.pop.v1"), listOf("terminal.resize")).proof)
        assertNull(tokenAuth(emptySet(), listOf(REMOTE_CLIENT_FEATURES_FEATURE, "auth.pop.v1")).proof)
    }

    @Test
    fun theSigningTextMatchesTheDesktop() {
        assertEquals("oxespace-pop:1:ab:dev:nonce:tok", popSigningInput("ab", "dev", "nonce", "tok"))
    }
}
