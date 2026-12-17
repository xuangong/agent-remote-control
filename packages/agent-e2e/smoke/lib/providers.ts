type Native = 'claude' | 'codex';
interface Condition { provider: Native; rttMs: number; lossRate: number; independent: boolean }

/** The optional mixed run keeps the original Claude transcript and terminal checks. */
export function smokeProviders(argv: string[]) {
  const mixed = argv.includes('--with-claude');
  const primary: Native = mixed ? 'claude' : 'codex';
  const writers = mixed ? ['codex', 'claude'] as const : ['codex'] as const;
  return {
    profile: mixed ? 'mixed' as const : 'codex' as const,
    primary, writers,
    restart: (index: number): Native => index % 2 === 0 ? primary : 'codex',
    network(quick: boolean): Condition[] {
      const chosen = argv.flatMap((arg, at) => arg === '--condition' ? [argv[at + 1] ?? ''] : []);
      if (chosen.length) return chosen.map(text => {
        const [provider, rtt, loss] = text.split(':');
        if (provider !== 'codex' && !(mixed && provider === 'claude')) throw new Error('Use codex for --condition or run smoke:claude for Claude Code.');
        return { provider, rttMs: Number(rtt), lossRate: Number(loss), independent: false };
      });
      const standard = { provider: 'codex' as const, rttMs: 300, lossRate: 0.02, independent: false };
      const matrix = quick ? [standard] : [50, 300, 1500].flatMap(rttMs => [0.02, 0.1].map(lossRate => ({ rttMs, lossRate })));
      // Keep both 300 ms samples on distinct histories and preserve the existing Codex baseline label.
      return [...matrix.map(condition => ({ ...condition, provider: primary, independent: !mixed })), standard];
    },
  };
}

export type SmokeProviders = ReturnType<typeof smokeProviders>;
