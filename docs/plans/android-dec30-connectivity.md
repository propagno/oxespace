# Android 1.6.31 follow-up

## Scope and acceptance

Make installed navigation match the preview, keep history readable during a network drop, and preserve the two endpoints of a phone paired on the LAN and configured with a VPN address. Confirm the connection notice fits and opens setup. Check the VPN to Wi-Fi return with the same pin and device key. Keep cellular without VPN offline. No release, public listener, cloud service or credential change.

## Decision 1 — Common navigation

Choose conversation-first at the activity boundary in both build types. Keep requests reachable from the header and drawer. Retain existing secure windows, notification checks and debug-only capture controls. Exercise both themes, small screens and enlarged text with synthetic content.

## Decision 2 — Network state

Treat known VPN addresses as explicit alternatives to LAN. Prefer the LAN when available and the VPN address on cellular with VPN consent and active transport. Preserve both when either answers. Validate each dial through the existing host gate and TLS pin. Show the address type that actually authenticated. On loss, keep history, suppress live activity after the reconnect grace period and make the full warning actionable. A phone without an active VPN has no route on cellular.

## Limits

Switching an existing pair requires the VPN IP from the same computer. A VPN provider and membership of both devices are external prerequisites. No relay is part of this change. Real mobile reception and the Windows network profile require an authorized physical-device check.
