// Attack targets from untrusted clients: shape only, legality is the engine's job.
import { describe, expect, it } from 'vitest';
import { validateAction } from '../src/validate.js';

describe('declareAttackers targets', () => {
  it('passes well-formed targets on and leaves them out when absent', () => {
    expect(validateAction({ type: 'declareAttackers', attackers: ['c1'], targets: { c1: 'c9' }, extra: 1 })).toEqual({ type: 'declareAttackers', attackers: ['c1'], targets: { c1: 'c9' } });
    expect(validateAction({ type: 'declareAttackers', attackers: ['c1'] })).toEqual({ type: 'declareAttackers', attackers: ['c1'] });
  });
  it('rejects malformed targets', () => {
    for (const targets of ['c9', ['c9'], null, { c1: 5 }, { c1: '' }, { c1: 'x'.repeat(100) }]) {
      expect(() => validateAction({ type: 'declareAttackers', attackers: ['c1'], targets })).toThrow();
    }
  });
});
