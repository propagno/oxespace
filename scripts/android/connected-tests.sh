#!/usr/bin/env bash
# Run inside mobile/android on the emulator runner. Retry only Maven Central
# throttling while resolving the UTP classpath, before any Gradle task starts.
set -euo pipefail
log=$(mktemp)
trap 'rm -f -- "$log"' EXIT
for delay in 20 60 0; do
  if ./gradlew --no-daemon --console=plain connectedDebugAndroidTest 2>&1 | tee "$log"; then
    exit 0
  else
    status=$?
  fi
  if (( delay == 0 )) || grep -q '^> Task ' "$log" ||
     ! grep -Fq "Could not resolve all files for configuration ':app:unified-test-platform-gradle-work-action'" "$log" ||
     ! grep -Eq 'Could not GET .https://repo\.maven\.apache\.org/maven2/.*Received status code 429' "$log"; then
    exit "$status"
  fi
  echo "::warning::Maven Central rate limited the Android test runner. Retrying in $delay seconds."
  sleep "$delay"
done
