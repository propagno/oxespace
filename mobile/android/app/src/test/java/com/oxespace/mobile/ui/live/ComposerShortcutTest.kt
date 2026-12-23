package com.oxespace.mobile.ui.live

import org.junit.Assert.assertEquals
import org.junit.Test

class ComposerShortcutTest {
    @Test
    fun eachChoicePrefixesTheDraftAndLeavesRoomForInput() {
        val shortcuts = listOf("/plan", "/status", "/compact")
        assertEquals(shortcuts, ComposerShortcut.entries.map { it.prefix })
        ComposerShortcut.entries.zip(shortcuts).forEach { (command, prefix) ->
            assertEquals("$prefix ", command.insertInto(""))
            assertEquals("$prefix one\n  two  ", command.insertInto("  one\n  two  "))
        }
    }
}
