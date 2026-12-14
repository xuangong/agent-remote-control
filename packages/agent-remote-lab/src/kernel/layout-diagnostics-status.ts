import type { WindowGroupOperation } from '@orchardworks/agent-remote-protocol';

// The status of the opt-in layout diagnostics and the calls the shell makes at every layout decision. The recorder itself
// (`layout-diagnostics.ts`) is loaded only by the settings that start a recording, so the first paint does not parse it; until a
// recording starts, every call here returns at once.
export type StopReason = 'manual' | 'timeout' | 'pagehide' | 'unmount';
export type LayoutDiagnosticsStatus = { recording: boolean; hasRecording: boolean; stopReason?: StopReason };
export type ViewportDecision = { aligned: boolean; height: number; layoutHeight: number; referenceHeight: number; editing: boolean; occluded: boolean };
export type WindowSelectionDiagnostic = { source: 'local' | 'remote' | 'settled' | 'rejected' | 'discarded' | 'conflict'; previous: number; selected: number; revision: number; pending: number; bindingChanged?: true; operation?: WindowGroupOperation['type'] };

/** What a loaded recorder does with the shell's calls while it records. */
export interface LayoutRecorder {
  viewportDecision(phase: 'before' | 'after', decision: ViewportDecision): void;
  keyboardRefocus(trigger: 'focusin' | 'click'): void;
  windowSelection(selection: WindowSelectionDiagnostic, owner?: object): void;
  stop(reason: StopReason): void;
}

let status: LayoutDiagnosticsStatus = { recording: false, hasRecording: false };
const listeners = new Set<() => void>();
let recorder: LayoutRecorder | undefined;

export function getLayoutDiagnosticsStatus() { return status; }
export function subscribeLayoutDiagnostics(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
/** The recorder's status change, told to every subscriber. */
export function publishLayoutDiagnostics(next: LayoutDiagnosticsStatus) { status = next; listeners.forEach(listener => listener()); }
/** Called once by the recorder's module when it loads. */
export function attachLayoutRecorder(next: LayoutRecorder) { recorder = next; }

export function recordViewportDecision(phase: 'before' | 'after', decision: ViewportDecision) {
  if (status.recording) recorder?.viewportDecision(phase, decision);
}

/** Records the shell asking the browser not to scroll for a field the keyboard will cover. */
export function recordKeyboardRefocus(trigger: 'focusin' | 'click') {
  if (status.recording) recorder?.keyboardRefocus(trigger);
}

/** Callers provide only layout indices and operation kinds, never bindings or request bodies. */
export function recordWindowSelection(selection: WindowSelectionDiagnostic, owner?: object) {
  if (status.recording) recorder?.windowSelection(selection, owner);
}

export function stopLayoutDiagnostics(reason: StopReason = 'manual') {
  if (status.recording) recorder?.stop(reason);
}
