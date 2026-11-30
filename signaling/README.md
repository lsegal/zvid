# zvid Cloudflare signaling

This is a standalone Cloudflare Worker for the `y-webrtc` signaling step used by zvid collaboration. It is intentionally isolated from the main app package and can be deployed independently with Wrangler.

## What it does

- Accepts WebSocket upgrades
- Implements the small `y-webrtc` pub/sub signaling protocol (`subscribe`, `unsubscribe`, `publish`, `ping`)
- Uses a Durable Object as the broker so all signaling clients share a single room registry

This worker only handles peer discovery and signal fanout. It does not carry document state; the actual sync remains peer-to-peer over WebRTC.

## Local development

```sh
cd signaling
pnpm install
pnpm run dev
```

Wrangler will print a local WebSocket URL you can use as the signaling endpoint (set it as `VITE_SIGNALING_URL` in `../app/.env.local`).

## Deploy

Merges to `main` that change `signaling/` deploy the `zvid-signaling` worker automatically through the [Deploy signaling workflow](../.github/workflows/deploy-signaling.yml), which type-checks before deploying. It can also be run by hand from the Actions tab. To deploy manually from your machine:

```sh
cd signaling
pnpm install
pnpm run deploy
```

The deployed worker answers at `wss://signal.zvid.app`, a Custom Domain set by `routes` in [wrangler.toml](wrangler.toml) (Wrangler creates its DNS record in the `zvid.app` zone on deploy), and at `wss://zvid-signaling.lsegal.workers.dev` (`workers_dev`), which stays up as a fallback. The workflow checks both answer a y-webrtc ping after each deploy.

When you deploy your own copy, drop or change the `routes` entry (it names zvid's domain), and Cloudflare will give you a Worker URL such as:

```txt
wss://zvid-signaling.<your-account>.workers.dev
```

Use that URL as `VITE_SIGNALING_URL` when building the app.

## Do you need to self-host this?

No. By default zvid connects to both the deployed `wss://zvid-signaling.lsegal.workers.dev` worker and the public `wss://y-webrtc-eu.fly.dev` relay, so collaboration works out of the box without deploying anything, and keeps working when either server is down.

The worker answers y-webrtc's keepalive pings with Cloudflare's WebSocket auto-response, which doesn't wake a hibernated Durable Object, so idle clients don't keep the broker billed.

This worker (or the public relay) only helps browsers find each other; it never sees project content. If you'd rather not depend on a third-party relay, deploy your own copy with the steps above and either:

1. Build the app with `VITE_SIGNALING_URL` pointing at it, or
2. Paste the deployed WebSocket URL into the collaboration signaling field in the app before sharing.

The share invite format supports a `signal` query parameter, so collaboration links carry the signaling endpoint they were created with.
