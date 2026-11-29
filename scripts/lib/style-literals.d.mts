export const allowlistPath: string;
export const kinds: string[];
export type LiteralCounts = Record<string, number>;
export function countLiterals(text: string): LiteralCounts;
export function literalCounts(root: string): Record<string, LiteralCounts>;
export function differences(counts: Record<string, LiteralCounts>, allowlist: Record<string, LiteralCounts>): string[];
export function render(file: object, counts: Record<string, LiteralCounts>): string;
export function lowerAllowlist(root: string): boolean;
