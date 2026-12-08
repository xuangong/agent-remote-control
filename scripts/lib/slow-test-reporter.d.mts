export interface RemeasureRequest { cwd: string; file: string; configFile?: string }
export const DEFAULT_FAIL_MS: number;
export function readFailMs(value?: string): number;
export function readAllowlist(path?: string): Set<string>;
export function remeasureAlone(request: RemeasureRequest): Promise<Map<string, number>>;
export class SlowTestReporter {
  constructor(options?: { enforce?: boolean; failMs?: number; allowlist?: string; remeasure?: (request: RemeasureRequest) => Promise<Map<string, number>> });
  onInit(vitest: unknown): void;
  onTestRunEnd(testModules: readonly unknown[]): Promise<void>;
}
