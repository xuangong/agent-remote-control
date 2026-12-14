import { Type, type Static } from '@sinclair/typebox';
import { withFallback } from './tolerant-read.js';
export const PairingPurpose = withFallback(Type.Union([Type.Literal('host-only'), Type.Literal('gateway-setup')]), 'host-only');
export type PairingPurpose = Static<typeof PairingPurpose>;
export function isPairingPurpose(value: unknown): value is PairingPurpose { return value === 'host-only' || value === 'gateway-setup'; }
