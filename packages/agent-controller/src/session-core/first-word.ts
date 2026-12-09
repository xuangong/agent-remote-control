/**
 * Time to first word in one turn of a bot's session: from the person's message to the bot's first visible text after it. Tool calls,
 * reasoning and empty text do not count; the earliest message the bot has not yet answered is the start, so a second message before
 * any text does not shorten the wait. Each turn's end takes the measurement and starts over. Times are the observations' own.
 */
export class FirstWordClock {
  private since: number | undefined;
  private measured: number | undefined;

  /** The person's message reached the session at `at`. */
  personWrote(at: number): void {
    if (this.since === undefined && this.measured === undefined) this.since = at;
  }

  /** The bot wrote `text` at `at`: the first visible text after the person's message ends the wait. */
  wrote(at: number, text: string): void {
    if (this.since === undefined || !text.trim()) return;
    this.measured = Math.max(0, at - this.since);
    this.since = undefined;
  }

  /** The turn ended: how long the person waited for its first word, if they wrote and it answered; the clock starts over. */
  take(): number | undefined {
    const measured = this.measured;
    this.since = this.measured = undefined;
    return measured;
  }
}
