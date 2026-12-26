package com.oxespace.mobile.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.LiveStreams
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.theme.OxeTheme
import com.oxespace.mobile.ui.theme.LocalOxeMotion
import com.oxespace.mobile.ui.theme.StandardOxeMotion
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

import android.content.ContentValues
import android.content.res.Configuration
import android.graphics.Bitmap
import android.provider.MediaStore
import android.app.LocaleManager
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.Density
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.rememberLiveHomeState
import android.os.LocaleList
import org.junit.After
import org.junit.Assume.assumeTrue

/** Disposable emulator review. No connection, real content, credentials or real session. */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 33)
class EmulatorReviewTest {
    @get:Rule(order = 0)
    val localeAndScale: org.junit.rules.TestWatcher = object : org.junit.rules.TestWatcher() {
        private val device = InstrumentationRegistry.getInstrumentation()
        private var original: LocaleList? = null
        private var scale: Float? = null

        private var wide = false

        private fun configure(command: String) {
            val fd = device.uiAutomation.executeShellCommand(command)
            android.os.ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes() }
            device.uiAutomation.waitForIdle(250, 5000)
        }

        override fun starting(description: org.junit.runner.Description) {
            if (InstrumentationRegistry.getArguments().getString("oxeReview") != "synthetic") return
            val context = device.targetContext
            val manager = context.getSystemService(LocaleManager::class.java)
            original = manager.applicationLocales
            manager.applicationLocales = LocaleList.forLanguageTags("pt-BR")
            wide = description.methodName.startsWith("wide")
            if (wide) configure("wm size 412x892")
            if (description.methodName.endsWith("large", ignoreCase = true)) {
                scale = context.resources.configuration.fontScale
                configure("settings put system font_scale 2.0")
            }
        }

