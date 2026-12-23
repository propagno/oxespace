package com.oxespace.mobile.ui

import com.oxespace.mobile.R
import com.oxespace.mobile.agents.AgentRequest
import com.oxespace.mobile.agents.AgentRow
import com.oxespace.mobile.agents.agentAction
import com.oxespace.mobile.agents.tapTarget
import com.oxespace.mobile.ui.live.hasEnded
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ActivityPresentationTest {
    @Test
    fun endedCountsOutcomesWithoutAssumingAnUnknownStateIsFinal() {
        val states = listOf("exited", "failed", "killed", "running", "pending", "future")
        assertEquals(listOf("exited", "failed", "killed"), states.filter(::hasEnded))
    }

    @Test
    fun theActionMatchesTheAvailableTarget() {
        val row = AgentRow("thread", "t-1", "needs-you", "claude", "Build", 1, 1,
            AgentRequest("r-1", "Review", null, answerable = true))
        fun label(agent: AgentRow, available: Boolean = true) =
            agentAction(agent, tapTarget(agent), hasRequest = { available }, hasPane = { available })
        assertEquals(R.string.live_agent_review, label(row))
        assertEquals(R.string.live_agent_open_chat, label(row, available = false))
        assertEquals(R.string.live_agent_open_chat, label(row.copy(request = row.request?.copy(answerable = false))))
        val pane = row.copy(kind = "pane", state = "working", request = null)
        assertEquals(R.string.live_agent_open_terminal, label(pane))
        assertNull(label(pane, available = false))
        val delegated = pane.copy(kind = "delegation")
        assertNull(label(delegated))
        assertEquals(R.string.live_agent_mark_seen, label(delegated.copy(state = "finished")))
    }
}
