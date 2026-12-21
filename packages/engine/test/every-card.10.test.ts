// Slice 11 of 16 of the every-card check (see every-card.ts); slices run in parallel.
import { expect, it } from 'vitest';
import { exerciseShard } from './every-card.js';

it('every playable card works however it is used (part 11 of 16)', () => {
  const { tested, errs } = exerciseShard(10, 16);
  expect(tested).toBeGreaterThan(0);
  expect(errs.length, errs.slice(0, 40).join('\n')).toBe(0);
});