        override fun finished(description: org.junit.runner.Description) {
            original?.let { device.targetContext.getSystemService(LocaleManager::class.java).applicationLocales = it }
            scale?.let { configure("settings put system font_scale $it") }
            if (wide) configure("wm size reset")
        }
    }

    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<ComponentActivity>()

    @After
    fun closeReview() = CaptureForHomologation.read(false)

    private fun shot(name: String, advance: Long = 650L) {
        compose.mainClock.advanceTimeBy(advance)
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().uiAutomation.waitForIdle(240, 5000)
        // The Compose test clock does not advance the emulator display compositor.
        android.os.SystemClock.sleep(600)
        val bitmap = checkNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot())
        val resolver = compose.activity.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "$name.png")
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/OxeReview")
        }
        val uri = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
        checkNotNull(resolver.openOutputStream(uri)).use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        bitmap.recycle()
    }

    @Test fun light() = review("light", false, 1f)
    @Test fun dark() = review("dark", true, 1f)
    @Test fun wideLarge() = review("wideLarge", false, 2f)
    @Test fun wideLight() = review("wideLight", false, 1f)
    @Test fun large() = review("large", false, 2f)

    private fun review(mode: String, dark: Boolean, scale: Float) {
        assumeTrue(InstrumentationRegistry.getArguments().getString("oxeReview") == "synthetic")
        val config = Configuration(compose.activity.resources.configuration).apply {
            check(locales[0].language == "pt")
            check(fontScale == scale)
        }
        val context = compose.activity
        val live = LiveRepository()
        val title = "Revisar navegação e acessibilidade das conversas"
        fun row(i: Int): String {
            val text = if (i == 20) title else "Revisão do projeto $i"
            val status = if (i == 20) "running" else "idle"
            return """{"id":"t-$i","workspaceId":"w","title":"$text","provider":"codex","status":"$status","pendingRequests":0,"updatedAt":$i}"""
        }
        val rows = (1..60).joinToString(",") { row(it) }
        live.threads.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement("""{"threads":[$rows]}""")))
        val timeline = Watched(ThreadTimeline()).apply {
            onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
                """{"thread":${row(20).dropLast(1)},"queued":0,"canSteer":true},"hasMore":false,"items":[
                {"seq":1,"item":{"type":"message","id":"m1","role":"user","text":"Confira o retorno para a lista de conversas."}},
                {"seq":2,"item":{"type":"message","id":"m2","role":"assistant","text":"Vou verificar a seta da conversa e o botão Voltar do Android."}}]}""",
            )))
        }
        val demonstrateMotion = mutableStateOf(false)
        val open = mutableStateOf<String?>(null)
        val commands = LiveStreams().commands
        val presence = PresenceGate { _, _ -> error("No sends during review") }
        CaptureForHomologation.read(true)
        compose.setContent {
            CompositionLocalProvider(
                LocalConfiguration provides config,
                LocalContext provides context,
                LocalDensity provides Density(LocalDensity.current.density, scale),
            ) {
                OxeTheme(darkTheme = dark) {
                    val home = rememberLiveHomeState()
                    if (open.value == null) {
                        val motion = if (demonstrateMotion.value) StandardOxeMotion else LocalOxeMotion.current
                        CompositionLocalProvider(LocalOxeMotion provides motion) {
                            LiveHome("Studio", null, live, { open.value = it }, {}, {}, {}, {}, homeState = home)
                        }
                    } else {
                        BackHandler { open.value = null }
                        ThreadScreen("t-20", timeline, commands, presence, connected = true) { open.value = null }
                    }
                }
            }
        }
        fun tab(id: Int) = context.getString(id).let { label ->
            compose.onNode((hasText(label) or hasContentDescription(label)) and hasClickAction())
        }
        fun action(id: Int) = compose.onNode(hasContentDescription(context.getString(id)) and hasClickAction())
        tab(R.string.live_tabs_requests).assertIsSelected()
        shot("$mode-01-pedidos")
        tab(R.string.live_tabs_threads).performClick()
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(40)
        compose.onNodeWithText(title).assertIsDisplayed()
        shot("$mode-02-lista")
        if (mode == "light") {
            compose.mainClock.autoAdvance = false
            try {
                demonstrateMotion.value = true
                shot("light-12-inicio", 64L)
                shot("light-13-giro", StandardOxeMotion.durationSpin.toLong() / 4)
            } finally {
                demonstrateMotion.value = false
                compose.mainClock.autoAdvance = true
            }
        }
        repeat(2) { step ->
            compose.onNodeWithText(title).performClick()
            compose.runOnIdle { assertEquals("t-20", open.value) }
            action(R.string.live_back).assertIsDisplayed()
            if (step == 0) {
                shot("$mode-03-chat")
                action(R.string.composer_quick_actions).assertIsDisplayed().performClick()
                action(R.string.composer_dismiss_actions).assertIsDisplayed()
                shot("$mode-04-acoes")
                val device = InstrumentationRegistry.getInstrumentation().uiAutomation
                val metrics = context.resources.displayMetrics
                val x = metrics.widthPixels / 2
                val start = metrics.heightPixels * 85 / 100
                val end = metrics.heightPixels / 6
                val input = device.executeShellCommand("input swipe $x $start $x $end 420")
                android.os.ParcelFileDescriptor.AutoCloseInputStream(input).use { it.readBytes() }
                shot("$mode-10-rolagem")
                compose.onNode(hasText("/compact") and hasClickAction()).assertIsDisplayed().performClick()
                compose.onNode(hasSetTextAction() and hasText("/compact", substring = true)).assertExists()
                shot("$mode-11-rascunho")
                action(R.string.live_back).performClick()
            } else {
                compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
            }
            tab(R.string.live_tabs_threads).assertIsSelected()
            compose.onNodeWithText(title).assertIsDisplayed()
            shot(if (step == 0) "$mode-05-seta" else "$mode-06-voltar")
        }
        listOf(R.string.live_tabs_terminals, R.string.live_tabs_tasks, R.string.live_tabs_agents).forEachIndexed { i, id ->
            tab(id).performClick()
            tab(id).assertIsSelected()
            shot("$mode-0${7 + i}-aba")
        }
    }
}
