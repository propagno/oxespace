package com.oxespace.mobile.protocol.session

import com.oxespace.mobile.protocol.FrameRead
import com.oxespace.mobile.protocol.FrameSource
import com.oxespace.mobile.protocol.REMOTE_WS_PATH
import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.RemoteFrame
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.pairing.LanAddress
import com.oxespace.mobile.protocol.pairing.PinnedTls
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/** What the app holds of a session; [RemoteConnection] in the app, a fake in tests. */
interface SessionLink {
    val state: StateFlow<SessionState>
    /** The address that answered, to try first next time. */
    val connectedHost: String?
    fun connect()
    fun close()
}

/** The paired desktop as the connection needs it. The pin, not the address, says who it is. */
data class DesktopTarget(
    val deviceId: String,
    val fingerprint: String,
    val port: Int,
    /** Where to look, in order: the last address that answered, then the one the person typed. */
    val hosts: List<String>,
)

/**
 * One WSS session with the paired desktop over TLS pinned to its certificate. Tries each address in turn until one
 * answers with that certificate; runs [SessionProtocol] on the frames and renews the token on [scheduler] before it
 * expires. Reconnecting after a drop is the caller's choice (M6), so a revocation is never retried. Once
 * authenticated it attaches [streams], whose subscriptions resume from their cursors, and hands them their frames.
 */
