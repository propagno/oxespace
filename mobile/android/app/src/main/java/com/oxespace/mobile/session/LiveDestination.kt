package com.oxespace.mobile.session

import com.oxespace.mobile.pairing.PairedDesktop
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Keep navigation during a retry. This is never authorization to send. */
internal fun DesktopStatus.liveDestination(wasConnected: Boolean): PairedDesktop? = when (this) {
    is DesktopStatus.Connected -> desktop
    is DesktopStatus.Connecting -> desktop.takeIf { wasConnected }
    is DesktopStatus.Reconnecting -> desktop.takeIf { wasConnected }
    is DesktopStatus.Unreachable -> desktop.takeIf { wasConnected }
    is DesktopStatus.OffNetwork -> desktop.takeIf { wasConnected }
    is DesktopStatus.Incompatible, is DesktopStatus.NotAccepted, is DesktopStatus.Unpaired -> null
}

internal fun DesktopStatus.showConnectionWarning(retryVisible: Boolean): Boolean = when (this) {
    is DesktopStatus.Connecting, is DesktopStatus.Reconnecting, is DesktopStatus.Unreachable -> retryVisible
    else -> true
}

/** UI continuity is scoped to this session. Never use it to authorize actions. */
internal class SessionContinuity(private val scope: CoroutineScope) {
    var previouslyConnected = false
        private set
    private var reveal: Job? = null
    private val notice = MutableStateFlow(false)
    val showRetryNotice = notice.asStateFlow()

    fun record(status: DesktopStatus) {
        previouslyConnected = status.liveDestination(previouslyConnected) != null
        if (!previouslyConnected || status is DesktopStatus.Connected || status is DesktopStatus.OffNetwork) {
            hideNotice()
        } else if (reveal == null) {
            // A retry can cross several Connecting / Unreachable states. Start only one timer.
            reveal = scope.launch {
                delay(1_200)
                notice.value = true
            }
        }
    }

    fun stop() {
        previouslyConnected = false
        hideNotice()
    }

    private fun hideNotice() {
        reveal?.cancel()
        reveal = null
        notice.value = false
    }
}
