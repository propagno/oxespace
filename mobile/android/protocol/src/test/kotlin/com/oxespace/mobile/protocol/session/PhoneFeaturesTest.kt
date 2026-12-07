package com.oxespace.mobile.protocol.session

import com.oxespace.mobile.protocol.REMOTE_CLIENT_FEATURES_FEATURE
import com.oxespace.mobile.protocol.RemoteAuthFrame
import com.oxespace.mobile.protocol.RemoteFrame
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.RemoteHelloFrame
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** Front D2: the phone lists its features in `auth` only to a desktop that reads them; an older desktop never sees the key. */
class PhoneFeaturesTest {
    private val challenge = "A".repeat(43)

    private fun session(features: Set<String>) = SessionProtocol(
        deviceId = "dev-1",
        fingerprint = "c".repeat(64),
        sign = { ByteArray(8) },
        tokens = TokenHolder(),
        now = { 1_000L },
        newId = { "id-1" },
        clientFeatures = features,
    )

    private fun auth(features: Set<String>, desktop: List<String>?): RemoteAuthFrame {
        val session = session(features)
        session.onOpen()
        return session.onFrame(RemoteHelloFrame(versions = listOf(1L), challenge = challenge, features = desktop)).single() as RemoteAuthFrame
    }

    private fun wireKeys(frame: RemoteAuthFrame) = RemoteFrames.json.encodeToJsonElement(RemoteFrame.serializer(), frame).jsonObject.keys

    @Test
    fun sendsKnownFeaturesSortedToADesktopThatReadsThem() {
        val frame = auth(setOf("channels.read", "auth.pop.v1", "made.up"), listOf("terminal.resize", REMOTE_CLIENT_FEATURES_FEATURE))
        assertEquals(listOf("auth.pop.v1", "channels.read"), frame.features)
    }

    @Test
    fun anOlderDesktopNeverSeesTheKey() {
        val frame = auth(setOf("auth.pop.v1"), listOf("terminal.snapshotOnly", "pane.conversation", "terminal.resize"))
        assertNull(frame.features)
        assertFalse("features" in wireKeys(frame))
        assertNull(auth(setOf("auth.pop.v1"), null).features)
    }

    @Test
    fun anOldPhoneWithNothingToSayLeavesTheKeyOut() {
        val frame = auth(emptySet(), listOf(REMOTE_CLIENT_FEATURES_FEATURE))
        assertNull(frame.features)
        assertFalse("features" in wireKeys(frame))
    }
}
