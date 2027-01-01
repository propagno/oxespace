package com.oxespace.mobile.ui.live

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import com.oxespace.mobile.protocol.RemoteFrames
import com.oxespace.mobile.protocol.live.ChannelLinesStore
import com.oxespace.mobile.ui.F3Live
import com.oxespace.mobile.ui.phonePaparazzi
import com.oxespace.mobile.ui.render
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * Front C/D2 · channels on the phone are read-only: the Tasks tab lists the desktop's channels (only with the beta on
 * there) and a channel opens its lines with no place to write.
 */
class ChannelsOnPhoneTest {
    @get:Rule
    val paparazzi = phonePaparazzi()

    private fun json(text: String) = RemoteFrames.json.parseToJsonElement(text)
    private val channel = """{"id":"c-1","workspaceId":"w-1","name":"release","purpose":"","members":[{"label":"Ana","provider":"claude","lead":true,"busy":false},{"label":"Rui","provider":"codex","lead":false,"busy":true}],"openTasks":1,"lastSeq":2,"updatedAt":5}"""

    @Test
    fun theTasksTabListsTheChannelsAndOpensOne() {
        val opened = mutableListOf<String>()
        val screen = paparazzi.render(act = { shown ->
            val row = shown.merged.first { shown.role(it) == Role.Button && shown.text(it).contains("release") }
            row.config[androidx.compose.ui.semantics.SemanticsActions.OnClick].action?.invoke()
        }) {
            val live = F3Live.live().apply { channels.onSnapshot(listOf(json("""{"enabled":true,"channels":[$channel]}"""))) }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS, onOpenChannel = { opened += it.id })
        }
        val texts = screen.leaves.map { screen.text(it) }
        assertTrue("the section is there: $texts", texts.any { it.contains(screen.string("live_channels")) })
        assertTrue("the channel and who is in it: $texts", texts.contains("release") && texts.any { it.contains("Ana · ${screen.string("live_channel_lead")}") && it.contains("Rui · ${screen.string("live_channel_busy")}") })
        assertEquals(listOf("c-1"), opened)
    }

    @Test
    fun withTheBetaOffNothingIsListed() {
        val screen = paparazzi.render {
            val live = F3Live.live().apply { channels.onSnapshot(listOf(json("""{"enabled":false,"channels":[]}"""))) }
            LiveHome("Studio", null, live, {}, {}, {}, {}, {}, initialTab = LiveTab.TASKS)
        }
        assertFalse(screen.leaves.any { screen.text(it).contains(screen.string("live_channels")) })
    }

    @Test
    fun aChannelShowsWhoSaidWhatAndHasNoComposer() {
        val store = ChannelLinesStore().apply {
            onSnapshot(listOf(json("""{"channel":{"id":"c-1","name":"release","purpose":"Ship 1.7"},"events":[
                {"seq":1,"kind":"message","from":"person","text":"ship it","createdAt":1},
                {"seq":2,"kind":"result","from":"member","label":"Ana","text":"done","createdAt":2}],"hasMore":false}""")))
        }
        val screen = paparazzi.render { ChannelScreen(store, knownName = "release", desktopName = "Studio", onBack = {}) }
        val texts = screen.leaves.map { screen.text(it) }
        assertTrue(texts.toString(), texts.contains("ship it") && texts.contains("done") && texts.contains(screen.string("live_channel_read_only")))
        assertTrue(texts.toString(), texts.any { it == "Ana · ${screen.string("live_channel_kind_result")}" } && texts.contains(screen.string("live_channel_person")))
        assertFalse("read-only: no text field", (screen.leaves + screen.merged).any { it.config.contains(SemanticsProperties.EditableText) })
    }

    @Test
    fun aLongChannelNameHasBreakOpportunitiesButKeepsItsSpokenName() {
        val name = "android-release-acessibilidade/revisao_de.componentes"
        assertEquals(
            "android-\u200Brelease-\u200Bacessibilidade/\u200Brevisao_\u200Bde.\u200Bcomponentes",
            channelDisplayLabel(name),
        )
        assertEquals("equipe--", channelDisplayLabel("equipe--"))
        val store = ChannelLinesStore().apply {
            onSnapshot(listOf(json("""{"channel":{"id":"c-1","name":"$name","purpose":"Review"},"events":[]}""")))
        }
        val screen = paparazzi.render { ChannelScreen(store, knownName = name, desktopName = "Studio", onBack = {}) }
        assertTrue(screen.leaves.any { screen.text(it) == name })
        assertFalse(screen.leaves.any { screen.text(it).contains('\u200B') })
    }
}
