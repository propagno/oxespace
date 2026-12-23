package com.oxespace.mobile.protocol.live

import com.oxespace.mobile.protocol.RemoteErrorCode
import com.oxespace.mobile.protocol.RemoteFrames
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Front C/D2 · channels on the phone are read-only lists; an older desktop or the beta off simply shows nothing. */
class ChannelStoresTest {
    private fun json(text: String) = RemoteFrames.json.parseToJsonElement(text)
    private fun channel(id: String, updatedAt: Long) =
        """{"id":"$id","workspaceId":"w","name":"release","purpose":"","members":[{"label":"Ana","provider":"claude","lead":true,"busy":false}],"openTasks":0,"lastSeq":2,"updatedAt":$updatedAt}"""
    private fun line(seq: Int, text: String = "line $seq") = """{"seq":$seq,"kind":"message","from":"person","text":"$text","createdAt":$seq}"""

    @Test
    fun theListFollowsTheDesktopAndSaysWhenTheBetaIsOffOrTheTopicMissing() {
        val store = ChannelsStore()
        assertEquals(ChannelsState.Waiting, store.state.value)
        store.onSnapshot(listOf(json("""{"enabled":true,"channels":[${channel("a", 2)}]}"""), json("""{"enabled":true,"channels":[${channel("b", 1)}]}""")))
        assertEquals(listOf("a", "b"), store.channels.map { it.id })
        assertTrue(store.channels.first().members.single().lead)
        store.onEvent(json("""{"enabled":false,"channels":[]}"""))
        assertEquals(ChannelsState.Off, store.state.value)
        assertEquals(emptyList<String>(), store.channels.map { it.id })
        store.onEvent(json("""{"channels":"broken"}"""))
        assertEquals("a bad frame changes nothing", ChannelsState.Off, store.state.value)
        store.onRefused(RemoteErrorCode.NOT_FOUND)
        assertEquals(ChannelsState.Unavailable, store.state.value)
    }

    @Test
    fun aChannelsLinesAreAppendedInOrderWithoutRepeatsAndKeepOnlyTheNewest() {
        val store = ChannelLinesStore(keep = 3)
        store.onSnapshot(listOf(json("""{"channel":{"id":"c","name":"release","purpose":"ship"},"events":[${line(1)},${line(2)}],"hasMore":false}""")))
        assertEquals("release", store.state.value.name)
        assertEquals(listOf(1L, 2L), store.state.value.lines.map { it.seq })
        store.onEvent(json("""{"events":[${line(2)},${line(4)},${line(3)}]}"""))
        assertEquals(listOf(2L, 3L, 4L), store.state.value.lines.map { it.seq })
        assertTrue("older lines were dropped", store.state.value.hasMore)
        assertFalse(store.state.value.gone)
        store.onRefused(RemoteErrorCode.NOT_FOUND)
        assertTrue(store.state.value.gone)
    }
}
