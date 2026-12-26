// Verify the default systemd user service created by the official launcher.
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { requireCheck as check } from './mac-replacement.mjs';

export function linuxJobs({ home, state, command, service, run, checkPath, cli }, expected) {
  const label = basename(service);
  const systemctl = (...args) => run('/usr/bin/systemctl', ['--user', '--no-pager', ...args]);
  const prefix = 'agent-remote-controller-';
  const files = readdirSync(join(home, '.config/systemd/user')).filter(name => name.startsWith(prefix));
  const units = verb => systemctl(verb, '--all', '--no-legend', '--plain', prefix + '*.service')
    .split('\n').filter(Boolean).map(row => row.trim().split(/\s+/)[0]);
  for (const names of [files, units('list-unit-files'), units('list-units')]) {
    check(expected ? names.length === 1 && names[0] === label : !names.length,
      expected ? 'Expected one default Controller user service.' : 'A Controller user service remains.');
  }
  if (!expected) return;
  checkPath(service);
  const lines = readFileSync(service, 'utf8').split('\n');
  const launch = /^exec '([^']+)' '([^']+)' "\$@"$/m.exec(readFileSync(command, 'utf8'));
  check(launch && lines.includes(`ExecStart="${launch[1]}" "${launch[2]}" "_serve"`)
    && lines.includes(`Environment="AGENT_HOST_STATE_DIR=${state}"`)
    && lines.includes('Environment="AGENT_HOST_SUPERVISOR=systemd"'),
  'Unexpected Controller service configuration.');
  const live = systemctl('show', label, '--all', '--property=MainPID,FragmentPath,DropInPaths').split('\n');
  check(live.includes('FragmentPath=' + service) && live.includes('DropInPaths='), 'Unexpected active service definition.');
  check(cli('autostart', 'status') === 'Agent Host autostart is enabled; installed; systemd job loaded; systemd user manager available; service enabled; unit: ' + service + '.',
    'Unexpected systemd startup status.');
  return Number(live.find(line => line.startsWith('MainPID='))?.slice(8));
}
