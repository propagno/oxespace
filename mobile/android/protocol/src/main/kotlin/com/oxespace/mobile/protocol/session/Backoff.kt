package com.oxespace.mobile.protocol.session

import kotlin.random.Random

/**
 * Waits between reconnection attempts: doubling from [baseMs] up to [maxMs], each drawn at random between half the
 * step and the whole step, so many phones that lost the same desktop don't knock on its door at the same instant.
 * Front D4: after [slowAfter] attempts (a desktop asleep or off, a phone away on its VPN) the waits keep doubling up
 * to [slowMaxMs], so a long outage costs little battery and data. A network change, the app coming back to the
 * foreground or the person's "Try again" still connect at once and start over.
 */
class Backoff(
    private val baseMs: Long = 1_000,
    private val maxMs: Long = 60_000,
    private val random: Random = Random.Default,
    private val slowAfter: Int = 10,
    private val slowMaxMs: Long = 300_000,
) {
    init {
        require(baseMs > 0 && maxMs >= baseMs && slowMaxMs >= maxMs && slowAfter >= 1)
    }

    /** The wait before attempt [attempt] (1 for the first retry). */
    fun delayMs(attempt: Int): Long {
        val step = when {
            attempt <= 1 -> baseMs
            attempt <= slowAfter -> (baseMs shl (attempt - 1).coerceAtMost(30)).coerceIn(baseMs, maxMs)
            else -> (maxMs shl (attempt - slowAfter).coerceAtMost(30)).coerceIn(maxMs, slowMaxMs)
        }
        return step / 2 + random.nextLong(step - step / 2 + 1)
    }
}
