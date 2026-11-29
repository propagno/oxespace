package com.oxespace.mobile.perf

import android.app.Activity
import android.app.Application
import android.app.UiAutomation
import android.os.Build
import android.os.Bundle
import android.os.Debug
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.Display
import android.view.FrameMetrics
import android.view.MotionEvent
import android.view.ViewTreeObserver
import android.view.Window
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performScrollToIndex
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.oxespace.mobile.BuildConfig
import com.oxespace.mobile.MainActivity
import com.oxespace.mobile.approval.Presence
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.live.FakeDesktop
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.RemoteSubscription
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import java.util.Locale
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.junit.runners.model.Statement

/**
 * OXE-495 heavy-user performance probe (scratch branch, never merged). It MEASURES and REPORTS; it never fails on a
 * number. Every line is `[PHONE] <section> | <metric> | value=<v> <unit>` (or n/median/p95/max for a series); a step
 * that breaks reports `not measured: <reason>` and the others go on. The lines go to logcat (tag OxeSpacePerf), to
 * an instrumentation status bundle, and finally into the TEST-*.xml through an AssumptionViolatedException, which the
 * `instrumented` CI job does not count as a failure.
 *
 * Setup is the one the on-device tests use: the in-test [FakeDesktop] attached where the WSS session sits
 * (PaneConversationOnDeviceTest, AgentsOnDeviceTest), a stream followed straight on [FakeDesktop.streams] into a
 * [Watched] store (TerminalHiddenOnDeviceTest), and the real [ThreadScreen] in [OxeTheme] under the v2 compose rule
 * (SteerComposerOnDeviceTest). The compose rule is applied by hand inside the test, after the startup section, so
 * MainActivity launches with no other activity of the app in front of it.
 *
 * Caveats, said in the lines too: the process is the instrumentation's, so a true cold start (`am start -S`) would
 * kill the test; startup is "activity cold, process warm". Under the compose rule recomposition runs on its test
 * clock, advanced by the test thread's waitForIdle; the latencies include that sync. Scrolling is real touch input
 * (Instrumentation.sendPointerSync, one move per 16 ms, a waitForIdle after each so the drag's coroutines run),
 * released without velocity, so no fling animation runs on the test clock; the frames are the window's real frames
 * (FrameMetrics) and the main thread's vsync intervals (Choreographer).
 */
