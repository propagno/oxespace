package com.oxespace.mobile.ui

import android.app.LocaleManager
import android.content.ContentValues
import android.graphics.Bitmap
import android.os.LocaleList
import android.provider.MediaStore
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.mutableStateOf
import com.oxespace.mobile.R
import com.oxespace.mobile.approval.PresenceGate
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.ThreadTimeline
import com.oxespace.mobile.session.LiveRepository
import com.oxespace.mobile.session.Watched
import com.oxespace.mobile.ui.live.LiveHome
import com.oxespace.mobile.ui.live.LiveTab
import com.oxespace.mobile.ui.live.ThreadScreen
import com.oxespace.mobile.ui.live.rememberLiveHomeState
import com.oxespace.mobile.ui.theme.OxeColorSchemeId
import com.oxespace.mobile.ui.theme.OxeTheme
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 33)
class DesignReviewTest {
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
            CaptureForHomologation.read(true)
            original = manager.applicationLocales
            manager.applicationLocales = LocaleList.forLanguageTags(if (description.methodName == "english") "en" else "pt-BR")
            val size = when (description.methodName) {
                "medium" -> "360x780"
                "regular", "english" -> "390x844"
                "wide", "wideLarge" -> "412x892"
                "largest" -> "430x932"
                "landscape" -> "780x360"
                else -> null
            }
            wide = size != null
            if (wide) configure("wm size $size")
            if (description.methodName.endsWith("large", ignoreCase = true)) {
                scale = context.resources.configuration.fontScale
                configure("settings put system font_scale 2.0")
            }
        }

        override fun finished(description: org.junit.runner.Description) {
            if (original != null) CaptureForHomologation.read(false)
            original?.let { device.targetContext.getSystemService(LocaleManager::class.java).applicationLocales = it }
            scale?.let { configure("settings put system font_scale $it") }
            if (wide) configure("wm size reset")
        }
    }

    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<ComponentActivity>()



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

    @Test fun compact() = review("320")
    @Test fun medium() = review("360")
    @Test fun regular() = review("390")
    @Test fun wide() = review("412")
    @Test fun largest() = review("430")
    @Test fun dark() = review("dark", dark = true)
    @Test fun english() = review("en")
    @Test fun narrowLarge() = review("large")
    @Test fun wideLarge() = review("wideLarge")
    @Test fun landscape() = review("landscape")

    private fun review(mode: String, dark: Boolean = false) {
        assumeTrue(InstrumentationRegistry.getArguments().getString("oxeReview") == "synthetic")
        val context = compose.activity
        compose.runOnIdle {
            val clear = android.graphics.Color.TRANSPARENT
            val style = if (dark) SystemBarStyle.dark(clear) else SystemBarStyle.light(clear, clear)
            context.enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            // Insets are applied in Compose. Do not also pan the activity beneath the IME.
            context.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
        }
        val live = LiveRepository()
        val detail = mutableStateOf(false)
        val gate = PresenceGate { _, _ -> error("This test must never send a command") }
        val subject = "Revisar navegação e acessibilidade das conversas"
        val titles = listOf(subject, "Revisar o login por e-mail", "Testes de integração", "Ajustar a busca", "Histórico de alterações", "Sincronizar preferências", "Atualizar a documentação")
        val summaries = titles.mapIndexed { i, title ->
            val provider = if (i % 2 == 0) "codex" else "claude"
            val status = if (i == 0) "running" else "idle"
            """{"id":"t-$i","workspaceId":"w","title":"$title","provider":"$provider","status":"$status","pendingRequests":0,"updatedAt":${System.currentTimeMillis() - 60000 * (i + 1)},"queued":0,"canSteer":false}"""
        }
        live.threads.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement("""{"threads":[${summaries.joinToString(",")}]}""")))
        val timeline = Watched(ThreadTimeline())
        timeline.onSnapshot(listOf(RemoteFrames.json.parseToJsonElement(
            """{"thread":${summaries.first()},"hasMore":false,"items":[
                {"seq":1,"item":{"type":"message","id":"u1","role":"user","text":"Confira o retorno para a lista de conversas."}},
                {"seq":2,"item":{"type":"message","id":"m1","role":"assistant","text":"Vou verificar a **seta da conversa** e o **botão Voltar** do Android."}}]}""",
        )))
        checkNotNull(timeline.store.header)
        compose.setContent {
            OxeTheme(darkTheme = dark, colorScheme = OxeColorSchemeId.MANDACARU) {
                val home = rememberLiveHomeState(LiveTab.THREADS)
                if (detail.value) {
                    BackHandler { detail.value = false }
                    ThreadScreen("t-0", timeline, live.streams.commands, gate, connected = true) { detail.value = false }
                } else {
                    LiveHome("Studio", null, live, { detail.value = true }, {}, {}, {}, {}, conversationFirst = true, homeState = home)
                }
            }
        }
        fun action(id: Int) = compose.onNode(hasContentDescription(context.getString(id)) and hasClickAction())
        compose.onNodeWithText(subject).assertIsDisplayed()
        shot("$mode-list")
        if (mode == "390") {
            action(R.string.live_navigation).performClick()
            shot("$mode-drawer")
            compose.runOnIdle { context.onBackPressedDispatcher.onBackPressed() }
            compose.waitForIdle()
        }
        compose.onNodeWithText(subject).performClick()
        action(R.string.live_back).assertIsDisplayed()
        shot("$mode-chat")
        action(R.string.composer_quick_actions).performClick()
        action(R.string.composer_dismiss_actions).assertIsDisplayed()
        shot("$mode-sheet")
        compose.onNode(hasText("/plan") and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasSetTextAction() and hasText("/plan", substring = true)).assertExists()
        if (mode == "390" || mode == "landscape") {
            compose.onNode(hasSetTextAction()).performClick()
            compose.onNode(hasSetTextAction()).performTextInput("LiveHome.kt")
            val ime = androidx.core.view.WindowCompat.getInsetsController(context.window, context.window.decorView)
            compose.runOnIdle { ime.show(androidx.core.view.WindowInsetsCompat.Type.ime()) }
            android.os.SystemClock.sleep(1300)
            shot("$mode-draft")
            compose.onNode(hasSetTextAction()).assertIsDisplayed()
            compose.runOnIdle { ime.hide(androidx.core.view.WindowInsetsCompat.Type.ime()) }
            android.os.SystemClock.sleep(550)
        }
        action(R.string.live_back).performClick()
        compose.onNodeWithText(subject).assertIsDisplayed()
        compose.onNodeWithText(subject).performClick()
        compose.runOnIdle { context.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithText(subject).assertIsDisplayed()
    }
}
