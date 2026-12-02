#!/usr/bin/env bash
# verify-local.sh — reproduce Recall from a clean clone.
#
# What it does:
#   1. Checks prerequisites (forge, node, pnpm)
#   2. Installs Solidity libs (git submodules) + JS packages (pnpm)
#   3. Builds contracts + runs the Shanghai opcode scan
#   4. Runs unit tests (no network)
#   5. Runs fork tests against the real tUSD8 (needs network to the Aevum RPC)
#   6. Typechecks the TypeScript workspaces
#   7. Runs the end-to-end demo on a throwaway local anvil
#
# Usage: ./verify-local.sh [--skip-fork] [--skip-e2e]
# Exit code 0 = everything passed. Nothing here touches Aevum testnet state:
# fork tests only READ via --fork-url, and the E2E runs on a local anvil.
set -u
cd "$(dirname "$0")"

SKIP_FORK=0; SKIP_E2E=0
for arg in "$@"; do
  case "$arg" in
    --skip-fork) SKIP_FORK=1 ;;
    --skip-e2e)  SKIP_E2E=1 ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done

export PATH="$HOME/.foundry/bin:$HOME/.local/bin:$PATH"
FAIL=0
step() { printf '\n=== %s ===\n' "$1"; }
ok()   { printf 'PASS: %s\n' "$1"; }
bad()  { printf 'FAIL: %s\n' "$1"; FAIL=1; }

step "Prerequisites"
for tool in forge cast anvil node pnpm git; do
  if command -v "$tool" >/dev/null 2>&1; then ok "$tool found"; else bad "$tool missing"; fi
done
[ "$FAIL" = 1 ] && { echo "Install Foundry (foundryup), Node 22+ and pnpm, then re-run."; exit 1; }

step "Install dependencies"
git submodule update --init --recursive >/dev/null 2>&1 && ok "submodules" || bad "submodules"
# Some sandboxed environments refuse pnpm's chown step even when the install
# itself succeeded; fall back to a plain install, then to existing node_modules
# (the typecheck + test steps below are the real proof the install worked).
if pnpm install --frozen-lockfile >/dev/null 2>&1 || pnpm install >/dev/null 2>&1 || [ -d node_modules ]; then ok "pnpm install"; else bad "pnpm install"; fi

step "Build + Shanghai opcode scan"
if (cd contracts && forge build >/dev/null 2>&1); then ok "forge build"; else bad "forge build"; fi
if node tools/check-shanghai.mjs contracts/out >/dev/null 2>&1; then ok "Shanghai-safe"; else bad "Shanghai scan"; fi

step "Unit tests (no network)"
if (cd contracts && forge test --no-match-path 'test/fork/*' >/dev/null 2>&1); then ok "unit tests"; else bad "unit tests (run: make test)"; fi

if [ "$SKIP_FORK" = 0 ]; then
  step "Fork tests vs real tUSD8 (read-only)"
  if (cd contracts && forge test --match-path 'test/fork/*' --fork-url https://rpc-test.qday.info >/dev/null 2>&1); then ok "fork tests"; else bad "fork tests (network? run: make test-fork)"; fi
else
  echo "SKIP: fork tests (--skip-fork)"
fi

step "Typecheck"
if pnpm -r typecheck >/dev/null 2>&1; then ok "typecheck"; else bad "typecheck"; fi

if [ "$SKIP_E2E" = 0 ]; then
  step "End-to-end demo (local anvil)"
  anvil --hardfork shanghai --port 8545 --silent >/dev/null 2>&1 &
  ANVIL_PID=$!
  sleep 3
  if pnpm example recall-demo 2>&1 | grep -q "RECALL E2E: ALL PASS"; then ok "E2E demo"; else bad "E2E demo (run manually: make anvil + pnpm example recall-demo)"; fi
  kill "$ANVIL_PID" >/dev/null 2>&1 || true
else
  echo "SKIP: E2E demo (--skip-e2e)"
fi

printf '\n=== Summary ===\n'
if [ "$FAIL" = 0 ]; then echo "ALL CHECKS PASSED"; exit 0; else echo "SOME CHECKS FAILED (see above)"; exit 1; fi
