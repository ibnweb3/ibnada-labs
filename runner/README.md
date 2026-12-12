# Runner

The runner takes a GitHub repo, runs its `just test` in a sealed container, and records the result. A run goes **Brewing**, then **Served** (tests passed) or **Spilled** (tests failed or ran out of time).

There are two parts:

- `image/`: one Docker image with Node 22, Aiken v1.1.24, just 1.59.0 and Yaci DevKit 0.12.0. The build fills every cache a `cardano-init` project needs (Aiken packages, npm packages, cardano-node, Ogmios, Yaci Store), so test runs work without internet.
- `service/`: a small HTTP service with no dependencies besides Node and Docker. It clones the repo, starts one throwaway container per run and keeps the result and the full log.

## How a run is sealed

| Limit | Setting |
| --- | --- |
| Internet | none: a private `--internal` Docker network per run, removed afterwards |
| Time | killed after 10 minutes |
| CPU / memory / processes | 2 CPUs, 4 GB (no extra swap), 1024 processes |
| Privileges | non-root user, all Linux capabilities dropped, `no-new-privileges` |
| Source | cloned on the host (shallow, max 200 MB), mounted read-only |
| Repos | public `https://github.com/owner/name` URLs only |

We use an internal network rather than `--network none` because Yaci Store's database (H2 in auto-server mode) needs a local network address to start. The internal network gives the container that address, with no route to the internet, the host or other runs.

## Run it

```sh
just -f runner/Justfile build-image   # first build downloads ~1.5 GB
just -f runner/Justfile serve         # http://localhost:8787
```

```sh
curl -X POST localhost:8787/runs -H 'content-type: application/json' \
  -d '{"repo":"https://github.com/ibnweb3/ibnada-labs"}'
curl localhost:8787/runs/<id>       # status, commit, exit code, log hash, log tail
curl localhost:8787/runs/<id>/log   # full log
```

On a slow connection you can skip re-downloading Yaci's parts: put a tar of an existing `~/.yaci-cli` at `image/seed/yaci-cli.tar` (gitignored). The build reads it through a bind mount, so it adds nothing to the image.

## What it can and cannot test

Runs install packages offline, from the image's cache. A repo works if its dependencies match the `cardano-init` template the image was warmed with, or a lockfile added under `image/locks/`. Other versions fail at install with an npm `ENOTCACHED` error. Adding a lockfile to `image/locks/` and rebuilding fixes that.

Docker is a strong sandbox but not a perfect one. For untrusted code at scale, the next step is a VM-level sandbox such as gVisor or Firecracker.

## Measured

`just test` on this repo inside the sealed container: all steps pass, including the devnet end-to-end test (32 Aiken checks, 28 off-chain tests). It took 470 s on an 8-core laptop, most of it in the GiftCard devnet integration test.
