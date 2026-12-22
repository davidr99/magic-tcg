// Slice 16 of 24 of the every-card check (see every-card.ts); slices run in parallel.
import { expect, it } from 'vitest';
import { exerciseShard } from './every-card.js';

it('every playable card works however it is used (part 16 of 24)', () => {
  const { tested, errs } = exerciseShard(15, 24);
  expect(tested).toBeGreaterThan(0);
  expect(errs.length, errs.slice(0, 40).join('\n')).toBe(0);
});