@RunWith(AndroidJUnit4::class)
class PhonePerfProbeTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val compose = createAndroidComposeRule<ComponentActivity>()
    private val desktop = FakeDesktop()
    private val presence = PresenceGate { _, _ -> Presence.CONFIRMED }
    private val lines = mutableListOf<String>()
    private var watched: Watched<ThreadTimeline>? = null

    @After
    fun tearDown() = desktop.close()

    @Test
    fun phonePerfProbe() {
        step("env", "device") {
            text("env", "device", "${Build.MANUFACTURER} ${Build.MODEL}")
            value("env", "sdk", Build.VERSION.SDK_INT, "api")
            text("env", "build", if (BuildConfig.DEBUG) "debug" else "release")
            value("env", "process start to probe start (includes instrumentation)", SystemClock.uptimeMillis() - Process.getStartUptimeMillis(), "ms")
        }
        step("startup", "all") { startup() }
        step("memory", "baseline") { memory("baseline") }
        step("compose", "rule") {
            val body = object : Statement() {
                override fun evaluate() = onThreadScreen()
            }
            compose.apply(body, Description.createTestDescription(PhonePerfProbeTest::class.java, "phonePerfProbe")).evaluate()
        }
        report()
    }

    // ---- 1. startup ------------------------------------------------------------------------------------------------

    private fun startup() {
        val app = inst.targetContext.applicationContext as Application
        val watch = LaunchWatch()
        app.registerActivityLifecycleCallbacks(watch)
        try {
            for (run in 1..3) {
                val label = if (run == 1) "first in process" else "repeat $run"
                step("startup", "in-process launch ($label)") {
                    watch.reset()
                    val t0 = System.nanoTime()
                    ActivityScenario.launch(MainActivity::class.java).use {
                        val resumed = System.nanoTime()
                        val until = SystemClock.uptimeMillis() + 5_000
                        while ((watch.firstDraw == 0L || watch.firstFrameEnd == 0L) && SystemClock.uptimeMillis() < until) Thread.sleep(5)
                        value("startup", "MainActivity launch to RESUMED, $label, activity cold process warm", ms(resumed - t0), "ms")
                        if (watch.created != 0L) value("startup", "launch to onCreate, $label", ms(watch.created - t0), "ms")
                        if (watch.firstDraw != 0L) value("startup", "launch to first draw pass, $label", ms(watch.firstDraw - t0), "ms")
                        else notMeasured("startup", "launch to first draw pass, $label", "no draw within 5 s")
                        if (watch.firstFrameEnd != 0L) value("startup", "launch to first frame rendered (FrameMetrics), $label", ms(watch.firstFrameEnd - t0), "ms")
                        else notMeasured("startup", "launch to first frame rendered (FrameMetrics), $label", "no FIRST_DRAW_FRAME metrics within 5 s")
                    }
                }
            }
            // `am start -W` as the system measures it. Without -S: force-stopping the package would end this test.
            val automation: UiAutomation = checkNotNull(inst.getUiAutomation(UiAutomation.FLAG_DONT_USE_ACCESSIBILITY)) { "no UiAutomation" }
            val component = "${inst.targetContext.packageName}/${MainActivity::class.java.name}"
            for (run in 1..3) {
                step("startup", "am start -W run $run") {
                    watch.reset()
                    val out = shell(automation, "am start -W -n $component")
                    val state = Regex("LaunchState:\\s*(\\w+)").find(out)?.groupValues?.get(1) ?: "unknown"
                    val total = Regex("TotalTime:\\s*(\\d+)").find(out)?.groupValues?.get(1)?.toLong()
                    val wait = Regex("WaitTime:\\s*(\\d+)").find(out)?.groupValues?.get(1)?.toLong()
                    if (total == null) notMeasured("startup", "am start -W TotalTime run $run", "no TotalTime in: ${out.replace('\n', ' ').take(160)}")
                    else value("startup", "am start -W TotalTime run $run ($state, process warm)", total, "ms")
                    if (wait != null) value("startup", "am start -W WaitTime run $run ($state)", wait, "ms")
                    finishMain(watch)
                }
            }
        } finally {
            app.unregisterActivityLifecycleCallbacks(watch)
            watch.close()
        }
    }

    private fun finishMain(watch: LaunchWatch) {
        val until = SystemClock.uptimeMillis() + 5_000
        while (watch.main == null && SystemClock.uptimeMillis() < until) Thread.sleep(10)
        val main = watch.main ?: return
        inst.runOnMainSync { main.finish() }
        while (!watch.mainDestroyed && SystemClock.uptimeMillis() < until + 5_000) Thread.sleep(10)
    }

    private fun shell(automation: UiAutomation, command: String): String {
        val output: ParcelFileDescriptor = checkNotNull(automation.executeShellCommand(command)) { "no shell output" }
        return ParcelFileDescriptor.AutoCloseInputStream(output).bufferedReader().use { it.readText() }
    }

    /** Times MainActivity's onCreate, first draw pass and first rendered frame, all on System.nanoTime. */
    private class LaunchWatch : Application.ActivityLifecycleCallbacks {
        @Volatile var created = 0L
        @Volatile var firstDraw = 0L
        @Volatile var firstFrameEnd = 0L
        @Volatile var main: Activity? = null
        @Volatile var mainDestroyed = false
        private val watched = mutableSetOf<Int>()
        private val frames = HandlerThread("perf-launch-frames").apply { start() }
        private val handler = Handler(checkNotNull(frames.looper))

        fun close() = frames.quitSafely()

        fun reset() {
            created = 0L
            firstDraw = 0L
            firstFrameEnd = 0L
            main = null
            mainDestroyed = false
        }

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
            if (activity !is MainActivity) return
            created = System.nanoTime()
            main = activity
            mainDestroyed = false
        }

        override fun onActivityStarted(activity: Activity) {
            if (activity !is MainActivity || !watched.add(System.identityHashCode(activity))) return
            activity.window.decorView.viewTreeObserver.addOnDrawListener(ViewTreeObserver.OnDrawListener {
                if (firstDraw == 0L) firstDraw = System.nanoTime()
            })
            try {
                activity.window.addOnFrameMetricsAvailableListener({ _, metrics, _ ->
                    if (firstFrameEnd == 0L && metrics.getMetric(FrameMetrics.FIRST_DRAW_FRAME) == 1L) {
                        firstFrameEnd = metrics.getMetric(FrameMetrics.INTENDED_VSYNC_TIMESTAMP) + metrics.getMetric(FrameMetrics.TOTAL_DURATION)
                    }
                }, handler)
            } catch (_: IllegalStateException) {
                // No hardware renderer: the first-frame metric is reported as not measured.
            }
        }

        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivityStopped(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
        override fun onActivityDestroyed(activity: Activity) {
            if (activity is MainActivity && activity === main) mainDestroyed = true
        }
    }

    // ---- 2-4. thread screen against the fake desktop ----------------------------------------------------------------

    private fun onThreadScreen() {
        step("thread-open", "500 messages") { openLongThread() }
        step("memory", "after open") { memory("after 500-message open") }
        step("latency", "push to visible") { latency() }
        step("burst", "200 deltas, fire and forget") { burstFireAndForget() }
        step("burst", "200 deltas, each rendered") { burstEachRendered() }
        step("scroll", "500-message list") { scroll() }
        step("memory", "after scroll") { memory("after scroll") }
        step("memory", "after scroll and gc") {
            Runtime.getRuntime().gc()
            Thread.sleep(200)
            memory("after scroll + gc")
        }
    }

    private fun json(text: String): JsonElement = RemoteFrames.json.parseToJsonElement(text)

    private fun item(seq: Long, id: String, role: String, text: String) =
        """{"seq":$seq,"item":{"type":"message","id":"$id","role":"$role","text":${JsonPrimitive(text)}}}"""

    private fun messageText(n: Int): String = buildString {
        if (n % 2 == 1) {
            append("Please look at part $n of the login flow and fix what breaks. ")
        } else {
            append("Done with part $n. ")
            repeat(1 + n % 4) { append("The build step finished and the tests ran on the emulator without a network. ") }
            if (n % 5 == 0) append("\n\n- first point $n\n- second point $n\n- third point $n\n\n")
        }
        append(token(n))
    }

    private fun token(n: Int) = String.format(Locale.ROOT, "msgtok-%04d-end", n)

    private fun openLongThread() {
        val items = (1..MESSAGES).joinToString(",") { n -> item(n.toLong(), "m-$n", if (n % 2 == 1) "user" else "assistant", messageText(n)) }
        val snapshot = json("""{"thread":$HEADER,"hasMore":false,"items":[$items]}""")
        desktop.serve(RemoteSubscription.THREAD) { snapshot }
        val store = Watched(ThreadTimeline())
        desktop.streams.follow(RemoteSubscription.THREAD, THREAD_ID, store)
        val t0 = System.nanoTime()
        desktop.connect()
        desktop.settle()
        val until = SystemClock.uptimeMillis() + 10_000
        while (!store.loaded && SystemClock.uptimeMillis() < until) Thread.sleep(1)
        check(store.loaded) { "the 500-message snapshot never loaded" }
        value("thread-open", "subscribe + 500-message snapshot into the store", ms(System.nanoTime() - t0), "ms")
        val t1 = System.nanoTime()
        compose.setContent { OxeTheme { ThreadScreen(THREAD_ID, store, desktop.streams.commands, presence, connected = true, skeletonAfterMs = 0) {} } }
        val shown = awaitText(token(MESSAGES), 15_000)
        watched = store
        value("thread-open", "setContent to newest of 500 messages visible", ms(shown - t1), "ms")
    }

    /** Polls the semantics tree, syncing with compose each time, until [text] is on screen; returns System.nanoTime then. */
    private fun awaitText(text: String, timeoutMs: Long): Long {
        val until = System.nanoTime() + timeoutMs * 1_000_000
        do {
            compose.waitForIdle()
            if (compose.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()) return System.nanoTime()
            Thread.sleep(1)
        } while (System.nanoTime() < until)
        throw TimeoutException("\"$text\" not visible after $timeoutMs ms")
    }

    private fun latency() {
        check(watched != null) { "the thread screen did not open" }
        val store = mutableListOf<Double>()
        val ui = mutableListOf<Double>()
        val failed = AtomicInteger()
        for (i in 0 until LATENCY_RUNS) {
            val marker = String.format(Locale.ROOT, "latprobe-%02d-end", i)
            val data = json("""{"items":[${item(10_000L + i, "lat-$i", "assistant", "Latency probe $i, $marker")}]}""")
            try {
                val t0 = System.nanoTime()
                desktop.event(RemoteSubscription.THREAD, THREAD_ID, data)
                val stored = System.nanoTime()
                val visible = awaitText(marker, 10_000)
                store += ms(stored - t0)
                ui += ms(visible - t0)
            } catch (t: Throwable) {
                failed.incrementAndGet()
                Log.w(TAG, "latency run $i", t)
            }
            Thread.sleep(50)
        }
        series("latency", "desktop event to store updated", store, "ms")
        series("latency", "desktop event to text visible in compose (includes test-clock sync)", ui, "ms")
        if (failed.get() > 0) value("latency", "runs not measured", failed.get(), "runs")
    }

    /** One message growing by a word per delta, as `delta` events are folded on the desktop; all pushed, then waited for. */
    private fun burstFireAndForget() {
        check(watched != null) { "the thread screen did not open" }
        val pushes = deltas("burst-a", 20_000)
        val recorder = FrameRecorder()
        recorder.start()
        val t0 = System.nanoTime()
        for (data in pushes) desktop.event(RemoteSubscription.THREAD, THREAD_ID, data)
        val pushed = System.nanoTime()
        val visible = awaitText(word(BURST), 15_000)
        Thread.sleep(200)
        recorder.stop()
        value("burst", "200 deltas pushed into the store", ms(pushed - t0), "ms")
        value("burst", "store throughput", BURST / ((pushed - t0) / 1e9), "updates/s")
        value("burst", "first delta pushed to last text visible", ms(visible - t0), "ms")
        value("burst", "end to end rate (pushed, then rendered once)", BURST / ((visible - t0) / 1e9), "updates/s")
        recorder.report("burst", "fire and forget")
    }

    /** The same burst, but each delta is waited for on screen before the next: the rate the UI can actually render. */
    private fun burstEachRendered() {
        check(watched != null) { "the thread screen did not open" }
        val pushes = deltas("burst-b", 20_001)
        val per = mutableListOf<Double>()
        val recorder = FrameRecorder()
        recorder.start()
        val t0 = System.nanoTime()
        pushes.forEachIndexed { k, data ->
            val s = System.nanoTime()
            desktop.event(RemoteSubscription.THREAD, THREAD_ID, data)
            awaitText(word(k + 1), 10_000)
            per += ms(System.nanoTime() - s)
        }
        val total = System.nanoTime() - t0
        Thread.sleep(200)
        recorder.stop()
        series("burst", "each delta, push to visible", per, "ms")
        value("burst", "rendered rate (each delta on screen before the next)", BURST / (total / 1e9), "updates/s")
        recorder.report("burst", "each rendered")
    }

    private fun word(k: Int) = String.format(Locale.ROOT, "tok%04d", k)

    private fun deltas(id: String, seq: Long): List<JsonElement> {
        val text = StringBuilder("Streaming reply:")
        return (1..BURST).map { k ->
            text.append(' ').append(word(k))
            json("""{"items":[${item(seq, id, "assistant", text.toString())}]}""")
        }
    }

    private fun scroll() {
        check(watched != null) { "the thread screen did not open" }
        compose.waitForIdle()
        val nodes = compose.onAllNodes(hasScrollToIndexAction()).fetchSemanticsNodes()
        val index = nodes.indices.maxByOrNull { nodes[it].boundsInWindow.height } ?: error("no scrollable list on the thread screen")
        val bounds = nodes[index].boundsInWindow
        val origin = IntArray(2)
        inst.runOnMainSync { compose.activity.window.decorView.getLocationOnScreen(origin) }
        val x = origin[0] + bounds.left + bounds.width / 2f
        val high = origin[1] + bounds.top + bounds.height * 0.2f
        val low = origin[1] + bounds.top + bounds.height * 0.8f
        val display: Display? = compose.activity.window.decorView.display
        if (display != null) value("scroll", "display refresh rate", display.refreshRate, "Hz")

        step("scroll", "drag towards older") {
            val recorder = FrameRecorder()
            val moves = mutableListOf<Double>()
            recorder.start()
            repeat(DRAGS) { drag(x, high, low, moves) }
            Thread.sleep(300)
            recorder.stop()
            recorder.report("scroll", "$DRAGS drags towards older, real touch")
            series("scroll", "per touch move: inject + compose sync, towards older", moves, "ms")
            compose.waitForIdle()
        }
        step("scroll", "jump to the first message") {
            val recorder = FrameRecorder()
            recorder.start()
            val t0 = System.nanoTime()
            compose.onAllNodes(hasScrollToIndexAction())[index].performScrollToIndex(0)
            compose.waitForIdle()
            value("scroll", "performScrollToIndex(0) over 500 messages, until idle", ms(System.nanoTime() - t0), "ms")
            Thread.sleep(200)
            recorder.stop()
            recorder.report("scroll", "jump to first")
        }
        step("scroll", "drag towards newer") {
            val recorder = FrameRecorder()
            val moves = mutableListOf<Double>()
            recorder.start()
            repeat(DRAGS) { drag(x, low, high, moves) }
            Thread.sleep(300)
            recorder.stop()
            recorder.report("scroll", "$DRAGS drags towards newer, real touch")
            series("scroll", "per touch move: inject + compose sync, towards newer", moves, "ms")
            compose.waitForIdle()
        }
    }

    /**
     * A finger drag paced in real time (one move per [STEP_MS]); it holds still before lifting, so no fling starts.
     * Under the v2 compose rule the drag's coroutines run on the test dispatcher, so each move is followed by a
     * waitForIdle: the deltas land when they would in the app, and the window draws its real frames.
     */
    private fun drag(x: Float, fromY: Float, toY: Float, moves: MutableList<Double>) {
        val down = SystemClock.uptimeMillis()
        touch(down, down, MotionEvent.ACTION_DOWN, x, fromY)
        compose.waitForIdle()
        val steps = (DRAG_MS / STEP_MS).toInt()
        for (s in 1..steps) {
            val t0 = System.nanoTime()
            touch(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_MOVE, x, fromY + (toY - fromY) * s / steps)
            compose.waitForIdle()
            moves += ms(System.nanoTime() - t0)
            val wait = down + s * STEP_MS - SystemClock.uptimeMillis()
            if (wait > 0) Thread.sleep(wait)
        }
        Thread.sleep(HOLD_MS)
        val end = SystemClock.uptimeMillis()
        touch(down, end, MotionEvent.ACTION_MOVE, x, toY)
        touch(down, end, MotionEvent.ACTION_UP, x, toY)
        compose.waitForIdle()
        Thread.sleep(60)
    }

    private fun touch(down: Long, at: Long, action: Int, x: Float, y: Float) {
        val event = MotionEvent.obtain(down, at, action, x, y, 0)
        try {
            inst.sendPointerSync(event)
        } finally {
            event.recycle()
        }
    }

    /** The compose activity window's real frames (FrameMetrics) and the main thread's vsync intervals (Choreographer). */
    private inner class FrameRecorder {
        private val window: Window = compose.activity.window
        private val thread = HandlerThread("perf-frames").apply { start() }
        private val handler = Handler(checkNotNull(thread.looper))
        private val totals = ConcurrentLinkedQueue<Long>()
        private val layouts = ConcurrentLinkedQueue<Long>()
        private val intervals = ConcurrentLinkedQueue<Long>()
        private val dropped = AtomicInteger()
        @Volatile private var running = false
        private var last = 0L
        private var metricsOn = false
        private val listener = Window.OnFrameMetricsAvailableListener { _, metrics, dropCount ->
            dropped.addAndGet(dropCount)
            if (metrics.getMetric(FrameMetrics.FIRST_DRAW_FRAME) == 0L) {
                totals += metrics.getMetric(FrameMetrics.TOTAL_DURATION)
                layouts += metrics.getMetric(FrameMetrics.LAYOUT_MEASURE_DURATION)
            }
        }
        private val vsync = object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (!running) return
                if (last != 0L) intervals += frameTimeNanos - last
                last = frameTimeNanos
                Choreographer.getInstance().postFrameCallback(this)
            }
        }

        fun start() {
            running = true
            inst.runOnMainSync {
                metricsOn = try {
                    window.addOnFrameMetricsAvailableListener(listener, handler)
                    true
                } catch (_: IllegalStateException) {
                    false
                }
                last = 0L
                Choreographer.getInstance().postFrameCallback(vsync)
            }
        }

        fun stop() {
            running = false
            inst.runOnMainSync {
                if (metricsOn) window.removeOnFrameMetricsAvailableListener(listener)
                Choreographer.getInstance().removeFrameCallback(vsync)
            }
            thread.quitSafely()
        }

        fun report(section: String, label: String) {
            if (!metricsOn) notMeasured(section, "frames, $label", "FrameMetrics unavailable (no hardware renderer)")
            else frames(section, "rendered frames (FrameMetrics TOTAL_DURATION), $label", totals.toList(), dropped.get())
            if (metricsOn && layouts.isNotEmpty()) series(section, "layout+measure per frame, $label", layouts.map { it / 1e6 }, "ms")
            if (intervals.isEmpty()) notMeasured(section, "vsync intervals, $label", "no Choreographer callbacks")
            else frames(section, "main-thread vsync intervals (Choreographer), $label", intervals.toList(), null)
        }
    }

    private fun frames(section: String, metric: String, nanos: List<Long>, dropped: Int?) {
        if (nanos.isEmpty()) {
            notMeasured(section, metric, "no frames recorded")
            return
        }
        val millis = nanos.map { it / 1e6 }
        series(section, metric, millis, "ms")
        value(section, "$metric frame count", millis.size, "frames")
        value(section, "$metric over 16.7 ms", millis.count { it > 16.7 }, "frames")
        value(section, "$metric over 33 ms", millis.count { it > 33.0 }, "frames")
        if (dropped != null) value(section, "$metric reports dropped by the listener", dropped, "frames")
    }

    // ---- 5. memory --------------------------------------------------------------------------------------------------

    private fun memory(label: String) {
        value("memory", "$label Debug.getPss (instrumentation + app process)", Debug.getPss(), "KB")
        val info = Debug.MemoryInfo()
        Debug.getMemoryInfo(info)
        value("memory", "$label total PSS", info.totalPss, "KB")
        for (stat in listOf("summary.java-heap", "summary.native-heap", "summary.graphics", "summary.code")) {
            val raw: String? = info.getMemoryStat(stat)
            raw?.toLongOrNull()?.let { value("memory", "$label $stat", it, "KB") }
        }
        val runtime = Runtime.getRuntime()
        value("memory", "$label java used (total - free)", (runtime.totalMemory() - runtime.freeMemory()) / 1024, "KB")
        value("memory", "$label native heap allocated", Debug.getNativeHeapAllocatedSize() / 1024, "KB")
    }

    // ---- reporting --------------------------------------------------------------------------------------------------

    private fun ms(nanos: Long) = nanos / 1e6

    private fun format(v: Number): String = when (v) {
        is Double, is Float -> String.format(Locale.ROOT, "%.1f", v.toDouble())
        else -> v.toString()
    }

    private fun value(section: String, metric: String, v: Number, unit: String) {
        lines += "[PHONE] $section | $metric | value=${format(v)} $unit"
    }

    private fun text(section: String, metric: String, v: String) {
        lines += "[PHONE] $section | $metric | value=$v"
    }

    private fun series(section: String, metric: String, values: List<Double>, unit: String) {
        if (values.isEmpty()) {
            notMeasured(section, metric, "no samples")
            return
        }
        val sorted = values.sorted()
        val median = if (sorted.size % 2 == 1) sorted[sorted.size / 2] else (sorted[sorted.size / 2 - 1] + sorted[sorted.size / 2]) / 2
        val p95 = sorted[(Math.ceil(0.95 * sorted.size).toInt() - 1).coerceIn(0, sorted.size - 1)]
        lines += "[PHONE] $section | $metric | n=${sorted.size} median=${format(median)} p95=${format(p95)} max=${format(sorted.last())} $unit"
    }

    private fun notMeasured(section: String, metric: String, reason: String) {
        lines += "[PHONE] $section | $metric | not measured: $reason"
    }

    private fun step(section: String, metric: String, block: () -> Unit) {
        try {
            block()
        } catch (t: Throwable) {
            Log.w(TAG, "$section $metric", t)
            val reason = "${t.javaClass.simpleName}: ${t.message?.lineSequence()?.firstOrNull().orEmpty()}".take(200)
            // No angle brackets: the CI job reads `<failure ...>` with a regex.
            notMeasured(section, metric, reason.replace('<', '(').replace('>', ')'))
        }
    }

    private fun report() {
        for (line in lines) Log.i(TAG, line)
        val text = lines.joinToString("\n")
        inst.sendStatus(2, Bundle().apply { putString("oxespace.perf", text) })
        // Not a failure: the CI job skips assumption failures; the text lands in TEST-*.xml.
        assumeTrue("PERF RESULTS\n$text", false)
    }

    private companion object {
        const val TAG = "OxeSpacePerf"
        const val THREAD_ID = "t-perf"
        const val HEADER = """{"id":"t-perf","workspaceId":"w-1","title":"Heavy conversation","provider":"claude","status":"idle","pendingRequests":0,"updatedAt":5,"queued":0,"canSteer":true}"""
        const val MESSAGES = 500
        const val LATENCY_RUNS = 20
        const val BURST = 200
        const val DRAGS = 12
        const val DRAG_MS = 360L
        const val STEP_MS = 16L
        const val HOLD_MS = 80L
    }
}
