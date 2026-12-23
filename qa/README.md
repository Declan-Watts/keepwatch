# Browser checks

Run these commands from the repository root with Bun. Playwright can use a Chromium binary at `CHROMIUM_PATH` if you already have one.

```sh
bun install --frozen-lockfile
bunx playwright install chromium
bun run --cwd apps/web build
bun qa/regression.ts
```

The regression script starts its own loopback demo with in-memory storage and blocks external browser requests. It runs a desktop light session and a mobile dark session. It checks all 48 log intervals, searches during the debounce window, keyboard navigation, timestamp ties across pages, app and schedule edits, Compose project selection, duplicate approval clicks, host chart ranges, CPU readings, backup coverage and setup, and the desktop theme control. Each session discards its data on exit. Guest commands and backup transfers are simulated.

## Checking an existing instance

Use a running Keepwatch instance for the following scripts. The examples use a local demo on port 8790.

```sh
bun qa/verify-data.ts --base http://127.0.0.1:8790
bun qa/crawl.ts --base http://127.0.0.1:8790 --max-states 10 --workers 1
```

- The data check compares host names and metric cards against the same API samples used to render the pages. It exits with a nonzero status on a mismatch. Passing `--local HOST_ID` also checks that host against the current machine. A missing `--local` ID fails the check. Passing `--config PATH` enables read-only comparisons with configured SSH hosts and the Proxmox inventory. The report lists missing SSH host IDs as skipped and omits their connection addresses.
- The crawler explores controls and records possible issues for review. It blocks writes by default apart from login. Use `--writes allow` only to exercise simulated changes on a loopback instance reporting demo mode. Omit `--max-states` for a longer run.
- For an authenticated instance, supply `--login PATH` pointing to a private file containing `LOGIN_PASSWORD=...`. Use a trusted HTTPS origin for remote instances.
- Reports and screenshots can contain private host, network and log data. The default output directory `qa/out/` is ignored by Git.
