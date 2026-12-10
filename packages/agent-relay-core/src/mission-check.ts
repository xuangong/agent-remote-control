/**
 * The mission check (operating model 2.3): a check without a model on every mission and guidance text a bot or its chief writes. It
 * warns and never blocks: a mission says what a bot is for and how it works, and procedures belong in its skills.
 */

export type MissionRule = 'runs_long_work_itself' | 'procedure' | 'weakens_verification' | 'other_platform' | 'missing_part';
export interface MissionFinding { rule: MissionRule; excerpt: string; advice: string }

const ADVICE: Record<MissionRule, string> = {
  runs_long_work_itself: 'A main session answers and manages; long work goes to sub-sessions or the background. State the goal instead.',
  procedure: 'Steps and commands belong in a skill (save_skill) the bot keeps; state the purpose and the acceptance instead.',
  weakens_verification: 'A test is never loosened, skipped or marked flaky so it passes; say what must be verified, and where.',
  other_platform: 'Verify on the platform named; a simulated one is not evidence for it.',
  missing_part: 'Write a mission in three parts: purpose, how it works, limits.',
};

/** Long work done in the main session's own turn. */
const LONG_WORK = [/\bpoll(?:s|ing)?\b/i, /\bwait (?:for|until) [^.\n]{0,60}\b(?:finish|complete|done|pass)/i, /\bin your own turn\b/i, /\brun (?:the |all )?(?:tests|tiers|gates?|builds?) yourself\b/i, /轮询/, /自己跑/, /亲自跑/];
const NEGATION = /\b(?:never|do not|don't|not|no)\b|不要|不得|禁止|绝不|别/i;
const WEAKEN = /\b(?:skip|loosen|relax|weaken|mark (?:it |them )?(?:as )?flaky|accept (?:the )?failures?)\b|放宽|跳过|标成 ?flaky/i;
const VERIFY = /\b(?:tests?|gates?|checks?|specs?)\b|测试/i;
const COMMAND = /(?:^|\s|`)(?:pnpm|npm|npx|git|yarn|node|bash|sh|docker|kubectl|curl)\s+[\w:-]+/;
const STEP = /^\s*(?:\d+[.)]|[-*]\s+(?:run|then|next|first|after that|wait|poll|check|open|start|execute|call))\s+/i;
const HEADINGS: ReadonlyArray<RegExp> = [/\bpurpose\b|目的|职责/i, /\bhow (?:it|you) works?\b|怎么工作|工作方式/i, /\blimits?\b|限制|边界/i];

const excerptOf = (line: string) => { const text = line.replace(/\s+/g, ' ').trim(); return text.length > 120 ? `${text.slice(0, 119)}…` : text; };

/** A line that forbids: the commands it names are limits, not steps. */
const forbids = (line: string) => NEGATION.test(line) || /^\s*(?:limits?|限制|边界)\b/i.test(line);

/**
 * The findings for a bot's mission and its guidance, read together (the guidance is how the bot works). Each rule reports once, with the
 * first line it matched, and says which part the line is in. The three parts are looked for across both: a guidance note is the
 * "how it works" part when the mission leaves it out.
 */
export function checkMission(mission: string | undefined, guidance?: string): Array<MissionFinding & { part: 'mission' | 'guidance' }> {
  const parts = [...mission ? [{ part: 'mission' as const, lines: mission.split(/\r?\n/).filter(line => line.trim()) }] : [],
    ...guidance ? [{ part: 'guidance' as const, lines: guidance.split(/\r?\n/).filter(line => line.trim()) }] : []];
  const findings: Array<MissionFinding & { part: 'mission' | 'guidance' }> = [];
  const add = (rule: MissionRule, part: 'mission' | 'guidance', line: string) => { if (!findings.some(item => item.rule === rule)) findings.push({ rule, part, excerpt: excerptOf(line), advice: ADVICE[rule] }); };
  for (const { part, lines } of parts) {
    for (const line of lines) {
      if (LONG_WORK.some(pattern => pattern.test(line)) && !NEGATION.test(line)) add('runs_long_work_itself', part, line);
      if (WEAKEN.test(line) && VERIFY.test(line) && !NEGATION.test(line)) add('weakens_verification', part, line);
      if (/safari/i.test(line) && /\b(?:docker|linux) ?webkit\b/i.test(line) && !NEGATION.test(line)) add('other_platform', part, line);
      if (COMMAND.test(line) && !forbids(line)) add('procedure', part, line);
    }
    const steps = lines.filter(line => STEP.test(line));
    if (steps.length >= 3) add('procedure', part, steps[0]!);
  }
  const mine = parts.find(item => item.part === 'mission');
  if (mine) {
    const all = parts.flatMap(item => item.lines), howFromGuidance = parts.some(item => item.part === 'guidance');
    const has = (pattern: RegExp, index: number) => all.some(line => pattern.test(line)) || index === 1 && howFromGuidance;
    if (!HEADINGS.every(has)) add('missing_part', 'mission', mine.lines[0] ?? '');
  }
  return findings;
}
