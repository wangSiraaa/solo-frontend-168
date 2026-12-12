#!/usr/bin/env bash
# Provision a headless Chromium for `npm run test:e2e` on a bare Debian 12
# arm64 host that lacks the browser's shared libraries and has no root.
#
# It downloads Playwright's chrome-headless-shell build, plus the handful of
# Debian .debs the binary links against, and extracts everything to user space.
# The e2e test auto-detects the resulting paths (see resolveBrowser()).
#
# Usage: bash scripts/setup-browser.sh
set -euo pipefail

CACHE="${HOME}/.cache/ms-playwright"
SHELL_DIR="${CACHE}/chromium_headless_shell-1259"
SHELL_BIN="chrome-headless-shell-linux-arm64/chrome-headless-shell"
SHELL_ZIP="/tmp/chrome-headless-shell.zip"
LIB_ROOT="/tmp/deblibs/root"
DEB_DIR="/tmp/deblibs/debs"

mkdir -p "${DEB_DIR}" "${LIB_ROOT}"

# 1. Headless shell binary (resumable download).
if [ ! -s "${SHELL_DIR}/${SHELL_BIN}" ]; then
  echo "Downloading chrome-headless-shell..."
  for i in $(seq 1 30); do
    curl -sS -L --http1.1 -C - -o "${SHELL_ZIP}" \
      "https://storage.googleapis.com/chrome-for-testing-public/160.0.8195.19/linux-arm64/chrome-headless-shell-linux-arm64.zip" || true
    sz=$(stat -c%s "${SHELL_ZIP}" 2>/dev/null || echo 0)
    [ "${sz}" -ge 134384021 ] && break
    echo "  retry $i (size=${sz})"
  done
  rm -rf /tmp/hs-extract && mkdir -p /tmp/hs-extract
  unzip -q "${SHELL_ZIP}" -d /tmp/hs-extract
  mkdir -p "${SHELL_DIR}"
  cp -r /tmp/hs-extract/chrome-headless-shell-linux-arm64 "${SHELL_DIR}/"
  touch "${SHELL_DIR}/INSTALLATION_COMPLETE"
  chmod +x "${SHELL_DIR}/${SHELL_BIN}"
fi

# 2. Shared libraries the shell needs (Debian bookworm arm64).
declare -A DEBS=(
  [libasound2]="pool/main/a/alsa-lib/libasound2_1.2.8-1+b1_arm64.deb"
  [libatk-bridge2.0-0]="pool/main/a/at-spi2-core/libatk-bridge2.0-0_2.46.0-5_arm64.deb"
  [libatk1.0-0]="pool/main/a/at-spi2-core/libatk1.0-0_2.46.0-5_arm64.deb"
  [libatspi2.0-0]="pool/main/a/at-spi2-core/libatspi2.0-0_2.46.0-5_arm64.deb"
  [libcups2]="pool/main/c/cups/libcups2_2.4.2-3+deb12u9_arm64.deb"
  [libdbus-1-3]="pool/main/d/dbus/libdbus-1-3_1.14.10-1~deb12u1_arm64.deb"
  [libdrm2]="pool/main/libd/libdrm/libdrm2_2.4.114-1+b1_arm64.deb"
  [libgbm1]="pool/main/m/mesa/libgbm1_22.3.6-1+deb12u2_arm64.deb"
  [libnspr4]="pool/main/n/nspr/libnspr4_4.35-1_arm64.deb"
  [libnss3]="pool/main/n/nss/libnss3_3.87.1-1+deb12u2_arm64.deb"
  [libpango-1.0-0]="pool/main/p/pango1.0/libpango-1.0-0_1.50.12+ds-1_arm64.deb"
  [libpangocairo-1.0-0]="pool/main/p/pango1.0/libpangocairo-1.0-0_1.50.12+ds-1_arm64.deb"
  [libx11-xcb1]="pool/main/libx/libx11/libx11-xcb1_1.8.4-2+deb12u2_arm64.deb"
  [libxcb-dri3-0]="pool/main/libx/libxcb/libxcb-dri3-0_1.15-1_arm64.deb"
  [libxcomposite1]="pool/main/libx/libxcomposite/libxcomposite1_0.4.5-1_arm64.deb"
  [libxdamage1]="pool/main/libx/libxdamage/libxdamage1_1.1.6-1_arm64.deb"
  [libxfixes3]="pool/main/libx/libxfixes/libxfixes3_6.0.0-2_arm64.deb"
  [libxkbcommon0]="pool/main/libx/libxkbcommon/libxkbcommon0_1.5.0-1_arm64.deb"
  [libxrandr2]="pool/main/libx/libxrandr/libxrandr2_1.5.2-2+b1_arm64.deb"
  [libxshmfence1]="pool/main/libx/libxshmfence/libxshmfence1_1.3-1_arm64.deb"
  [libwayland-server0]="pool/main/w/wayland/libwayland-server0_1.21.0-1_arm64.deb"
  [libwayland-client0]="pool/main/w/wayland/libwayland-client0_1.21.0-1_arm64.deb"
  [libxi6]="pool/main/libx/libxi/libxi6_1.8-1+b1_arm64.deb"
  [libxrender1]="pool/main/libx/libxrender/libxrender1_0.9.10-1.1_arm64.deb"
  [libxext6]="pool/main/libx/libxext/libxext6_1.3.4-1+b1_arm64.deb"
  [libsm6]="pool/main/libs/libsm/libsm6_1.2.3-1_arm64.deb"
  [libice6]="pool/main/libi/libice/libice6_1.0.10-1_arm64.deb"
  [libxtst6]="pool/main/libx/libxtst/libxtst6_1.2.3-1.1_arm64.deb"
  [libxkbcommon-x11-0]="pool/main/libx/libxkbcommon/libxkbcommon-x11-0_1.5.0-1_arm64.deb"
  [libegl1]="pool/main/libg/libglvnd/libegl1_1.6.0-1_arm64.deb"
  [libgl1]="pool/main/libg/libglvnd/libgl1_1.6.0-1_arm64.deb"
)

for name in "${!DEBS[@]}"; do
  out="${DEB_DIR}/${name}.deb"
  if [ ! -s "${out}" ]; then
    curl -sS -L --http1.1 -o "${out}" "https://deb.debian.org/debian/${DEBS[$name]}"
  fi
  dpkg-deb -x "${out}" "${LIB_ROOT}" 2>/dev/null || true
done

echo
echo "Headless shell: ${SHELL_DIR}/${SHELL_BIN}"
echo "Library prefix: ${LIB_ROOT}"
echo "Try: LD_LIBRARY_PATH=${LIB_ROOT}/usr/lib/aarch64-linux-gnu ${SHELL_DIR}/${SHELL_BIN} --version"
echo "Then: npm run test:e2e"