class RemoteConnection(
    private val target: DesktopTarget,
    private val sign: (ByteArray) -> ByteArray,
    private val tokens: TokenHolder,
    private val scheduler: ScheduledExecutorService,
    private val clientFor: (fingerprint: String) -> OkHttpClient = { PinnedTls.client(it) },
    private val hostAllowed: (String) -> Boolean = LanAddress::isPrivate,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val streams: LiveStreams? = null,
) : SessionLink {
    private val lock = Any()
    private val mutableState = MutableStateFlow<SessionState>(SessionState.Opening)
    override val state: StateFlow<SessionState> = mutableState.asStateFlow()

    @Volatile override var connectedHost: String? = null
        private set

    private var protocol: SessionProtocol? = null
    private var socket: WebSocket? = null
    private var renewal: ScheduledFuture<*>? = null
    private var closedByUs = false
    private var streamsAttached = false

    override fun connect() = tryHost(0)

    override fun close() {
        synchronized(lock) {
            closedByUs = true
            renewal?.cancel(false)
            socket?.close(NORMAL, null)
            val session = protocol
            if (session == null) {
                mutableState.value = SessionState.Ended(SessionEnd.CLOSED)
            } else {
                session.onClosed()
                mutableState.value = session.state
            }
        }
    }

    private fun tryHost(index: Int) {
        val host = target.hosts.getOrNull(index)
        if (host == null || closedByUs) {
            synchronized(lock) { if (protocol == null) mutableState.value = SessionState.Ended(SessionEnd.CLOSED) }
            return
        }
        val url = urlFor(host) ?: return tryHost(index + 1)
        clientFor(target.fingerprint).newWebSocket(Request.Builder().url(url).build(), Listener(index, host))
    }

    /** `https` so OkHttp builds the URL; it upgrades to WSS. Literal addresses only, never a name lookup. */
    private fun urlFor(host: String): HttpUrl? {
        if (!hostAllowed(host)) return null
        val literal = try {
            InetAddress.getByName(if (host.contains(':')) "[$host]" else host).hostAddress
        } catch (_: java.io.IOException) {
            return null
        }
        return HttpUrl.Builder().scheme("https").host(literal).port(target.port).encodedPath(REMOTE_WS_PATH).build()
    }

    private inner class Listener(private val index: Int, private val host: String) : WebSocketListener() {
        private var opened = false

        override fun onOpen(webSocket: WebSocket, response: Response) {
            synchronized(lock) {
                if (closedByUs) {
                    webSocket.close(NORMAL, null)
                    return
                }
                opened = true
                socket = webSocket
                connectedHost = host
                val session = SessionProtocol(target.deviceId, target.fingerprint, sign, tokens, now, { UUID.randomUUID().toString() }, clientFeatures = PHONE_FEATURES)
                protocol = session
                send(webSocket, session.onOpen())
                publish(session)
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            synchronized(lock) {
                val session = protocol ?: return
                if (session.state is SessionState.Ended) return
                var refused: RemoteErrorCode? = null
                when (val read = RemoteFrames.read(text, FrameSource.DESKTOP)) {
                    is FrameRead.Refused -> {
                        refused = read.code
                        session.onUnreadable()
                    }
                    is FrameRead.Ok -> {
                        val forStreams = session.state is SessionState.Ready && streams?.onFrame(read.frame) == true
                        if (!forStreams) send(webSocket, session.onFrame(read.frame))
                        if (forStreams && streams.faulted) {
                            refused = RemoteErrorCode.MALFORMED
                            session.onUnreadable()
                        }
                    }
                }
                publish(session)
                if (session.state is SessionState.Ended) closeFor(webSocket, session, refused)
            }
        }

        /** C5 frames are JSON text; a binary message is as unreadable as broken JSON. */
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            synchronized(lock) {
                val session = protocol ?: return
                if (session.state is SessionState.Ended) return
                session.onUnreadable()
                publish(session)
                closeFor(webSocket, session, RemoteErrorCode.MALFORMED)
            }
        }

        /**
         * Says why in the close, so the desktop can log it: 1009 for a frame over the limit, 1002 with the C5 error
         * code for any other frame this side can't follow. Called with [lock] held.
         */
        private fun closeFor(webSocket: WebSocket, session: SessionProtocol, refused: RemoteErrorCode?) {
            val code = when {
                refused == RemoteErrorCode.FRAME_TOO_LARGE -> TOO_BIG
                session.state == SessionState.Ended(SessionEnd.PROTOCOL) -> PROTOCOL_ERROR
                else -> NORMAL
            }
            webSocket.close(code, if (code == NORMAL) null else (refused ?: RemoteErrorCode.MALFORMED).wire)
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(NORMAL, null)
            ended(code)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = ended(code)

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            // Before the session opened, this address didn't answer with the paired certificate: try the next one.
            if (!opened) return tryHost(index + 1)
            ended()
        }

        /**
         * The gateway closes with 1009 (frame over REMOTE_LIMITS) or 1002 instead of answering: a protocol fault on
         * this side, never a reason to resend the same frame.
         */
        private fun ended(code: Int = NORMAL) {
            synchronized(lock) {
                renewal?.cancel(false)
                val session = protocol ?: return
                if (code == TOO_BIG || code == PROTOCOL_ERROR) session.onUnreadable()
                session.onClosed()
                publish(session)
            }
        }
    }

    private fun send(webSocket: WebSocket, frames: List<RemoteFrame>) {
        for (frame in frames) webSocket.send(RemoteFrames.write(frame))
    }

    /** Publishes the state and (re)arms the renewal. Called with [lock] held. */
    private fun publish(session: SessionProtocol) {
        mutableState.value = session.state
        val webSocket = socket
        if (session.state is SessionState.Ready && !streamsAttached && webSocket != null) {
            streamsAttached = true
            streams?.attach(session.features) { frame -> webSocket.send(RemoteFrames.write(frame)) }
        } else if (session.state is SessionState.Ended && streamsAttached) {
            streamsAttached = false
            streams?.detach()
        }
        renewal?.cancel(false)
        val due = session.renewalDueAtMs() ?: return
        renewal = scheduler.schedule({
            synchronized(lock) {
                val open = socket ?: return@synchronized
                send(open, session.renew())
                publish(session)
            }
        }, (due - now()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
    }

    private companion object {
        const val NORMAL = 1000
        const val PROTOCOL_ERROR = 1002
        const val TOO_BIG = 1009
        /** Front D2/D3 and C: what this phone announces to a desktop that reads it (channels: read-only). */
        val PHONE_FEATURES = setOf("auth.pop.v1", com.oxespace.mobile.protocol.REMOTE_CHANNELS_FEATURE)
    }
}
