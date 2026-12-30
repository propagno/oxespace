package com.oxespace.mobile.session

import android.content.Context
import android.os.SystemClock
import com.oxespace.mobile.notify.AlertChange
import com.oxespace.mobile.notify.AlertWatcher
import com.oxespace.mobile.notify.Notifications
import com.oxespace.mobile.pairing.AndroidKeystoreDeviceKeys
import com.oxespace.mobile.pairing.PreferencesPairedDesktopStore
import com.oxespace.mobile.protocol.pairing.LanAddress
import com.oxespace.mobile.protocol.session.RemoteConnection
import com.oxespace.mobile.settings.PhonePreferences
import com.oxespace.mobile.settings.filterAlerts
import com.oxespace.mobile.ui.settings.SharedPreferenceStore
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/**
 * The phone's one session with its paired desktop, for the whole process: the screens observe it and the
 * foreground service keeps it alive in the background. It also turns the live lists into notifications, which are
 * held back while the app is on screen (the badge and the lists already show it all).
 */
class SessionCore(context: Context) {
    private val app = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    /** The Settings switches, from the file the Settings screen writes; read at each change, so a flip applies to the next alert or reconnect. */
    private val prefs = PhonePreferences(SharedPreferenceStore(app.getSharedPreferences("phone-prefs", Context.MODE_PRIVATE)))
    private val network = NetworkMonitor(app, vpnAllowed = { prefs.connectOverVpn })
    private val alerts = AlertWatcher()
    private val store = PreferencesPairedDesktopStore(app)

    val notifications = Notifications(app).also { it.createChannels() }
    /** Front D4: the offline copies live in no-backup storage, encrypted with a Keystore key, so no backup carries them off. */
    val live = LiveRepository(cache = com.oxespace.mobile.protocol.cache.OfflineCache(java.io.File(app.noBackupFilesDir, "offline-cache"), KeystoreCacheCipher()))

    // The token's expiry and its renewal are measured on the clock that keeps counting in deep sleep (Doze), the same
    // one the controller reads, so a phone that slept renews on time and a return to the foreground can check it.
    private val controller = DesktopSessionController(
        scope = scope,
        store = store,
        keysFor = { alias -> AndroidKeystoreDeviceKeys(app, alias) },
        linkFor = { target, keys, tokens -> RemoteConnection(target, keys::sign, tokens, scheduler, hostAllowed = ::isHostAllowed, now = SystemClock::elapsedRealtime, streams = live.streams) },
        onLan = network.onLan,
        preferVpn = { network.preferVpn },
        now = SystemClock::elapsedRealtime,
        hostAllowed = ::isHostAllowed,
        onForget = { live.forgetSaved() },
    )

    internal val onVpn = network.onVpn
    val status: StateFlow<DesktopStatus> = controller.status
    internal val continuity = controller.continuity

    /** True while one of the app's screens is visible. */
    @Volatile var inForeground = false

    init {
        scope.launch {
            live.pendingRequests.items.collect { requests -> filterAlerts(alerts.onRequests(requests), prefs).forEach(::notify) }
        }
        scope.launch {
            live.threads.threads.collect { threads -> filterAlerts(alerts.onThreads(threads), prefs).forEach(::notify) }
        }
    }

    private fun notify(change: AlertChange) {
        if (change is AlertChange.Post && inForeground) return
        notifications.apply(change)
    }

    fun isPaired(): Boolean = store.load() != null

    fun start() = controller.start()
    fun retry() = controller.retry()
    fun resume() = controller.resume()
    fun setManualHost(host: String): Boolean = controller.setManualHost(host)

    /** OXE-383: private LAN always; 100.64/10 only with "Connect over a VPN" on and TRANSPORT_VPN active. */
    fun isHostAllowed(host: String): Boolean = LanAddress.isReachable(host, vpnAllowed = prefs.connectOverVpn, onVpn = network.onVpn.value)

    /** OXE-383: re-evaluates network reachability after "Connect over a VPN" is toggled; drops active link if turned off. */
    fun onVpnPreferenceChanged() {
        network.refresh()
        if (!prefs.connectOverVpn) controller.retry()
    }

    /** The person chose Disconnect: no session until the app is opened again. */
    fun disconnect() = controller.stop()

    fun unpair() {
        controller.unpair()
        notifications.clearAlerts()
    }
}
