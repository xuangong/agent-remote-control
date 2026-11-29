export const allowlistPath: string;
export const tags: string[];
export type TagCounts = Record<string, number>;
export function countTags(text: string): TagCounts;
export function rawControlCounts(root: string): Record<string, TagCounts>;
export function differences(counts: Record<string, TagCounts>, allowlist: Record<string, TagCounts>): string[];
export function render(file: object, counts: Record<string, TagCounts>): string;
export function lowerAllowlist(root: string, options?: { raise?: boolean }): boolean;
