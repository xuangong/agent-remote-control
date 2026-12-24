export { createObservability, sessionRefOf, REQUEST_DEADLINES_MS, FACT_BOUND_MS, type IncidentFactSource, type IncidentTarget, type Observability, type ObservabilityOptions, type RequestInput, type Verdict } from './observability.js';
export { currentRequest, runStage } from './request-scope.js';
export { failedStage } from './stages.js';
/** The code a failed send is recorded under: the error's own code when it has one, else a general one. */
export const sendFailureCode = (error: unknown): string => {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'send_failed';
};
