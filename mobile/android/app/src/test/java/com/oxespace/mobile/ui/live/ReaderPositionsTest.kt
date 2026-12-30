package com.oxespace.mobile.ui.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReaderPositionsTest {
    @Test
    fun memoryIsBoundedAndTheLatestActionClearsOnlyTheCurrentConversation() {
        val positions = ReaderPositions()
        repeat(12) { positions.leave("c$it", "prompt:$it", it) }
        positions.leave("c0", "answer:last", 52)
        positions.leave("c12", "prompt:12", 9)
        assertNull(positions.get("c1"))
        assertEquals(52, positions.get("c0")?.offset)
        positions.leave("c0", null, 0)
        assertNull(positions.get("c0"))
        assertEquals("prompt:12", positions.get("c12")?.key)
        assertNull(ReaderPositions().get("c12"))
    }
}
