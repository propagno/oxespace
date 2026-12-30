package com.oxespace.mobile.session

import android.os.SystemClock
import com.oxespace.mobile.pairing.DeviceKeys
import com.oxespace.mobile.pairing.PairedDesktop
import com.oxespace.mobile.pairing.PairedDesktopStore
import com.oxespace.mobile.protocol.pairing.LanAddress
import com.oxespace.mobile.protocol.session.Backoff
import com.oxespace.mobile.protocol.session.DesktopTarget
import com.oxespace.mobile.protocol.session.SessionEnd
import com.oxespace.mobile.protocol.session.SessionLink
import com.oxespace.mobile.protocol.session.SessionState
import com.oxespace.mobile.protocol.session.TokenHolder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** What the home screen and the persistent notification say about the paired desktop. */
sealed interface DesktopStatus {
    /** Nothing paired. [revokedFrom] names the desktop that just removed this phone, to say so once. */
    data class Unpaired(val revokedFrom: String? = null, val revoked: Boolean = false, val lapsed: Boolean = false) : DesktopStatus
    data class Connecting(val desktop: PairedDesktop) : DesktopStatus
    /** [desktopOs] and [pairedAt] are what the desktop said at sign-in (OXE-179); null from an older desktop. */
    data class Connected(val desktop: PairedDesktop, val desktopName: String?, val desktopOs: String? = null, val pairedAt: Long? = null) : DesktopStatus
    /** A live session dropped (desktop asleep, Wi-Fi blip): trying again right away. */
    data class Reconnecting(val desktop: PairedDesktop) : DesktopStatus
    /** No answer: the desktop is off, or its gateway is. Trying again after [retryInMs]. */
    data class Unreachable(val desktop: PairedDesktop, val retryInMs: Long) : DesktopStatus
    /** The phone left the local network (mobile data, no Wi-Fi): the desktop can only be reached on the same LAN. */
    data class OffNetwork(val desktop: PairedDesktop) : DesktopStatus
    /** The desktop speaks another version or broke the protocol: update one side. Not retried by itself. */
    data class Incompatible(val desktop: PairedDesktop) : DesktopStatus
    /** The desktop no longer accepts this phone's key, without saying it was removed: pair again. Not retried. */
    data class NotAccepted(val desktop: PairedDesktop) : DesktopStatus
}

/**
 * Keeps the session with the paired desktop for as long as it runs (the foreground service holds it in the
 * background). A dropped session is retried at once, then with [backoff]; leaving the local network pauses it and
 * coming back retries at once. It remembers the address that answered, tries a typed one after it, and on `revoked`
 * deletes the device key and the pairing: a removed phone keeps nothing. The token lives in [tokens] only.
 */
