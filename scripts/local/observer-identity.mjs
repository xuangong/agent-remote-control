// Throwaway TLS identities for local process drills only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function identity(root, name) {
  const key = join(root, name + '.key'), cert = join(root, name + '.crt'), config = join(root, name + '.cnf');
  writeFileSync(config, `[req]
distinguished_name=subject
prompt=no
x509_extensions=extensions
[subject]
CN=${name}
[extensions]
subjectAltName=IP:127.0.0.1
basicConstraints=critical,CA:FALSE
extendedKeyUsage=serverAuth,clientAuth
`);
  execFileSync('openssl', ['req', '-new', '-x509', '-nodes', '-days', '1', '-config', config,
    '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-keyout', key, '-out', cert], { timeout: 5000, stdio: 'pipe' });
  return { cert: readFileSync(cert), key: readFileSync(key) };
}
