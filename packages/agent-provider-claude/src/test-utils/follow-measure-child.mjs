// The follower of the transcript-follow measurement (src/transcript-follow.local.test.ts): a process of its own, so its memory and CPU
// are the follow's alone. It runs from the build, which the environment names (FOLLOW_MODULE, FILE_MODULE).
//   node follow-measure-child.mjs <transcript> <session id>                one follow per "round" line on stdin, each answered with its figures
//   node follow-measure-child.mjs <transcript> <session id> <cursor>       follows from the cursor to the end of the file once, then exits
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
// The built modules are named by the test that starts this process.
const { followClaudeTranscript } = await import(process.env.FOLLOW_MODULE);
const { openTranscriptFile } = await import(process.env.FILE_MODULE);

const [path, sessionId, resumeCursor] = process.argv.slice(2);
const marked = createHash('sha1');
let markedCount = 0;
let cursor = resumeCursor;

async function followToEnd(mark) {
  const file = await openTranscriptFile(path);
  const started = process.hrtime.bigint();
  const cpuBefore = process.cpuUsage();
  let observations = 0, calls = 0, resets = 0, cursorChars = 0, peakRss = 0;
  try {
    for (let more = true; more;) {
      const result = await followClaudeTranscript(file, sessionId, cursor ? { cursor } : {});
      cursor = result.cursor; more = result.more === true; calls++; cursorChars = result.cursor.length;
      if (result.reset) resets++;
      for (const { occurredAt, ...rest } of result.observations) { observations++; if (mark) { marked.update(JSON.stringify(rest)); markedCount++; } }
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }
  } finally { await file.close(); }
  const cpu = process.cpuUsage(cpuBefore);
  return { wallMs: Number(process.hrtime.bigint() - started) / 1e6, cpuSeconds: (cpu.user + cpu.system) / 1e6, observations, calls, resets, cursorChars,
    rssMiB: process.memoryUsage().rss / 1048576, peakRssMiB: process.resourceUsage().maxRSS / 1024, sampledPeakRssMiB: peakRss / 1048576 };
}

if (resumeCursor) {
  const figures = await followToEnd(true);
  console.log(JSON.stringify({ ...figures, digest: marked.digest('hex'), marked: markedCount, cursor }));
} else {
  // The first follow, without a cursor, starts at the end of the file as it is and reads nothing.
  const file = await openTranscriptFile(path);
  cursor = (await followClaudeTranscript(file, sessionId)).cursor;
  await file.close();
  console.log(JSON.stringify({ ready: true, cursor }));
  for await (const line of createInterface({ input: process.stdin })) {
    const command = JSON.parse(line);
    if (command.round) console.log(JSON.stringify({ round: command.round, ...await followToEnd(command.mark === true), cursor }));
    if (command.end) { console.log(JSON.stringify({ digest: marked.digest('hex'), marked: markedCount })); break; }
  }
}
