// Provision the peer certificate separately from the transport.
import { X509Certificate } from 'node:crypto';
import { checkServerIdentity } from 'node:tls';

export const fingerprint = cert => new X509Certificate(cert).fingerprint256;
export function channel({ cert, key, peer }) {
  const pin = fingerprint(peer);
  return { cert, key, ca: peer, rejectUnauthorized: true, minVersion: 'TLSv1.3',
    checkServerIdentity(name, cert) {
      return checkServerIdentity(name, cert) ?? (cert.fingerprint256 !== pin ? new Error('Incorrect observer') : undefined);
    },
  };
}
