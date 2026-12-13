# OXESpace project decisions

@propagno is the sole maintainer, merge authority, security contact and release operator. CODEOWNERS requests review. It does not transfer authority. No secondary release operator, substitute account or shared credential is authorized.

Small fixes and documentation may start with a PR. Use a public issue for feature proposals and [private reporting](../SECURITY.md) for sensitive cases. Propose contract, migration, compatibility, threat model and tests before changing protocol, persistence, terminal trust, new providers, permissions, design primitives or release infrastructure. For breaking decisions record alternatives, rationale, affected versions, transition and tests under docs/plans. A maintainer decision may be reconsidered with new evidence on the same thread.

Every week review unassigned bugs, duplicate reports, stalled PRs, regressions, dependency alerts and release holds. Label a good first issue only with a scoped task and a way to reproduce acceptance. Review agents and human authors against the same criteria. Keep PR artifacts free of private projects, identifiers and credentials.

## Sole-owner recovery

If access is lost, freeze releases. The owner recovers the original account via previously verified recovery methods. Keep recovery codes and encrypted backups of signing material in separate offline locations. Never put them in Git, build logs or issues. Quarterly, in a disposable repository with synthetic keys, check access recovery, compare policy exports, rebuild from a known tag, restore a copy of the latest supported database and simulate key rotation. Recheck actions, environments, branch/tag policies, signatures and all published digests before resuming. No fallback to another account or self-appointed operator.

During a suspected compromise stop promotion, revoke affected credentials, preserve run IDs and digests, issue an advisory from the recovered account and publish a higher verified version. An invalidated trust root requires an independently verified manual reinstall. Do not count on retracting already downloaded files. No forced database downgrade.
