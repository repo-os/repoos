#!/usr/bin/env bash
set -euo pipefail

platform="${1:?usage: trust-test-fixture-ca.sh android|ios <certificate.pem> [device-id]}"
certificate="${2:?usage: trust-test-fixture-ca.sh android|ios <certificate.pem> [device-id]}"
device_id="${3:-}"
test -s "$certificate"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/repoos-mobile-ca.XXXXXX")"
tmp_certificate="$tmp_dir/ca.der"
trap 'rm -rf "$tmp_dir"' EXIT
openssl x509 -in "$certificate" -outform DER -out "$tmp_certificate"

if [[ "$platform" == "android" ]]; then
  adb_args=()
  if [[ -n "$device_id" ]]; then adb_args=(-s "$device_id"); fi
  adb "${adb_args[@]}" root
  adb "${adb_args[@]}" remount || { echo "Android system image must support adb remount (use a writable, rootable emulator image)." >&2; exit 1; }
  hash="$(openssl x509 -in "$certificate" -subject_hash_old -noout)"
  adb "${adb_args[@]}" push "$tmp_certificate" "/system/etc/security/cacerts/${hash}.0"
  adb "${adb_args[@]}" shell chmod 0644 "/system/etc/security/cacerts/${hash}.0"
  adb "${adb_args[@]}" reboot
  adb "${adb_args[@]}" wait-for-device
  booted=0
  for attempt in $(seq 1 120); do
    if [[ "$(adb "${adb_args[@]}" shell getprop sys.boot_completed | tr -d "\r")" == "1" ]]; then booted=1; break; fi
    sleep 1
  done
  if [[ "$booted" != 1 ]]; then echo "Android emulator did not finish booting" >&2; exit 1; fi
  adb "${adb_args[@]}" reverse tcp:9443 tcp:9443
elif [[ "$platform" == "ios" ]]; then
  if [[ -n "$device_id" ]]; then
    xcrun simctl keychain "$device_id" add-root-cert "$tmp_certificate"
  else
    xcrun simctl keychain booted add-root-cert "$tmp_certificate"
  fi
else
  echo "Unsupported platform: $platform" >&2
  exit 2
fi
