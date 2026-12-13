## What and why

<!-- One or two sentences: the problem and the change. Link the issue: Fixes #123 -->

<!-- Jira (OXE-277): "Fecha OXE-N" when this PR delivers the whole card, "Parte de OXE-N" when it is one piece of it.
     Only a "Fecha" moves the card to Na main on merge; a key with neither word leaves the card where it is. -->
<!-- Optional internal reference. External PRs can simply use Fixes #123. -->

<!-- Identify affected contracts, user impact, evidence, risks and recovery. -->

## How it was checked

- [ ] `npm run typecheck` and `npm run lint`
- [ ] `npm run test:electron`
- [ ] `npm run test:e2e` (for UI or main-process changes)
- [ ] Tried it in the app (Windows / Linux)

## Notes for the reviewer

<!-- UI changes only. Follow docs/audits/visual-ux/AI_UI_IMPLEMENTATION_CONTRACT.md.
     List reused components and semantic tokens, any new primitive and why it is needed,
     applicable rule and scenario IDs, accessibility results, and before/after images
     per affected theme and platform. Include unverified states, rollback and exception owner/expiry. -->

<!-- Screenshots or a short recording for visual changes. Migrations, IPC changes and new permissions should be called out. -->

## Checklist

- [ ] I reviewed the complete patch, have the right to contribute it and can reproduce the evidence, including any AI-assisted changes

- [ ] No credentials, tokens or private paths in code, logs or fixtures
- [ ] IPC inputs validated in the main process (if IPC changed)
- [ ] Design tokens used instead of literal sizes, radii and colours (if UI changed)
- [ ] Docs or release notes updated when behaviour changed
