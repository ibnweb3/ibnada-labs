#!/bin/sh
# Entry point of one test run. The repo is mounted read-only at /src; it is
# copied to a writable folder and `just test` runs there, with no network.
set -u
JOB="$HOME/job"
rm -rf "$JOB" && mkdir -p "$JOB"
cp -a /src/. "$JOB/"
cd "$JOB"

# Aiken keeps fetched packages inside each project. A repo that pins the same
# dependency versions as the warmed template gets those packages copied in, so
# Aiken never needs the network. Other versions fail with a clear error.
if [ -f on-chain/aiken.toml ] && [ ! -d on-chain/build/packages ] && [ -d "$HOME/warm/on-chain/build/packages" ]; then
  mkdir -p on-chain/build
  cp -a "$HOME/warm/on-chain/build/packages" on-chain/build/packages
fi

if [ ! -f Justfile ] && [ ! -f justfile ]; then
  echo "LATTE: no Justfile at the repo root. Latte runs cardano-init projects (just test)."
  exit 3
fi

echo "LATTE: running just test"
just test
code=$?
echo "LATTE: just test exited with $code"
exit $code
