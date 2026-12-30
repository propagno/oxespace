package com.oxespace.mobile.ui.live

/** Bound to the active desktop composition. Never stores text, commands or credentials. */
class ReaderPositions {
    internal data class Anchor(val key: String, val offset: Int)
    private val saved = linkedMapOf<String, Anchor>()

    internal fun leave(thread: String, key: String?, offset: Int) {
        saved.remove(thread)
        if (key == null) return
        saved[thread] = Anchor(key, offset)
        if (saved.size > 12) saved.remove(saved.keys.first())
    }

    internal fun get(thread: String): Anchor? = saved[thread]
}
