package com.oxespace.mobile.ui.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.oxespace.mobile.R
import com.oxespace.mobile.protocol.RemoteDelegation
import com.oxespace.mobile.protocol.RemoteJob
import com.oxespace.mobile.protocol.displaySafe
import com.oxespace.mobile.protocol.showHidden
import com.oxespace.mobile.ui.components.OxeCard
import com.oxespace.mobile.ui.components.OxeProgress
import com.oxespace.mobile.ui.components.OxeStatusPill
import com.oxespace.mobile.ui.components.StatusTone
import com.oxespace.mobile.ui.icons.OxeIcons
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.OxeCodeStyle
import com.oxespace.mobile.ui.theme.OxeSpace

/** C5 supplies lifecycle states, not percent complete. Failed and killed processes have also ended. */
internal fun hasEnded(status: String): Boolean = when (status) {
    "exited", "failed", "killed" -> true
    else -> false
}

@Composable
internal fun JobSummary(jobs: List<RemoteJob>) {
    if (jobs.isEmpty()) return
    val ended = jobs.count { hasEnded(it.status) }
    OxeCard(Modifier.padding(vertical = OxeSpace.space1)) {
        Text(
            stringResource(R.string.live_jobs),
            style = MaterialTheme.typography.titleLarge,
            color = Oxe.colors.textPrimary,
            modifier = Modifier.semantics { heading() },
        )
        OxeProgress(
            label = stringResource(R.string.live_jobs_ended, ended.toString(), jobs.size.toString()),
            fraction = ended.toFloat() / jobs.size,
        )
    }
}

@Composable
internal fun JobCard(job: RemoteJob) {
    val icon = when (job.status) {
        "failed" -> OxeIcons.Danger
        "killed" -> OxeIcons.Stop
        "exited" -> if (job.exitCode == null || job.exitCode == 0L) OxeIcons.CheckCircle else OxeIcons.Warning
        "pending", "running" -> OxeIcons.Clock
        else -> OxeIcons.Info
    }
    OxeCard {
        Text(displaySafe(job.label, 512), style = MaterialTheme.typography.titleMedium, color = Oxe.colors.textPrimary)
        val code = job.exitCode
        val exit = if (code != null && job.status != "running") stringResource(R.string.live_exit_code, code.toString()) else null
        val status = listOfNotNull(displaySafe(jobStatusLabel(job.status), 80), exit).joinToString(" · ")
        val failed = job.status == "failed" || (job.status == "exited" && code != null && code != 0L)
        OxeStatusPill(status, icon, tone = if (failed) StatusTone.Failure else StatusTone.Neutral)
    }
}

@Composable
internal fun DelegationCard(delegation: RemoteDelegation) {
    val icon = when (delegation.state) {
        "failed" -> OxeIcons.Danger
        "blocked", "review" -> OxeIcons.Warning
        "interrupted", "cancelled" -> OxeIcons.Stop
        "approved" -> OxeIcons.CheckCircle
        "preparing", "starting", "accepted" -> OxeIcons.Clock
        else -> OxeIcons.Info
    }
    OxeCard {
        Text(displaySafe(delegation.objective, 2048), style = MaterialTheme.typography.titleMedium, color = Oxe.colors.textPrimary)
        Column(verticalArrangement = Arrangement.spacedBy(OxeSpace.space2)) {
            val tone = when (delegation.state) {
                "failed" -> StatusTone.Failure
                "blocked", "review" -> StatusTone.Warning
                else -> StatusTone.Neutral
            }
            OxeStatusPill(stringResource(delegationStateLabel(delegation.state)), icon, tone = tone)
            delegation.branch?.takeIf { it.isNotBlank() }?.let {
                Text(displaySafe(showHidden(it), 256), style = OxeCodeStyle, color = Oxe.colors.textSecondary)
            }
            delegation.error?.takeIf { it.isNotBlank() }?.let {
                Text(displaySafe(it, 1024), style = MaterialTheme.typography.bodyMedium, color = Oxe.colors.intentDangerFg)
            }
        }
    }
}