class DesktopSessionController(
    private val scope: CoroutineScope,
    private val store: PairedDesktopStore,
    private val keysFor: (alias: String) -> DeviceKeys,
    private val linkFor: (target: DesktopTarget, keys: DeviceKeys, tokens: TokenHolder) -> SessionLink,
    /** True while the phone is on Wi-Fi or Ethernet, where the desktop can be. */
    private val onLan: StateFlow<Boolean> = MutableStateFlow(true),
    private val backoff: Backoff = Backoff(),
    /**
     * Milliseconds that keep counting in deep sleep (Doze): how long a session stayed up decides whether its drop is
     * retried at once, and the token's expiry is read on it. The JVM's monotonic nano clock stops while the phone sleeps.
     */
    private val now: () -> Long = { SystemClock.elapsedRealtime() },
    /** OXE-383: which manual addresses are allowed; private LAN by default, plus 100.64/10 when VPN opt-in is active. */
    private val hostAllowed: (String) -> Boolean = LanAddress::isPrivate,
    /** Front D4: the phone forgot the desktop (unpaired, revoked, lapsed): nothing of it may stay, the offline copies included. */
    private val onForget: () -> Unit = {},
    private val preferVpn: () -> Boolean = { false },
) {
    private val tokens = TokenHolder()
    private val mutableStatus = MutableStateFlow(initial())
    val status: StateFlow<DesktopStatus> = mutableStatus.asStateFlow()
    internal val continuity = SessionContinuity(scope)
    private var currentStatus: DesktopStatus
        get() = mutableStatus.value
        set(value) {
            continuity.record(value)
            mutableStatus.value = value
        }

    private var running = false
    private var link: SessionLink? = null
    private var watcher: Job? = null
    private var retryJob: Job? = null
    private var networkJob: Job? = null
    private var attempt = 0
    private var readySince: Long? = null

    private fun initial(): DesktopStatus = store.load()?.let { DesktopStatus.Connecting(it) } ?: DesktopStatus.Unpaired()

    /**
     * Keeps the paired desktop connected until [stop]. A second call while running connects if nothing is under way.
     * The app starts the controller unpaired on its welcome screen. After a pairing in the same run, start() is the
     * only nudge it gets. In 1.4.1 it returned at once, so a freshly paired phone stayed on the welcome screen and
     * never opened a session until the app was force-stopped.
     */
    fun start() {
        if (running) {
            if (link == null && retryJob == null) connect()
            return
        }
        running = true
        networkJob = scope.launch {
            onLan.collect { lan -> if (lan) onLanBack() else onLanLost() }
        }
    }

    /** Ends the session and every retry; the token stays in memory for the next start. */
    fun stop() {
        running = false
        continuity.stop()
        networkJob?.cancel()
        networkJob = null
        drop()
    }

    /**
     * The app came back to the foreground (P6): a retry waiting out its backoff, up to a minute, goes now. The
     * token is checked at once: a renewal that slept past the token's end (the phone dozed) signs in again now
     * instead of waiting for the desktop to refuse it. Otherwise a live or connecting session is left alone; one
     * that isn't running starts.
     */
    fun resume() {
        if (!running) return start()
        if (link != null && tokenRunningOut()) {
            attempt = 0
            drop()
            store.load()?.let { currentStatus = DesktopStatus.Reconnecting(it) }
            connect()
            return
        }
        if (link == null && retryJob != null) {
            attempt = 0
            connect()
        }
    }

    /** The person asked to try now: forget the wait and connect. */
    fun retry() {
        if (!running) return start()
        attempt = 0
        drop()
        connect()
    }

    /** An address the person typed; only a reachable LAN (or active VPN CGNAT when opted in) literal is kept. */
    fun setManualHost(host: String): Boolean {
        val address = host.trim()
        if (!hostAllowed(address)) return false
        val desktop = store.load() ?: return false
        // Editing the current path must not erase the saved path for the other network.
        val other = desktop.manualHost
        val replaceSamePath = other != null &&
            LanAddress.isCgnat(other) != LanAddress.isCgnat(desktop.host) &&
            LanAddress.isCgnat(address) == LanAddress.isCgnat(desktop.host)
        store.save(if (replaceSamePath) desktop.copy(host = address) else desktop.copy(manualHost = address))
        retry()
        return true
    }

    /** Forgets the desktop on this phone: its key and the pairing. The desktop lists the phone until removed there. */
    fun unpair() {
        val desktop = store.load()
        stop()
        tokens.token = null
        desktop?.let { keysFor(it.keyAlias).delete() }
        store.clear()
        onForget()
        currentStatus = DesktopStatus.Unpaired()
    }

    /** True when the session's token has run out, or is about to, on the clock that kept counting while asleep. */
    private fun tokenRunningOut(): Boolean {
        val token = tokens.token ?: return false
        return token.expiresAtMs - now() <= TOKEN_MARGIN_MS
    }

    private fun onLanBack() {
        if (link != null) return
        attempt = 0
        connect()
    }

    private fun onLanLost() {
        drop()
        store.load()?.let { currentStatus = DesktopStatus.OffNetwork(it) }
    }

    private fun drop() {
        retryJob?.cancel()
        retryJob = null
        watcher?.cancel()
        watcher = null
        link?.close()
        link = null
    }

    private fun connect() {
        retryJob?.cancel()
        retryJob = null
        if (!running || link != null) return
        val desktop = store.load() ?: run {
            if (currentStatus !is DesktopStatus.Unpaired) currentStatus = DesktopStatus.Unpaired()
            return
        }
        if (!onLan.value) {
            currentStatus = DesktopStatus.OffNetwork(desktop)
            return
        }
        val keys = keysFor(desktop.keyAlias)
        // Ordering is only a hint. RemoteConnection still checks every address at dial time.
        val vpnFirst = preferVpn()
        val hosts = listOfNotNull(desktop.host, desktop.manualHost).distinct()
            .sortedBy { LanAddress.isCgnat(it) != vpnFirst }
        val session = linkFor(DesktopTarget(desktop.deviceId, desktop.fingerprint, desktop.port, hosts), keys, tokens)
        link = session
        if (currentStatus !is DesktopStatus.Reconnecting) currentStatus = DesktopStatus.Connecting(desktop)
        watcher = scope.launch { session.state.collect { onState(desktop, keys, session, it) } }
        session.connect()
    }

    private fun onState(desktop: PairedDesktop, keys: DeviceKeys, session: SessionLink, state: SessionState) {
        if (session !== link) return
        when (state) {
            SessionState.Opening, SessionState.Authenticating -> Unit
            is SessionState.Ready -> {
                // The wait count resets only once the session proves stable (see the drop below), so a desktop that
                // accepts and drops at once can't make the phone reconnect in a tight loop.
                readySince = now()
                // Remember where it answered, so the next start goes there first.
                val host = session.connectedHost
                val active = if (host != null && host != desktop.host) {
                    // Keep the other path when switching between a local address and a VPN address.
                    val current = store.load() ?: desktop
                    val alternate = if (LanAddress.isCgnat(host) != LanAddress.isCgnat(current.host)) {
                        current.host
                    } else current.manualHost
                    current.copy(host = host, manualHost = alternate).also(store::save)
                } else desktop
                currentStatus = DesktopStatus.Connected(active, state.desktopName ?: desktop.desktopName, state.desktopOs, state.pairedAt)
            }
            is SessionState.Ended -> {
                val wasConnected = currentStatus is DesktopStatus.Connected
                watcher?.cancel()
                watcher = null
                link = null
                when (state.reason) {
                    SessionEnd.REVOKED, SessionEnd.PAIRING_LAPSED -> {
                        running = false
                        networkJob?.cancel()
                        keys.delete()
                        store.clear()
                        onForget()
                        tokens.token = null
                        currentStatus = DesktopStatus.Unpaired(revokedFrom = desktop.desktopName, revoked = true, lapsed = state.reason == SessionEnd.PAIRING_LAPSED)
                    }
                    SessionEnd.UNSUPPORTED_VERSION, SessionEnd.PROTOCOL -> currentStatus = DesktopStatus.Incompatible(desktop)
                    SessionEnd.UNAUTHENTICATED -> currentStatus = DesktopStatus.NotAccepted(desktop)
                    SessionEnd.CLOSED -> {
                        val stable = wasConnected && readySince?.let { now() - it >= STABLE_MS } == true
                        if (stable) attempt = 0
                        scheduleRetry(desktop, immediately = stable)
                    }
                }
            }
        }
    }

    /**
     * A live session that dropped after [STABLE_MS] tries again at once; a desktop that doesn't answer, or keeps
     * dropping right after accepting, is retried with growing waits.
     */
    private fun scheduleRetry(desktop: PairedDesktop, immediately: Boolean) {
        if (!running) return
        if (!onLan.value) {
            currentStatus = DesktopStatus.OffNetwork(desktop)
            return
        }
        if (immediately) {
            currentStatus = DesktopStatus.Reconnecting(desktop)
            connect()
            return
        }
        attempt++
        val wait = backoff.delayMs(attempt)
        currentStatus = DesktopStatus.Unreachable(desktop, wait)
        retryJob = scope.launch {
            delay(wait)
            connect()
        }
    }

    private companion object {
        /** A session up this long counts as working: its drop is retried at once and the wait count starts over. */
        const val STABLE_MS = 10_000L

        /** A token with this little left is not trusted on a return to the foreground: the session signs in again. */
        const val TOKEN_MARGIN_MS = 30_000L
    }
}
