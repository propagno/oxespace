# Android recording rehearsal

For a controlled usability study with a disposable project and synthetic conversations, use the isolated QA debug package. It has a different Android UID, app data, key store and pairing. It does not anonymize a real desktop. Never use a production workspace. The official app retains its normal capture policy.

## Build and verify in CI

Dispatch android.yml with run_emulator and capture_qa set to true for the isolated package. This sets the Gradle project property `-PoxespaceCaptureQa=true` in the instrumented job. Normal runs only upload test reports. For this rehearsal, a maintainer dispatch on ci/android-qa-2f5ce3d5f with the pinned public certificate also seals the verified debug APK for one recipient. Only encrypted delivery is retained for one day. Keep this temporary delivery workflow out of the release branch. The build uses the existing debug toolchain. Check package `com.oxespace.mobile.qa` and the launcher label OXESpace QA. Do not publish this APK as a release or use the production signing key. Check the standard and minified builds separately without the property. Run SecureAndLanguageOnDeviceTest for both debug configurations and keep the minified ReleaseSmokeTest capture check.

## Record on a physical phone

1. Install only an approved QA artifact beside the official app. Do not remove the signed app. Pair QA normally with a test desktop before starting. The desktop counts this installation as a separate phone.
2. Enable Do Not Disturb, connect one authorized test phone by USB and run `./scripts/android/record-qa.ps1` in PowerShell. Confirm the prompt. The helper restarts only QA. The debug-only capture extra lasts until the QA process stops. No video is collected by the script.
3. Use Android's own screen recorder, selecting only OXESpace QA where supported. Leave audio off unless necessary. Check the requests tab, a synthetic conversation and a read-only test terminal. The scanner and verification code must remain protected in QA. The operating system may also blank biometric prompts.
4. Stop the system recording first. Press Enter in PowerShell to stop the QA process. If the window or USB connection was lost, force stop OXESpace QA from system settings or reconnect and run `./scripts/android/record-qa.ps1 -Action Stop`. Removing the app from Recents alone may leave its foreground service alive.
5. Open QA normally and confirm protected screens are blank in captures again. Remove the test pairing on the desktop and disable USB debugging when done. Review and trim the clip before sharing.

Record the build, Android version, screen size, text scale, timestamp of the issue, action, expected result and actual result. Exclude private conversations, keys, notifications and addresses.
