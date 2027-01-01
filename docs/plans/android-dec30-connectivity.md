# Android 1.6.31 follow-up

## Scope and acceptance

Make installed navigation match the preview, keep history readable during a network drop, and preserve the two endpoints of a phone paired on the LAN and configured with a VPN address. Confirm the connection notice fits and opens setup. Check the VPN to Wi-Fi return with the same pin and device key. Keep cellular without VPN offline. No release, public listener, cloud service or credential change.

## Decision 1 — Common navigation

Choose conversation-first at the activity boundary in both build types. Keep requests reachable from the header and drawer. Retain existing secure windows, notification checks and debug-only capture controls. Exercise both themes, small screens and enlarged text with synthetic content.

## Decision 2 — Network state

Treat known VPN addresses as explicit alternatives to LAN. Prefer the LAN when available and the VPN address on cellular with VPN consent and active transport. Preserve both when either answers. Validate each dial through the existing host gate and TLS pin. Show the address type that actually authenticated. On loss, keep history, suppress live activity after the reconnect grace period and make the full warning actionable. A phone without an active VPN has no route on cellular.

## Limits

Switching an existing pair requires the VPN IP from the same computer. A VPN provider and membership of both devices are external prerequisites. No relay is part of this change. Real mobile reception and the Windows network profile require an authorized physical-device check.

## Decision 3 — Scan by conversation

The review at 390 dp showed repeated provider tiles, status spinners and relative dates competing with the titles. Use Inter, the selected Sergipe palette and one column. Separate active work from recent conversations. Retain approval, failure and interruption text per row. Group only live data. Keep a stable ID per conversation across updates. Search only displayed titles, providers and workspaces in memory. Keep an independent list position and discard the query with the host navigation state. No new command, index, analytics or saved query.

## Decision 4 — Compose and read

Keep one BasicTextField across draft changes to retain selection and IME state. Share a surface with shortcuts and actions. Expand the draft above the action row in portrait and reserve horizontal space in landscape. Keep the stop and send actions independent and preserve command acknowledgements. Move Copy to the author line on completed answers, with the same 48 dp touch target. Use existing disclosure for full titles, grouped steps and command details.

## Decision 5 — Action hierarchy

Give the agent title priority. Keep explicit review and mark-seen labels. Put the navigation destination beside the metadata and expose it as a TalkBack click label. Instrumented run 52761744177 caught the loss of a visible destination on a stale request. Present mobile data setup in reading order with a live region for VPN detection. Detection alone does not imply reachability or authentication.

## Design review plan

Apply Impeccable native hierarchy, interaction and readability checks with UI UX Pro Max messaging and Compose guidance. Preserve product typography, icons and palette. Verify the list, search, return, send, rejection, drawer, settings and keyboard with synthetic content in CI. Review both themes, 320–430 dp, landscape and 200% text. Compare Paparazzi deltas to the approved baseline. Keep recordings separate until design approval. The emulator cannot prove physical device reachability.
