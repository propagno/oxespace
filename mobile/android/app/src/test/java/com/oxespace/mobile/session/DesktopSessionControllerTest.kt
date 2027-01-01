package com.oxespace.mobile.session

import com.oxespace.mobile.pairing.DeviceKeys
import com.oxespace.mobile.pairing.PairedDesktop
import com.oxespace.mobile.pairing.PairedDesktopStore
import com.oxespace.mobile.protocol.session.Backoff
import com.oxespace.mobile.protocol.session.DesktopTarget
import com.oxespace.mobile.protocol.session.SessionEnd
import com.oxespace.mobile.protocol.session.SessionLink
import com.oxespace.mobile.protocol.session.SessionState
import com.oxespace.mobile.protocol.session.TokenHolder
import kotlin.random.Random
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DesktopSessionControllerTest {
    private val paired = PairedDesktop("dev-1", "192.168.0.12", 7443, "d".repeat(64), "Studio", "alias-1")

    private val ready = DesktopStatus.Connected(paired, "Studio")

    @Test
    fun retriesKeepTheDestinationOnlyAfterSignIn() {
        assertEquals(paired, ready.liveDestination(false))
        for (retry in listOf(
            DesktopStatus.Connecting(paired),
            DesktopStatus.Reconnecting(paired),
            DesktopStatus.Unreachable(paired, 3000),
            DesktopStatus.OffNetwork(paired),
        )) {
            assertNull(retry.liveDestination(false))
            assertEquals(paired, retry.liveDestination(true))
        }
        assertNull(DesktopStatus.Unpaired(revoked = true).liveDestination(true))
        assertNull(DesktopStatus.NotAccepted(paired).liveDestination(true))
        assertNull(DesktopStatus.Incompatible(paired).liveDestination(true))
        assertTrue(DesktopStatus.OffNetwork(paired).showConnectionWarning(false))
    }

    @Test
    fun aStoppedOrRejectedSessionCannotRestoreThePreviousDestination() = runTest {
        val continuity = SessionContinuity(backgroundScope)
        val next = DesktopStatus.Connecting(paired)
        for (end in listOf(DesktopStatus.Incompatible(paired), DesktopStatus.NotAccepted(paired), DesktopStatus.Unpaired())) {
            continuity.record(ready)
            assertEquals(paired, next.liveDestination(continuity.previouslyConnected))
            continuity.record(end)
            continuity.record(next)
            assertNull(next.liveDestination(continuity.previouslyConnected))
        }
        continuity.record(ready)
        continuity.stop()
        assertNull(next.liveDestination(continuity.previouslyConnected))
    }

    @Test
    fun aQuickRecoveryCancelsThePendingWarning() = runTest {
        val continuity = SessionContinuity(backgroundScope)
        continuity.record(ready)
        val retry = DesktopStatus.Connecting(paired)
        continuity.record(retry)
        advanceTimeBy(900)
        assertFalse(retry.showConnectionWarning(continuity.showRetryNotice.value))
        continuity.record(ready)
        advanceTimeBy(2000)
        assertFalse(continuity.showRetryNotice.value)
    }

    @Test
    fun aRetryLoopCannotKeepDelayingTheWarningOrResurrectItAfterRevocation() = runTest {
        val continuity = SessionContinuity(backgroundScope)
        continuity.record(ready)
        continuity.record(DesktopStatus.Unreachable(paired, 1000))
        advanceTimeBy(1000)
        val retry = DesktopStatus.Connecting(paired)
        continuity.record(retry)
        advanceTimeBy(200)
        runCurrent()
        assertTrue(retry.showConnectionWarning(continuity.showRetryNotice.value))
        continuity.record(ready)
        continuity.record(retry)
        continuity.record(DesktopStatus.Unpaired(revoked = true))
        advanceTimeBy(2000)
        assertFalse(continuity.showRetryNotice.value)
        assertFalse(continuity.previouslyConnected)
    }

    @Test
    fun disconnectAndRevocationTakeEffectBeforeTheRetryBanner() = runTest {
        val h = harness()
        val continuity = h.controller.continuity
        h.controller.start()
        h.link.state.value = SessionState.Ready("Studio")
        advanceTimeBy(11_000)
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        val retry = h.controller.status.value
        assertTrue(retry is DesktopStatus.Reconnecting)
        assertEquals(paired, retry.liveDestination(continuity.previouslyConnected))
        assertFalse(continuity.showRetryNotice.value)
        advanceTimeBy(1_201)
        assertTrue(continuity.showRetryNotice.value)
        h.link.state.value = SessionState.Ended(SessionEnd.REVOKED)
        assertTrue(h.controller.status.value is DesktopStatus.Unpaired)
        assertFalse(continuity.previouslyConnected)
        assertFalse(continuity.showRetryNotice.value)
    }

    private class FakeLink(val target: DesktopTarget) : SessionLink {
        override val state = MutableStateFlow<SessionState>(SessionState.Opening)
        override var connectedHost: String? = null
        var connected = 0
        var closed = 0
        override fun connect() { connected++ }
        override fun close() { closed++ }
    }

    private class FakeKeys : DeviceKeys {
        var deleted = false
        override fun publicKeySpki() = ByteArray(91)
        override fun sign(data: ByteArray) = ByteArray(72)
        override fun delete() { deleted = true }
    }

    private class FakeStore(var desktop: PairedDesktop?) : PairedDesktopStore {
        override fun load() = desktop
        override fun save(desktop: PairedDesktop) { this.desktop = desktop }
        override fun clear() { desktop = null }
    }

    /** Waits the whole step every time, so the test knows each wait: 1 s, 2 s, 4 s… */
    private val longestWait = object : Random() {
        override fun nextBits(bitCount: Int) = 0
        override fun nextLong(until: Long) = until - 1
    }

    private class Harness(scope: TestScope, desktop: PairedDesktop?, random: Random) {
        val store = FakeStore(desktop)
        val keys = FakeKeys()
        val links = mutableListOf<FakeLink>()
        val lan = MutableStateFlow(true)
        var forgotten = 0
        var preferVpn = false
        val controller = DesktopSessionController(
            scope = scope.backgroundScope.let { TestScope(UnconfinedTestDispatcher(scope.testScheduler)) },
            store = store,
            keysFor = { keys },
            linkFor = { target, _, _: TokenHolder -> FakeLink(target).also { links += it } },
            onLan = lan,
            preferVpn = { preferVpn },
            backoff = Backoff(baseMs = 1_000, maxMs = 8_000, random = random),
            now = { scope.testScheduler.currentTime },
            onForget = { forgotten++ },
        )
        val link get() = links.last()
    }

    private fun TestScope.harness(desktop: PairedDesktop? = paired) = Harness(this, desktop, longestWait)

    @Test
    fun connectsToThePairedDesktopAndRemembersWhereItAnswered() = runTest {
        val h = harness(paired.copy(manualHost = "10.0.0.7"))
        h.controller.start()
        assertEquals(listOf("192.168.0.12", "10.0.0.7"), h.link.target.hosts)
        assertEquals(DesktopStatus.Connecting(h.store.desktop!!), h.controller.status.value)
        h.link.connectedHost = "10.0.0.7"
        h.link.state.value = SessionState.Ready("Studio")
        assertTrue(h.controller.status.value is DesktopStatus.Connected)
        assertEquals("10.0.0.7", h.store.desktop!!.host)
        h.controller.start()
        assertEquals("a second start doesn't open another session", 1, h.links.size)
    }

    @Test
    fun movingBetweenVpnAndWifiKeepsBothAddressesAndTheSamePairing() = runTest {
        val vpn = "100.74.1.2"
        val h = harness(paired.copy(manualHost = vpn))
        h.preferVpn = true
        h.controller.start()
        assertEquals(listOf(vpn, paired.host), h.link.target.hosts)
        h.link.connectedHost = vpn
        h.link.state.value = SessionState.Ready("Studio")
        assertEquals(paired.copy(host = vpn, manualHost = paired.host), h.store.desktop)
        assertEquals(vpn, (h.controller.status.value as DesktopStatus.Connected).desktop.host)
        h.lan.value = false
        h.preferVpn = false
        h.lan.value = true
        assertEquals(listOf(paired.host, vpn), h.link.target.hosts)
        h.link.connectedHost = paired.host
        h.link.state.value = SessionState.Ready("Studio")
        assertEquals(paired.copy(manualHost = vpn), h.store.desktop)
        assertTrue(h.controller.setManualHost("192.168.0.42"))
        assertEquals(listOf("192.168.0.42", vpn), h.link.target.hosts)
    }

    @Test
    fun aDroppedLiveSessionReconnectsAtOnce() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ready(null)
        advanceTimeBy(10_000)
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertEquals(DesktopStatus.Reconnecting(paired), h.controller.status.value)
        assertEquals(2, h.links.size)
        assertEquals(1, h.link.connected)
    }

    @Test
    fun aDesktopThatAcceptsAndDropsAtOnceIsRetriedWithGrowingWaits() = runTest {
        val h = harness()
        h.controller.start()
        val waits = mutableListOf<Long>()
        repeat(3) {
            h.link.state.value = SessionState.Ready(null)
            h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
            val status = h.controller.status.value as DesktopStatus.Unreachable
            waits += status.retryInMs
            advanceTimeBy(status.retryInMs + 1)
        }
        // Never a reconnect loop: each quick drop waits longer than the one before.
        assertEquals(listOf(1_000L, 2_000L, 4_000L), waits)
    }

    @Test
    fun anUnansweringDesktopIsRetriedWithGrowingWaits() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertEquals(DesktopStatus.Unreachable(paired, 1_000), h.controller.status.value)
        advanceTimeBy(999); runCurrent()
        assertEquals(1, h.links.size)
        advanceTimeBy(1); runCurrent()
        assertEquals(2, h.links.size)
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertEquals(DesktopStatus.Unreachable(paired, 2_000), h.controller.status.value)
        advanceTimeBy(2_000); runCurrent()
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertEquals(DesktopStatus.Unreachable(paired, 4_000), h.controller.status.value)
        // Once it answers and stays up, the next drop starts over.
        advanceTimeBy(4_000); runCurrent()
        h.link.state.value = SessionState.Ready(null)
        advanceTimeBy(10_000)
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertEquals(DesktopStatus.Unreachable(paired, 1_000), h.controller.status.value)
    }

    /**
     * P6 review: after a revoke, `running` is false, but the pairing and key are already gone. Coming back to the
     * foreground opens nothing and keeps "removed this phone" on screen; it never signs in again as a revoked phone.
     * The same holds for "Other version" and "Not accepted": they're running with no retry pending, so resume() leaves
     * them alone.
     */
    @Test
    fun comingBackAfterARevokeOpensNothing() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ended(SessionEnd.REVOKED)
        val removed = h.controller.status.value
        h.controller.resume()
        h.controller.resume()
        advanceTimeBy(120_000); runCurrent()
        assertEquals(1, h.links.size)
        assertEquals(removed, h.controller.status.value)

        val other = harness()
        other.controller.start()
        other.link.state.value = SessionState.Ended(SessionEnd.UNSUPPORTED_VERSION)
        other.controller.resume()
        assertEquals("an incompatible desktop isn't redialled by a foreground", 1, other.links.size)
    }

    /** P6: back in the foreground, a retry waiting out its backoff goes now; a live session is left alone. */
    @Test
    fun comingBackToTheForegroundSkipsAPendingWait() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertTrue(h.controller.status.value is DesktopStatus.Unreachable)
        h.controller.resume()
        assertEquals(2, h.links.size)
        assertEquals(DesktopStatus.Connecting(paired), h.controller.status.value)
        advanceTimeBy(60_000); runCurrent()
        assertEquals("the skipped wait doesn't connect again", 2, h.links.size)

        h.link.state.value = SessionState.Ready(null)
        h.controller.resume()
        assertEquals("a live session is left alone", 2, h.links.size)
    }

    @Test
    fun tryingNowSkipsTheWait() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        h.controller.retry()
        assertEquals(2, h.links.size)
        advanceTimeBy(5_000); runCurrent()
        assertEquals("the cancelled wait doesn't connect again", 2, h.links.size)
    }

    @Test
    fun pausesOffTheLocalNetworkAndReconnectsWhenItComesBack() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ready(null)
        h.lan.value = false
        assertEquals(DesktopStatus.OffNetwork(paired), h.controller.status.value)
        assertEquals(1, h.link.closed)
        advanceTimeBy(60_000); runCurrent()
        assertEquals("no attempts on mobile data", 1, h.links.size)
        h.lan.value = true
        assertEquals(2, h.links.size)
        assertEquals(DesktopStatus.Connecting(paired), h.controller.status.value)
    }

    @Test
    fun aLapsedPairingIsForgottenLikeARevokedOneAndSaysSo() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ended(SessionEnd.PAIRING_LAPSED)
        assertEquals(DesktopStatus.Unpaired(revokedFrom = "Studio", revoked = true, lapsed = true), h.controller.status.value)
        assertTrue(h.keys.deleted)
        assertNull(h.store.desktop)
    }

    @Test
    fun forgetsEverythingWhenTheDesktopRevokesThePhoneAndNeverRetries() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ready(null)
        h.link.state.value = SessionState.Ended(SessionEnd.REVOKED)
        assertEquals(DesktopStatus.Unpaired(revokedFrom = "Studio", revoked = true), h.controller.status.value)
        assertTrue(h.keys.deleted)
        assertNull(h.store.desktop)
        // Front D4: the offline copies of its conversations go with it.
        assertEquals(1, h.forgotten)
        advanceTimeBy(120_000); runCurrent()
        h.lan.value = false
        h.lan.value = true
        assertEquals(1, h.links.size)
    }

    @Test
    fun aDesktopThatCannotBeTalkedToIsNotRetried() = runTest {
        for ((end, status) in listOf(
            SessionEnd.UNSUPPORTED_VERSION to DesktopStatus.Incompatible(paired),
            SessionEnd.PROTOCOL to DesktopStatus.Incompatible(paired),
            SessionEnd.UNAUTHENTICATED to DesktopStatus.NotAccepted(paired),
        )) {
            val h = harness()
            h.controller.start()
            h.link.state.value = SessionState.Ended(end)
            assertEquals(end.toString(), status, h.controller.status.value)
            advanceTimeBy(120_000); runCurrent()
            assertEquals(end.toString(), 1, h.links.size)
            assertFalse(h.keys.deleted)
            h.controller.retry()
            assertEquals("the person can still try", 2, h.links.size)
            h.controller.stop()
        }
    }

    @Test
    fun acceptsOnlyALanAddressTypedByThePerson() = runTest {
        val h = harness()
        h.controller.start()
        for (bad in listOf("8.8.8.8", "studio.local", "", "192.168.0.300")) assertFalse(bad, h.controller.setManualHost(bad))
        assertTrue(h.controller.setManualHost(" 192.168.1.50 "))
        assertEquals("192.168.1.50", h.store.desktop!!.manualHost)
        assertEquals(listOf("192.168.0.12", "192.168.1.50"), h.link.target.hosts)
        assertEquals(1, h.links.first().closed)
    }

    /**
     * 1.4.1 on a real phone (S23 Ultra, Android 16). The app opened unpaired and its welcome screen started the
     * controller. The person paired, and start() came again and returned at once because it was already running. The
     * phone stayed on the welcome screen and never opened a session; the desktop showed it paired and never seen.
     * The G5 emulator pass missed it: there the pairing link arrived at launch, and the session started again on a
     * network change before anything was checked.
     */
    @Test
    fun aPairingDuringThisRunConnectsOnTheNextStart() = runTest {
        val h = harness(desktop = null)
        h.controller.start()
        assertEquals(DesktopStatus.Unpaired(), h.controller.status.value)
        assertTrue(h.links.isEmpty())

        h.store.desktop = paired // what PairingFlow saves once the desktop accepts
        h.controller.start()
        assertEquals(DesktopStatus.Connecting(paired), h.controller.status.value)
        assertEquals(1, h.links.size)
        assertEquals(1, h.link.connected)

        h.link.state.value = SessionState.Ready("Studio")
        assertTrue(h.controller.status.value is DesktopStatus.Connected)
        h.controller.start()
        assertEquals("a start while connected opens nothing more", 1, h.links.size)
    }

    @Test
    fun aStartDuringARetryWaitDoesNotSkipTheWait() = runTest {
        val h = harness()
        h.controller.start()
        h.link.state.value = SessionState.Ended(SessionEnd.CLOSED)
        assertTrue(h.controller.status.value is DesktopStatus.Unreachable)
        // The app coming back to the foreground calls start(); the backoff stays the backoff (Try now is retry()).
        h.controller.start()
        assertEquals(1, h.links.size)
    }

    /**
     * The TECH LEAD's hypothesis (b) for the 1.4.2 "removed this phone" report: does a session after a re-pair still
     * sign in with the old identity? It doesn't. connect() reads the store each time, and REVOKED clears the record,
     * the key and the controller's running state.
     */
    @Test
    fun afterARevokedPairingANewPairingSignsInWithTheNewIdentity() = runTest {
        val h = harness()
        h.controller.start()
        assertEquals("dev-1", h.link.target.deviceId)
        h.link.state.value = SessionState.Ended(SessionEnd.REVOKED)
        assertEquals(DesktopStatus.Unpaired(revokedFrom = "Studio", revoked = true), h.controller.status.value)
        assertNull(h.store.desktop)
        assertTrue(h.keys.deleted)

        val fresh = paired.copy(deviceId = "dev-2", keyAlias = "alias-2")
        h.store.desktop = fresh // the new pairing, saved by PairingFlow
        h.controller.start()
        assertEquals(2, h.links.size)
        assertEquals("dev-2", h.link.target.deviceId)
        assertEquals(DesktopStatus.Connecting(fresh), h.controller.status.value)
    }

    @Test
    fun unpairingDeletesTheKeyAndThePairing() = runTest {
        val h = harness()
        h.controller.start()
        h.controller.unpair()
        assertTrue(h.keys.deleted)
        assertNull(h.store.desktop)
        assertEquals(1, h.forgotten)
        assertEquals(DesktopStatus.Unpaired(), h.controller.status.value)
        assertEquals(1, h.link.closed)
    }
}
