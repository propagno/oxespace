#!/usr/bin/env bash
# Run inside mobile/android on the emulator runner. Retry only Maven Central
# throttling while resolving the UTP classpath, before any Gradle task starts.
set -euo pipefail
# An API 37+ emulator can report boot completion in Direct Boot, then restart
# system_server. Wait for the active user to be unlocked and package service
# to stay up. Never dismiss a credential screen or retry a failing test.
wait_for_android_user() {
  local user state server previous="" stable=0 deadline=$((SECONDS + 240))
  while (( SECONDS < deadline )); do
    user=$(adb shell am get-current-user 2>/dev/null | tr -d '\r' || true)
    state=""
    if [[ "$user" =~ ^[0-9]+$ ]]; then
      state=$(adb shell am get-started-user-state "$user" 2>/dev/null | tr -d '\r' || true)
    fi
    server=$(adb shell pidof system_server 2>/dev/null | tr -d '\r' || true)
    if [[ "$state" == RUNNING_UNLOCKED && "$server" =~ ^[0-9]+$ ]] &&
       adb shell pm path android 2>/dev/null | grep -q '^package:'; then
      if [[ "$previous" == "$server:$user" ]]; then stable=$((stable + 1)); else stable=1; fi
      previous="$server:$user"
      if (( stable >= 3 )); then
        echo "Emulator user unlocked and package service ready"
        return 0
      fi
    else
      stable=0
      previous=""
    fi
    echo "Waiting for Android services (user state: ${state:-unavailable}, stable samples: $stable)"
    sleep 5
  done
  # Pre-install diagnostics only. No application logs or full crash dumps.
  adb shell df -h /data || true
  adb logcat -b crash -d -v brief 2>/dev/null |
    grep -E 'FATAL EXCEPTION IN SYSTEM PROCESS|(Caused by: |: )(java|android)\.[A-Za-z.]+(Error|Exception):|Fatal signal|Abort message:|Cmdline: /system/' |
    tail -22 | cut -c 1-220 || true
  echo "::error::Emulator user or package service did not become ready. No tests started."
  return 1
}

sdk=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
if [[ ! "$sdk" =~ ^[0-9]+$ ]]; then
  echo "::error::Cannot determine the emulator API level."
  exit 1
fi
if (( sdk >= 37 )); then wait_for_android_user; fi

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
