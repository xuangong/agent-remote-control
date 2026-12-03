/**
 * Wait observation: a provider or the Controller marks an await that can wait long, so a request that hangs can say what it was waiting for.
 *
 * Contract.
 * - W1 `observeWait(label, wait, options)` settles exactly as `wait` does, with the same value or the same error.
 * - W2 With no observer installed it returns `wait` itself: a provider pays nothing and needs no Controller.
 * - W3 An observer that throws never changes the wait: the wait is returned unobserved.
 * - W4 A label is a short snake-case name of what is waited for, never a session id, a path or text of a conversation; `ref` is a digest.
 */
export interface ObservedWaitOptions {
  /** A digest naming the session the wait is for; never the native identity. */
  readonly ref?: string;
  /** How long the wait may take before it is reported as overdue. The observer never cancels it. */
  readonly deadlineMs?: number;
}
export type WaitObserver = <T>(label: string, wait: Promise<T>, options: ObservedWaitOptions) => Promise<T>;

let installed: WaitObserver | undefined;
/** Installs the process's observer, or removes it with `undefined`. The Controller installs one at start. */
export function installWaitObserver(observer: WaitObserver | undefined): void { installed = observer; }

export function observeWait<T>(label: string, wait: Promise<T>, options: ObservedWaitOptions = {}): Promise<T> {
  if (!installed) return wait;
  try { return installed(label, wait, options); } catch { return wait; }
}
