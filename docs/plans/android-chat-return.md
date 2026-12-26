# ADR — Returning from a conversation on Android

A detail replaces the connected home in Compose. The previous local tab selection disappeared on disposal, so both Back actions recreated Requests.

Keep the selected tab and the conversation list position in the connected parent. Use stable conversation IDs for row moves. A fresh home still opens Requests. This avoids retaining dialogs, approval state or a second copy of live content. Switching to a detail from Agents still returns to Agents.

The working glyph used a fixed angle. Rotate only its existing arc at the theme spin duration, reading animation state during drawing. Reduced motion keeps the original arc still. The row label, touch targets, geometry and security flags stay unchanged.

Verify with ChatReturnOnDeviceTest, existing home and secure-screen tests, and unchanged Paparazzi baselines. On a phone, open a conversation after scrolling and return once by each Back action. Check that the working ring stops on approval and with animations disabled.
