// Pinned input comes from the independent operator. Print only digests or a refusal.
import { observationPorts } from './lib/owner-observation.mjs';
import { shutdownPreflight } from './lib/shutdown-preflight.mjs';

let result;
try {
  const [, , directory, pin] = process.argv;
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 65536) throw Error('oversized');
    chunks.push(chunk);
  }
  result = await shutdownPreflight(Buffer.concat(chunks), pin, observationPorts(directory));
} catch {
  result = { failureReason: 'observer-unavailable' };
}
console.log(JSON.stringify(result));
if (result.failureReason) process.exitCode = 1;
