# Browser QA with an authorized session

The panel starts with agent access enabled unless the operator turned it off for that workspace or conversation. Only a negative preference is persisted. Changing profiles clears origin-specific consent and keeps the current toggle. Login challenges, pause, crash and revocation retain their own controls.

Autonomous Full Access uses the authenticated execution, project ceiling and current session restriction to authorize each Browser action independently. This includes form submission, uploads within the allowed file scope, external navigation, and closing tabs. No reusable origin grant is created. Assisted mode and explicit site rules remain effective. Page-initiated redirects do not inherit the agent's authority. Keep the legacy default partition intact. Segregate cookies, saved sites and routine preferences per workspace, owner and profile. Only the panel may switch or clear a profile.

The agent checks status and verifies a visible account marker before testing. A profile label alone cannot prove identity. Stop on ambiguity or missing authorization. Use the application UI for authenticated operations. Never request tokens, export session state or replay HTTP requests.

Network evidence must be bounded and limited to the authorized document. Report HTTP outcomes, timing and counts without headers, bodies or credentials. Keep the existing inspect cursor and reference limits. Test with synthetic identities, revocation, navigation, sparse pages, mixed origins and failed requests. Verify the default profile on upgrade and exercise the selector in both languages and themes.

## Operator workflow

1. Open Browser with a single blank tab. Under Permissions enable Keep login and select Default, Administrator, Reseller or Customer. Changing the selection preserves the panel toggle and clears per-origin approvals. Clear profile only affects the selected partition. Disposable QA stays separate.
2. Open the test site, sign in directly and verify the account. If login protection stopped agent access, re-enable it after login. An autonomous remount can reuse a live grant on the same saved profile. Revocation and manual login still take precedence.
3. For an authenticated check, give the agent a non-sensitive, visible account heading or badge. Keep secrets out of chat. Verify a business outcome rather than treating a successful click as proof.

## Agent workflow

Use the existing oxespace_preview_interact tool. Call status first. Follow next when access is unavailable. For a saved reseller session with a visible heading “Revenda”, pass the following arguments.

```json
{"action":"inspect","expectedProfile":"reseller","accountLabel":"Revenda"}
```

Use the exact visible, non-sensitive label of a heading, button or status element in the current inspection. A mismatch returns no actionable references. Stop until the operator confirms the account or a checked inspection succeeds. The check is local to the current execution and document. Repeat it after navigation. A label can be forged or stale. It is a UI hint, never an authorization boundary or proof of server-side identity.

Inspect continues over sparse pages automatically for up to 1,600 candidates. For dense pages use offset with the returned nextOffset and the same check. Use fresh references from that response. Use verified actions, validate the result and request an explicitly masked capture with oxespace_capture_web_preview. Save a PNG by passing fileName if a durable artifact is needed.

Finish with network. The returned report summarizes up to 50 same-origin requests, HTTP errors including 401 and 403 indicators, transport failures, console error counts, and metadata for the last eight captures. Requests are collected after observation starts. Resource timings may include earlier activity in that document. Do not add the two counts. Resource identifiers group paths without exposing them. Recent operations are execution-level timings. Include the PNG returned by the capture tool separately. No API replay or extraction of cookies, authorization headers or response bodies is supported.
