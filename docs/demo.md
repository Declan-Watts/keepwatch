# Live demo

The live demo is the Keepwatch web app running in your browser with a made-up lab. There is no server behind it. All
hosts, apps, findings and logs come from the synthetic fixtures in `packages/fixtures`, so nothing you click reaches a
real machine.

What works in the demo:

- Every page: Overview, Apps, Hosts and host detail, Network, Backups, Logs, Actions, Assistant, Agents, Settings.
- The **Demo** pill in the top bar switches between a calm lab and an incident.
- Actions and cloud backup run as simulations: plan preview, approve, progress, done.
- Changes you make live in the browser tab and reset when you reload.

There is no login page in the demo. A slim banner on top says it is a demo and links to the repo. You can hide it for
the rest of the visit.

## How it is built

The GitHub Pages workflow (`.github/workflows/pages.yml`) builds the web app on every push to `main`:

```sh
VITE_DEMO=1 VITE_BASE=/keepwatch/ bun run --cwd apps/web build
cp apps/web/dist/index.html apps/web/dist/404.html
```

- `VITE_DEMO=1` makes the app use browser fixtures and never call `/api`.
- `VITE_BASE` is the path the site lives under. GitHub Pages serves this repo at `/keepwatch/`. The default is `/`.
- `404.html` is a copy of `index.html`. Pages serves it for any unknown path, so deep links such as
  `/keepwatch/hosts/media` load the app, which then shows the right page.

The workflow needs Pages turned on in the repo settings with **GitHub Actions** as the source. Until then the deploy
step fails and nothing else is affected.

## Try the build locally

Build as above, then serve `apps/web/dist` under `/keepwatch/` with any static server that falls back to `404.html`,
and open `http://localhost:<port>/keepwatch/`. To run the demo at the root instead, leave out `VITE_BASE`.
