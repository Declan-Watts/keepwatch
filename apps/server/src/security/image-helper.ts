/**
 * For SSH users without Docker access. systemd starts one isolated process per connection.
 * It ignores input and can only report on images already running on this machine.
 */
import { runner } from './runner';
import { imageReport } from './scan';

if (import.meta.main) {
  const run = runner({ host_id: 'local', apps: [], docker: true }, AbortSignal.timeout(3500_000));
  try {
    const report = await imageReport((argv) =>
      run(argv[0] === 'trivy' ? ['/usr/local/lib/keepwatch-images/trivy', ...argv.slice(1)] : argv),
    );
    await Bun.write(Bun.stdout, JSON.stringify(report));
  } catch {
    console.error('Keepwatch could not collect the running image report');
    process.exitCode = 1;
  }
}
