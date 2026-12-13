// The count on "Back to latest": entries that arrived after the latest one the reader saw.
// Older history loaded above the reader has lower sequence numbers and is never counted as new.
export function arrivedSince(entries: readonly { seqStart: number }[], latestSeenSeq: number | undefined): number {
  if (latestSeenSeq === undefined) return 0;
  let count = 0;
  for (let index = entries.length - 1; index >= 0 && entries[index]!.seqStart > latestSeenSeq; index -= 1) count += 1;
  return count;
}
