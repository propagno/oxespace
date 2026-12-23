package com.oxespace.mobile.protocol.live

import com.oxespace.mobile.protocol.RemoteChannel
import com.oxespace.mobile.protocol.RemoteChannelEvent
import com.oxespace.mobile.protocol.RemoteChannelEvents
import com.oxespace.mobile.protocol.RemoteChannelSnapshot
import com.oxespace.mobile.protocol.RemoteChannelsData
import com.oxespace.mobile.protocol.RemoteErrorCode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonElement

/**
 * Front C/D2 · The desktop's channels, read-only. [state] says whether there is anything to show: an older desktop
 * (no such topic) or one that refused reads as [ChannelsState.Unavailable]; the beta off on the desktop as [ChannelsState.Off].
 */
sealed interface ChannelsState {
    data object Waiting : ChannelsState
    data object Unavailable : ChannelsState
    data object Off : ChannelsState
    data class On(val channels: List<RemoteChannel>) : ChannelsState
}

class ChannelsStore : StreamListener {
    private val mutable = MutableStateFlow<ChannelsState>(ChannelsState.Waiting)
    val state: StateFlow<ChannelsState> = mutable.asStateFlow()

    /** What the Tasks tab lists: nothing unless the desktop serves channels with the beta on. */
    val channels: List<RemoteChannel> get() = (mutable.value as? ChannelsState.On)?.channels.orEmpty()

    override fun onSnapshot(pages: List<JsonElement>) {
        val decoded = pages.mapNotNull { decodeOrNull(RemoteChannelsData.serializer(), it) }
        if (decoded.isEmpty()) return
        mutable.value = if (decoded.any { !it.enabled }) ChannelsState.Off else ChannelsState.On(decoded.flatMap { it.channels }.distinctBy { it.id })
    }

    override fun onEvent(data: JsonElement) {
        val decoded = decodeOrNull(RemoteChannelsData.serializer(), data) ?: return
        mutable.value = if (!decoded.enabled) ChannelsState.Off else ChannelsState.On(decoded.channels)
    }

    override fun onRefused(code: RemoteErrorCode) {
        mutable.value = ChannelsState.Unavailable
    }
}

/** One channel's lines, oldest first, without repeats; at most [keep] of the newest. */
data class ChannelLines(
    val name: String? = null,
    val purpose: String = "",
    val lines: List<RemoteChannelEvent> = emptyList(),
    val hasMore: Boolean = false,
    /** The channel is gone, archived or no longer served: the screen says so instead of waiting. */
    val gone: Boolean = false,
)

class ChannelLinesStore(private val keep: Int = 500) : StreamListener {
    private val mutable = MutableStateFlow(ChannelLines())
    val state: StateFlow<ChannelLines> = mutable.asStateFlow()

    override fun onSnapshot(pages: List<JsonElement>) {
        val snapshot = pages.firstNotNullOfOrNull { decodeOrNull(RemoteChannelSnapshot.serializer(), it) } ?: return
        mutable.value = ChannelLines(snapshot.channel.name, snapshot.channel.purpose, snapshot.events.sortedBy { it.seq }.distinctBy { it.seq }.takeLast(keep), snapshot.hasMore)
    }

    override fun onEvent(data: JsonElement) {
        val change = decodeOrNull(RemoteChannelEvents.serializer(), data) ?: return
        val current = mutable.value
        val merged = (current.lines + change.events).distinctBy { it.seq }.sortedBy { it.seq }
        mutable.value = current.copy(lines = merged.takeLast(keep), hasMore = current.hasMore || merged.size > keep)
    }

    override fun onRefused(code: RemoteErrorCode) {
        mutable.value = mutable.value.copy(gone = true)
    }
}
