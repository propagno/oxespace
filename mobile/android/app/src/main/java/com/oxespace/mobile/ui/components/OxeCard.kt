package com.oxespace.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import com.oxespace.mobile.ui.theme.Oxe
import com.oxespace.mobile.ui.theme.MobileLayout
import com.oxespace.mobile.ui.theme.OxeSpace

/** Read-only group. Only the controls inside it own focus and click actions. */
@Composable
fun OxeCard(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = Oxe.colors
    val shape = MobileLayout.group
    Column(
        modifier.fillMaxWidth()
            .clip(shape)
            .background(c.surfaceRaised)
            .padding(horizontal = MobileLayout.gutter, vertical = MobileLayout.gutter),
        verticalArrangement = Arrangement.spacedBy(OxeSpace.space3),
        content = content,
    )
}
