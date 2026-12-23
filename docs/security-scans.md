# Daily security scans

Open **Security** to see the last check and the next run. Select a host and review **Advisories** for
published fixes, **Updates** for APT or pacman candidates, or **Coverage** for checked apps, image tags and container
names. Filter by host packages, applications or Docker images, then expand a package to see the advisory IDs.
Search by CVE, package, severity or container. Hosts with optional audits also have a [Hardening tab](#hardening-and-exposure-checks).
After applying updates, use **Scan now** to verify the result. Manual scans require owner login.

## Set up

1. Install [Trivy](https://trivy.dev/latest/getting-started/installation/) on each selected Linux machine.
   Keepwatch was tested with Trivy 0.77.0. Use a trusted distribution or verify the release checksum.
   The scanner must be available in `/usr/local/bin`, `/usr/bin`, `/bin` or `~/.local/bin` for the account doing
   the check. Allow several GB for its cache and access to the Trivy database mirrors. Trivy checks for fresh
   vulnerability data before scanning. It may also download the Java index when it encounters JARs.
   On Arch Linux, see [Arch Linux hosts](#arch-linux-hosts). Trivy is then only needed for apps and images.
2. For a remote machine, set up key-based SSH from the Keepwatch service account and verify the host key.
   Use a dedicated unprivileged login where possible. Keepwatch uses batch mode and strict host key checking.
   Only destinations in your config are contacted. An agent token or Proxmox inventory entry alone grants
   no scan access. When Keepwatch runs in Docker, use SSH to check the actual host. A local check inside the
   Keepwatch container only sees the container.
3. Add the following under `collectors` in your live config. Match the IDs shown by Keepwatch.
   Omit `ssh` only for the local machine. See the [configuration reference](configuration.md#collectorssecurity).

```yaml
collectors:
  security:
    enabled: true
    hosts:
      - host_id: pve:qemu:122
        app_roots: [/srv/projects]
        apps:
          - { name: Portal, path: /srv/portal }
      - host_id: pve:qemu:123
        ssh: keepwatch@media.example.test
        docker: false
```

4. Restart Keepwatch. The server runs the first check at startup and every 24 hours from the start of the
   most recent scan, including manual scans. A restart resumes the saved schedule or catches up if overdue.
   It keeps the latest report per host in `security.db` in the data directory. Protect that directory as
   the reports include system versions, package and container names. A changed target configuration schedules
   a fresh scan. Demo mode uses synthetic results and stdio MCP does not start a second scan.

## Reading the results

- **Known advisories** come from Trivy's vulnerability database. A package match warrants review. It does
  not establish that a service is exploitable or compromised. A published fixed version may be unavailable
  in your configured repositories. Review distribution backports and affected versions before upgrading.
- **Host** reports OS, running kernel, Docker version, installed OS packages and supported libraries that
  Trivy can read. Home directories, common mount points, Docker data, caches and virtual filesystems are
  excluded from the system walk. APT uses existing package indexes and marks candidates listed in security
  repositories. A missing or old successful refresh stamp raises a warning. Keep the distribution's index
  refresh enabled independently. A pending reboot uses the distribution's reboot-required marker.
  If `/boot/vmlinuz` points to a different installed kernel, the report shows both versions. A custom
  bootloader configuration may choose another kernel.
- **Apps** scans supported manifests in the named directories, including development dependencies.
  For local `app_roots`, Keepwatch reads process names and working directory links for common language runtimes,
  then looks up to the nearest supported manifest below the configured parent. It checks up to 64 such projects.
  Inaccessible processes, unusual launchers and projects started outside their directory may be missed.
  Add important directories explicitly under `apps` even if the process is sometimes stopped.
- **Docker** checks each distinct local image ID in use at scan time, including OS and language packages.
  Keepwatch never pulls images or sends image names to registries to check tags. Newer upstream tags, packages
  installed in a container's writable layer, bind mounts and other container runtimes are outside this check.
  Images without a supported inventory appear as gaps. Software installed by hand, firmware and appliances
  can require separate vendor checks. APT is the source for ordinary upgrades on Debian and Ubuntu.
- **Coverage** shows failures and end-of-support warnings. Keepwatch retains a failed target's last known
  findings with the earlier timestamp. Advisory data over 48 hours old is rejected. The UI flags a host scan
  over 25 hours old. Commands have deadlines and bounded output. Image scans run serially with two Trivy workers.
  Trivy runs only the vulnerability scanner with telemetry disabled and offline dependency resolution.
  It may write scanner caches. Keepwatch never installs packages, restarts workloads or reboots a machine.

**Needs you** groups package issues by host. Critical advisories raise a critical finding. High advisories,
published fixes, security repository updates, unsupported OS versions, missing checks and reboots raise warnings.
Other APT updates are informational. [Notifications](notifications.md) can send a new alert while the original
finding remains open. A new or changed row can mean a newly matched package, a reclassified advisory or
a newly published fix. Detection depends on feed publication and the next successful run.

## Arch Linux hosts

Trivy has no Arch Linux advisory data, so on a host whose `/etc/os-release` names `arch` in `ID` or `ID_LIKE`
(Arch, Manjaro, EndeavourOS, Omarchy and similar) Keepwatch checks host packages with tools from the official repos:

```sh
sudo pacman -S --needed arch-audit pacman-contrib
```

- **Advisories** come from [arch-audit](https://gitlab.archlinux.org/archlinux/arch-audit), which downloads the
  [Arch Security Team tracker](https://security.archlinux.org) on each run and matches it against the local package
  database. Each row shows the package, its installed version (from `pacman -Q`), the advisory's severity and its
  CVE IDs, with a link to the AVG group. Counts include each CVE once; the AVG is counted only when it lists none. A fixed version appears only once the fix has reached the stable repositories. Fixes still in
  `[testing]` show as not yet fixed. The tracker covers official repository packages only. AUR and other custom
  repository packages are not checked. The host needs access to `security.archlinux.org`.
- **Updates** come from `checkupdates`, which syncs a private copy of the sync databases and never touches the
  system database. Keepwatch gives it a fresh directory from `mktemp -d` (mode 0700, owned by the login) instead of
  the shared default in `/tmp`, removes it after every run, including when the deadline is hit, and then reads
  the copy itself with `pacman -Qu`. "No updates" counts only when that query succeeds without warnings. Packages in
  `IgnorePkg` are left out. This check refuses a root login, so use an unprivileged SSH login. A candidate is marked as a security update only when its version
  reaches an advisory's fixed version and the installed version is still below it, compared with pacman's
  `vercmp` rules. When `arch-audit` fails, updates
  are still listed but not classified, and Coverage says so.
  Keepwatch never runs `pacman -Sy`, `-Syu` or anything else that changes the system.
- **Reboot** is reported when the running kernel's modules are gone from `/usr/lib/modules`, which is what happens
  when a kernel package upgrade replaces it. Hooks that keep old module directories hide this signal.
- If `arch-audit` or `checkupdates` is missing or fails, Coverage shows the gap and keeps the last known results.
  If the host's package manager changed since the last check (for example, rebuilt from Debian to Arch), the old
  updates and host advisories are dropped instead.
- Application and Docker image checks still use Trivy and are unchanged. Without either, Arch hosts need no Trivy.

## Optional Docker image helper

Direct Docker access is root-equivalent. If the SSH user lacks it, `docker: socket` lets the login request a
fixed report from a socket-activated systemd service. Only the service gets the Docker group. It never reads
a command from the socket. Treat the helper and Trivy as privileged code and keep both updated.

Build on a trusted machine matching the target architecture.

```sh
bun build apps/server/src/security/image-helper.ts --compile --minify \
  --no-compile-autoload-dotenv --no-compile-autoload-bunfig --outfile dist/keepwatch-images
```

On the target install the compiled binary as `/usr/local/lib/keepwatch-images/report` and a verified Trivy
binary as `/usr/local/lib/keepwatch-images/trivy`. Both files and the directory should be root-owned and
mode 0755. Install the [service](systemd/keepwatch-images@.service) and [socket](systemd/keepwatch-images.socket)
under `/etc/systemd/system`. Set `SocketUser` to the SSH login. The login needs OpenBSD netcat (`nc -d -U`).
Then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now keepwatch-images.socket`.
The helper maintains a separate cache. Its first scan may take several minutes. Use **Scan now** to verify
that Coverage lists the running images. To disable, change the host configuration and stop and disable the socket.

## Hardening and exposure checks

Each host can also run four optional checks after the package scan. Results appear under **Hardening**
and follow the same daily schedule and **Scan now**. Keepwatch never changes configuration, closes
ports or logs in to services.

![Hardening results for a demo host, with the Lynis score and checks sorted by severity](screenshots/security-hardening.png)

| Check | Where it runs | What it reports |
| --- | --- | --- |
| [Lynis](https://cisofy.com/lynis/) | On the host, as root through a socket helper | Warnings and hardening suggestions, plus the hardening index |
| [Docker Bench](https://github.com/docker/docker-bench-security) | On the host, as root through the same helper | CIS Docker Benchmark warnings for the daemon, images and containers |
| [nmap](https://nmap.org/) | On the Keepwatch server | Every TCP port reachable on the configured addresses |
| [Nuclei](https://github.com/projectdiscovery/nuclei) | On the Keepwatch server | Known exploited CVEs, exposed files and panels, misconfiguration and takeovers on the web ports nmap found |

Nuclei loads only templates whose structure proves they are read-only: GET or HEAD requests to the scanned
host and port, with no request bodies, credentials, payload lists, attack modes, scripts, workflows, DNS lookups,
third-party URLs or interactsh callbacks. Keepwatch rebuilds that allowlist from the local template checkout on every run, because tags alone are
unreliable. Within it, only the `kev`, `exposure`, `misconfig`, `config`, `unauth` and `takeover` templates at medium
severity and above run, and those tagged `intrusive`, `dos`, `fuzz`, `bruteforce`, `default-login`, `osint`, `oast`,
`rce`, `sqli`, `ssrf`, `file-upload` or `deserialization` are excluded. Redirects are not followed. It is limited to
150 requests per second across all targets. Templates refresh before each run, with a two-minute limit.
Scan only machines you own or are authorised to test.

**Needs you** groups high and critical results into one finding per host. Medium web exposures from
Nuclei also count. With notifications enabled, a new finding can alert once. New high or critical
results can trigger another alert while the finding remains open. Medium Lynis warnings and other
lower-priority hardening advice stay on the **Hardening** tab.

### Set up

1. On the Keepwatch server install nmap from your distribution and a verified Nuclei release in
   `/usr/local/bin` or `~/.local/bin`. Run `nuclei -ut` once to download the templates.
2. For the helper, install Lynis from your distribution on the host. On Docker hosts, install
   [Docker Bench at commit `154869da6418089decf7e1ab0cfca0e1cdfc5c49`](https://github.com/docker/docker-bench-security/commit/154869da6418089decf7e1ab0cfca0e1cdfc5c49)
   as `/usr/local/lib/keepwatch-audit/docker-bench`. The helper's check numbers refer to this revision.

   Docker Bench identifies the daemon by the
   newest process whose command line matches `dockerd`, which a process in a container can imitate. In
   `get_command_line_args` in `functions/helper_lib.sh`, read the daemon's PID from
   `systemctl show -p MainPID --value docker.service` for `dockerd`, and use `pgrep -u 0 -f -n` for other names. The helper skips check 5.7,
   which runs each container's own `ps` in this revision. Review the exclusions again before upgrading.
   Build the helper on a trusted machine.

   ```sh
   bun build apps/server/src/security/audit-helper.ts --compile --minify --outfile dist/keepwatch-audit
   ```

   Install it as `/usr/local/lib/keepwatch-audit/report`. Keep the directory and files root-owned and not
   writable by others. Install the [service](systemd/keepwatch-audit@.service) and
   [socket](systemd/keepwatch-audit.socket), set `SocketUser` to the Keepwatch login, then run
   `sudo systemctl daemon-reload` and `sudo systemctl enable --now keepwatch-audit.socket`.
   The helper runs as root with a read-only filesystem and without mount, module or raw I/O capabilities. It reads
   no input and returns only parsed results. A run takes about 10 minutes. Lynis sees a private `/tmp`.

   A scheduled run on a Linux host returned a Lynis 3.1.6 hardening score and Docker Bench results
   with the supplied service's `ProtectSystem=strict` and `PrivateTmp=yes` settings. The Docker Bench
   installation included the process lookup changes above.

   On hosts without Docker, set `docker: false` so Keepwatch expects only Lynis from the helper.
   The helper skips Docker Bench when the local Docker socket is absent. It runs separately from
   Keepwatch and never reads its configuration. To skip Docker Bench on a host with Docker installed,
   also set `Environment=KEEPWATCH_AUDIT_DOCKER=0` in the helper service's `[Service]` section.
3. Add `audit` to the host. Each address must be a single IPv4 or IPv6 literal. Hostnames, ranges and scoped IPv6 are rejected.
   Audits run after each host's package checks and have a two-hour limit per host. All hosts and
   both phases share a 22-hour daily limit. If it expires, Coverage marks the checks that could
   not finish and keeps earlier results. A fully filtered port report is also inconclusive.

   ```yaml
   - host_id: pve:qemu:122
     audit:
       helper: true
       addresses: [192.0.2.20]
       web: true
   ```
