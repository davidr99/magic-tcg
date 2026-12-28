import { describe, expect, it } from 'vitest';
import { validateAction } from '../src/validate.js';

describe('playing one part of a card', () => {
  it('keeps the part and refuses anything that is not a small number', () => {
    expect(validateAction({ type: 'playLand', card: 'c1', face: 1 })).toEqual({ type: 'playLand', card: 'c1', face: 1 });
    expect(validateAction({ type: 'playLand', card: 'c1' })).toEqual({ type: 'playLand', card: 'c1' });
    expect(validateAction({ type: 'castSpell', card: 'c1', face: 2 })).toMatchObject({ type: 'castSpell', card: 'c1', face: 2 });
    for (const face of [0, 1.5, 99, '1', null, {}]) {
      expect(() => validateAction({ type: 'playLand', card: 'c1', face })).toThrow();
      expect(() => validateAction({ type: 'castSpell', card: 'c1', face })).toThrow();
    }
  });
});

it('tapping for mana, and taking it back, get through', () => {
  expect(validateAction({ type: 'tapForMana', permanent: 'c1', mana: 'WG' })).toEqual({ type: 'tapForMana', permanent: 'c1', mana: 'WG' });
  expect(validateAction({ type: 'untapMana', permanent: 'c1' })).toEqual({ type: 'untapMana', permanent: 'c1' });
  expect(() => validateAction({ type: 'tapForMana', permanent: 'c1', mana: 'X' })).toThrow();
});

it('the switch for automatic payment gets through', () => {
  expect(validateAction({ type: 'autoPay', on: false })).toEqual({ type: 'autoPay', on: false });
  expect(() => validateAction({ type: 'autoPay' })).toThrow();
  expect(() => validateAction({ type: 'autoPay', on: 'no' })).toThrow();
});
