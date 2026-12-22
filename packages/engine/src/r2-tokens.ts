// More kinds of tokens and copies: predefined tokens, tokens that are not creatures, copies of cards that are not on the
// battlefield, effects done once for each of several objects, and copies of abilities.
import type { CardDef, CopyExcept, Effect, EffectCtx, GameEvent, GameState, Permanent, PlayerId } from './types.js';
import { cardInZoneMatches, defOf, findPermanent, parseQuery } from './core.js';
import { lastDef } from './layers.js';

// ---------------------------------------------------------------------------
// Mana that some spells can't be cast with
// ---------------------------------------------------------------------------

let spellPaid: Pick<CardDef, 'cardTypes'> | undefined;
/** Something that is not an artifact, for spells cast face down. */
export const FACE_DOWN_SPELL: Pick<CardDef, 'cardTypes'> = { cardTypes: ['creature'] };

/** While `run` works out or pays a mana cost, that cost is for casting this spell. */
export function forSpell<T>(def: Pick<CardDef, 'cardTypes'>, run: () => T): T {
  const was = spellPaid;
  spellPaid = def;
  try { return run(); } finally { spellPaid = was; }
}

/** A Powerstone's mana can't be spent to cast a nonartifact spell. */
export const manaBarred = (def: CardDef): boolean => !!def.mana?.artifactOnly && !!spellPaid && !spellPaid.cardTypes.includes('artifact');

// ---------------------------------------------------------------------------
// Predefined tokens
// ---------------------------------------------------------------------------

export const MORE_TOKENS = {
  Powerstone: { oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.", mana: { colors: ['C'], artifactOnly: true } },
  Vibranium: { oracleText: "Indestructible\n{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.", keywords: ['indestructible'], mana: { colors: ['C'], artifactOnly: true } },
  Heartwood: { oracleText: '{T}: Add {R} or {G}.', colors: ['R', 'G'], tokenColors: ['R', 'G'], mana: { colors: ['R', 'G'] } },
  Shard: {
    typeLine: 'Token Enchantment - Shard', cardTypes: ['enchantment'], oracleText: '{2}, Sacrifice this enchantment: Scry 1, then draw a card.',
    activated: [{ name: 'Scry 1, then draw a card', cost: { mana: '{2}', sacrifice: true }, effects: [{ kind: 'scry', player: 'you', count: 1 }, { kind: 'draw', player: 'you', count: 1 }] }],
  },
  Incubator: { oracleText: '{2}: Transform this artifact.', activated: [{ name: 'Transform this artifact', cost: { mana: '{2}' }, effects: [{ kind: 'become', def: 'phyrexian' }] }] },
} satisfies Record<string, Partial<CardDef>>;

/** Roles beyond the first few. */
export const MORE_ROLES: Record<string, Partial<CardDef>> = {
  Royal: { oracleText: 'Enchanted creature gets +1/+1 and has ward {1}.', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1, keywords: ['ward:{1}'] }] },
  Cursed: { oracleText: 'Enchanted creature is 1/1.', static: [{ kind: 'change', to: 'attached', power: 1, toughness: 1 }] },
  Virtuous: { oracleText: 'Enchanted creature gets +1/+1 for each enchantment you control.', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1, per: { n: 'count', q: 'q:{"t":["enchantment"],"ctl":"you"}' } }] },
  'Young Hero': {
    oracleText: 'Enchanted creature has "Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it."',
    static: [{
      kind: 'change', to: 'attached', text: 'Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it.',
      triggers: [{ on: 'attacks', who: 'self', if: { k: 'is', of: 'self', q: 'q:{"tmax":3}' }, text: 'Put a +1/+1 counter on it', effects: [{ kind: 'addCounters', target: 'self', count: 1 }] }],
    }],
  },
  Huntsman: {
    oracleText: 'Enchanted creature gets +1/+1 and has "{T}: Add {G}."',
    static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1 }, { kind: 'change', to: 'attached', text: '{T}: Add {G}.', mana: { colors: ['G'] } }],
  },
  Chef: {
    oracleText: 'Enchanted creature gets +1/+1 and has "Whenever this creature attacks, create a Food token."',
    static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1 }, {
      kind: 'change', to: 'attached', text: 'Whenever this creature attacks, create a Food token.',
      triggers: [{ on: 'attacks', who: 'self', text: 'Create a Food token', effects: [{ kind: 'namedToken', name: 'Food', count: 1 }] }],
    }],
  },
};
