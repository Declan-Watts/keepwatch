import type { PackageRisk, PackageUpdate, Risk, ScanTarget } from '@keepwatch/shared';

/** Emit only package metadata. Never transport the scanner's raw JSON, paths, image config or descriptions. */
export const template = `{{range .}}{{toJson (list .Class .Type (len .Packages))}}
{{range .Vulnerabilities}}{{toJson (list .VulnerabilityID .PkgName .InstalledVersion .FixedVersion .Severity)}}
{{end}}{{end}}`;

export const riskOrder: Risk[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

export function parsePackages(output: string) {
  const groups = new Map<string, PackageRisk>();
  let packages = 0;
  let osPackages = 0;
  let osFamily: string | undefined;
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const row: unknown = JSON.parse(line);
    if (!Array.isArray(row)) throw new Error('Invalid result');
    const [id, name, installed, fixed, severity] = row;
    if (row.length === 3 && typeof installed === 'number' && Number.isSafeInteger(installed) && installed >= 0) {
      packages += installed;
      if (id === 'os-pkgs') {
        osPackages += installed;
        if (typeof name === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(name)) {
          osFamily = name.charAt(0).toUpperCase() + name.slice(1);
        }
      }
      continue;
    }
    if (
      row.length !== 5 ||
      !row.every((value) => typeof value === 'string' && value.length <= 256 && !/[\r\n\0]/.test(value)) ||
      !/^[a-zA-Z0-9_.:-]+$/.test(id) ||
      !name ||
      !installed ||
      !riskOrder.includes(severity)
    )
      throw new Error('Invalid package');
    const key = [name, installed, fixed, severity].join('\0');
    let group = groups.get(key);
    if (!group) {
      group = { name, installed, fixed: fixed || undefined, severity, advisories: [] };
      groups.set(key, group);
    }
    group.advisories.push(id);
  }
  const risks = [...groups.values()];
  for (const risk of risks) risk.advisories = [...new Set(risk.advisories)].sort();
  risks.sort(
    (a, b) =>
      Number(!a.fixed) - Number(!b.fixed) ||
      riskOrder.indexOf(a.severity) - riskOrder.indexOf(b.severity) ||
      a.name.localeCompare(b.name),
  );
  return { packages, osPackages, osFamily, risks };
}

/** APT selects versions using the distro's pinning and version rules, including epochs and backports. */
export function parseUpdates(output: string) {
  const rows = output.trim().split('\n');
  if (!rows.shift()?.startsWith('Listing...')) throw new Error('Unknown APT format');
  const updates: PackageUpdate[] = [];
  for (const line of rows) {
    if (!line.trim()) continue;
    const match = /^([a-z0-9][\w.+:-]*)\/(\S+)\s+(\S+)\s+\S+\s+\[upgradable from: (\S+)\]$/.exec(line);
    if (!match) throw new Error('Invalid APT row');
    const [, name = '', releases = '', candidate = '', installed = ''] = match;
    updates.push({ name, installed, candidate, security: /(?:^|[-/])security(?:,|$)/i.test(releases) });
  }
  return updates.sort((a, b) => Number(b.security) - Number(a.security));
}

type Image = Pick<ScanTarget, 'id' | 'label' | 'containers' | 'kind'>;

/** Map the containers back to the exact image in use, even when the tag now points elsewhere. */
export function parseImages(output: string) {
  if (!output) return [];
  const byId = new Map<string, Image>();
  for (const line of output.trim().split('\n')) {
    const [name, id, tag] = line.split('\t');
    if (!name || !/^\/[\w.-]+$/.test(name) || !id || !/^sha256:[a-f0-9]{64}$/.test(id))
      throw new Error('Invalid image');
    const label = tag && /^[a-zA-Z0-9_./@:-]{1,256}$/.test(tag) && !tag.includes('://') ? tag : id.slice(0, 19);
    const image = byId.get(id) ?? { kind: 'image', id, label, containers: [] };
    image.containers?.push(name.slice(1));
    byId.set(id, image);
  }
  return [...byId.values()];
}
