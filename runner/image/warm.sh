#!/bin/sh
# Build-time only (network on): fill every cache a test run will need.
set -eu
WARM="$HOME/warm"
# cardano-init makes a first commit; give git an identity inside the image.
git config --global user.name "latte-runner"
git config --global user.email "runner@latte.invalid"

echo "=== warm: fresh cardano-init project"
cd "$HOME"
npx -y cardano-init@0.6.1 --name warm --contracts-library --devnet yaci
cd "$WARM"
# Aiken fetches stdlib + contracts-library; npm installs the off-chain deps.
just build
(cd off-chain && npm test)

# Extra lockfiles (runner/image/locks/*/package-lock.json): fill the npm cache
# with their exact versions too, so repos with those locks install offline.
for lock in /opt/latte/locks/*/package-lock.json; do
  [ -f "$lock" ] || continue
  d="$(mktemp -d)"
  cp "$(dirname "$lock")/package.json" "$lock" "$d/"
  echo "=== warm: npm cache for $(basename "$(dirname "$lock")")"
  (cd "$d" && npm ci --ignore-scripts --no-audit --no-fund > /dev/null)
  rm -rf "$d"
done

if [ -f /opt/latte/seed/yaci-cli.tar ]; then
  echo "=== warm: seeding ~/.yaci-cli from seed/yaci-cli.tar"
  tar -xf /opt/latte/seed/yaci-cli.tar -C "$HOME"
fi

echo "=== warm: first Yaci start (downloads cardano-node, Ogmios, Yaci Store)"
setsid yaci-devkit up --enable-yaci-store > "$HOME/yaci-warm.log" 2>&1 &
PID=$!
i=0
until curl -fsS --max-time 4 http://localhost:8080/api/v1/blocks/latest > /dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 720 ]; then echo "Yaci did not become ready in 60 min"; tail -40 "$HOME/yaci-warm.log"; exit 1; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "Yaci exited early"; tail -40 "$HOME/yaci-warm.log"; exit 1; fi
  [ $((i % 12)) -eq 0 ] && echo "  still starting after $((i * 5)) s: $(tail -c 300 "$HOME/yaci-warm.log" | tr -d '\r' | tail -1)"
  sleep 5
done
echo "Yaci ready after ~$((i * 5)) s"
kill -TERM -"$PID" 2>/dev/null || true
sleep 15
kill -KILL -"$PID" 2>/dev/null || true
pkill -f "$HOME/.yaci-cli/" 2>/dev/null || true
rm -f "$HOME/.yaci-cli/yaci-cli.pid" "$HOME/yaci-warm.log"
du -sh "$HOME/.yaci-cli" "$HOME/.npm" "$WARM" 2>/dev/null || true
echo "=== warm: done"
