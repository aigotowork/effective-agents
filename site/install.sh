#!/bin/sh
# Effective Agents — One-line installer for OpenCode V2
# Usage:
#   curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh
#   curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --project
#   curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --uninstall
set -eu

REPO="aigotowork/effective-agents"
REF="${EFFECTIVE_AGENTS_REF:-main}"
TARBALL_URL="https://codeload.github.com/${REPO}/tar.gz/${REF}"

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf "[effective-agents] Error: required command '%s' not found.\n" "$1" >&2
    exit 1
  fi
}

need_cmd curl
need_cmd tar
need_cmd node

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  printf "[effective-agents] Error: Node.js >= 20 is required (found %s).\n" "$(node -v)" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t effective-agents)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

printf "\n  EFFECTIVE AGENTS · OPENCODE V2 INSTALLER\n"
printf "  ────────────────────────────────────────\n"
printf "  Fetching %s (%s)...\n" "$REPO" "$REF"

curl -fsSL "$TARBALL_URL" | tar -xz -C "$TMP_DIR" --strip-components=1

node "$TMP_DIR/installer/install.mjs" "$@"

case " $* " in
  *" --uninstall "*|*" --dry-run "*|*" --help "*|*" -h "*) ;;
  *) printf "\n  Next: open an OpenCode session and run /effective-agents status\n" ;;
esac
printf "  Docs: https://effective-agents.aigotowork.work/docs/\n\n"
