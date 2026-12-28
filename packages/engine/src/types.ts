// Core types for the Magic TCG rules engine. The state is plain JSON so it can be
// serialized, sent over the wire after redaction, and resumed deterministically.

import type { Hold, RulesChoice, RulesCond, RulesEffect, RulesEvent } from './r2-rules.js';

export type PlayerId = 'p1' | 'p2';
export type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export type CardType = 'land' | 'creature' | 'artifact' | 'enchantment' | 'instant' | 'sorcery' | 'planeswalker';
export type Phase = 'setup' | 'play' | 'ended';
export type Step = 'upkeep' | 'draw' | 'main1' | 'beginCombat' | 'declareAttackers' | 'declareBlockers' | 'combatDamage' | 'endCombat' | 'main2' | 'end';
export type EndReason = 'life' | 'deckOut' | 'concede' | 'turnLimit' | 'effect';
export type Zone = 'library' | 'hand' | 'battlefield' | 'graveyard' | 'exile' | 'stack';

export type Keyword =
  | 'flying' | 'reach' | 'vigilance' | 'haste' | 'trample'
  | 'firstStrike' | 'doubleStrike' | 'deathtouch' | 'lifelink'
  | 'hexproof' | 'shroud' | 'defender' | 'menace' | 'flash'
  | 'indestructible' | 'prowess' | 'unblockable' | 'cantBlock'
  /** Damage dealt to it / by it is prevented. */
  | 'unharmed' | 'harmless'
  | 'cantAttack' | 'mustAttack' | 'doesntUntap' | 'blocksOnlyFlying' | 'uncounterable'
  /** Start your engines! */
  | 'startEngines'
  | 'fear' | 'intimidate' | 'shadow' | 'horsemanship' | 'skulk' | 'changeling' | 'infect' | 'wither'
  | 'plainswalk' | 'islandwalk' | 'swampwalk' | 'mountainwalk' | 'forestwalk'
  | 'proW' | 'proU' | 'proB' | 'proR' | 'proG'
  | 'noCombatDamage' | 'mustBlock' | 'mustBeBlocked' | 'lure' | 'cantAttackAlone' | 'cantBlockAlone' | 'flanking'
  /** Defender does not stop it attacking; it untaps in the other player's untap step too. */
  | 'ignoresDefender' | 'untapsEachTurn'
  /** Its activated abilities can't be activated (at all / unless they are mana abilities). */
  | 'noActivate' | 'noActivateNonMana'
  /** It can't crew Vehicles. */
  | 'cantCrew'
  | 'assignsToughness' | 'umbraArmor' | 'exileIfDies'
  /** Read by r2-amounts.ts. */
  | 'ascend' | 'storied' | 'splitSecond'
  /** May stay tapped in its controller's untap step; phases in and out; bands; can only attack alone; can't be regenerated / sacrificed. */
  | 'mayStayTapped' | 'phasing' | 'banding' | 'attacksAlone' | 'cantRegen' | 'noSpells' | 'attacksPlayer' | 'cantSacrifice'
  | ParamKeyword;

/**
 * Keywords with a parameter: a query as JSON, or a number. "pro" protection from; "hexfrom" can't be targeted by
 * opponents' matching sources, "shroudfrom" by anyone's; "cantBlock" can't block matching creatures; "notBy" / "onlyBy" what can('t) block it;
 * "minBlockers" / "maxBlockers"; "ward" a cost; "walk" landwalk of matching lands; "moreBlocks" can block that many more creatures;
 * "goaded" by that player ("you" in a static ability); "attackWith" / "blockWith" only attacks or blocks together with `n` others matching `q`.
 */
export type ParamKeyword = `${'pro' | 'hexfrom' | 'shroudfrom' | 'cantBlock' | 'notBy' | 'onlyBy' | 'minBlockers' | 'maxBlockers' | 'ward' | 'walk' | 'moreBlocks' | 'goaded' | 'attackWith' | 'blockWith' | 'lureBy' | 'helps'}:${string}`;

export type ManaColor = Color | 'C' | 'any';

export interface ManaProduction {
  /** Colours this source can produce. "any" = one mana of any colour. */
  colors: ManaColor[];
  /** Fixed output of more than one mana, e.g. ["C","C"]; `colors` then lists the distinct colours. */
  units?: Color2[];
  /** The source is sacrificed when tapped for mana (Treasure). */
  sacrifice?: boolean;
  /** This mana can't be spent to cast a nonartifact spell (Powerstone). */
  artifactOnly?: boolean;
  /** This many mana: all of one colour, or with `each` in any combination of `colors`. */
  count?: number;
  each?: boolean;
  same?: boolean;
  /** Multiplies the amount. */
  per?: Amt;
  /** Usable only while this holds. */
  if?: Cond;
  /** What it may be spent on, and what happens when it is. */
  only?: ManaLimit;
  rider?: ManaRider;
  /** `colors` are the ones these permanents (lands by default) could produce, or with `ofColors` have. */
  from?: { who: 'you' | 'opp' | 'any'; q?: QueryKind; attached?: boolean; colorsOnly?: boolean; ofColors?: boolean; /** One mana of each of those colours instead of any one of them. */ every?: boolean; /** Cards exiled with it, or in your graveyard. */ zone?: 'linked' | 'graveyard' };
  /** Other mana abilities of the same permanent with a plain {T} cost. */
  more?: ManaProduction[];
}

export type Color2 = Color | 'C';

/** Something mana can be spent on. */
export interface ManaPurpose {
  /** Casting a spell like this... */
  spell?: QueryKind;
  /** ...from there, or in this way, */
  way?: 'graveyard' | 'exile' | 'hand' | 'notHand' | 'kicked' | 'flashback' | 'faceDown' | 'notOwned' | 'second';
  /** ...with (or without) {X} in its cost, without any text, with this many colours. */
  x?: boolean; noX?: boolean; plain?: boolean; colors?: number;
  /** Activating an ability of a source like this, `named` like this (lower case). */
  ability?: QueryKind; named?: string;
  /** A cost that contains this symbol. */
  symbol?: string;
  special?: ('faceUp' | 'foretell' | 'cumulative' | 'unlock' | 'level')[];
}
/** Mana that may only be spent on some things, or not on some. */
export interface ManaLimit { for?: ManaPurpose[]; not?: ManaPurpose[] }
/** What happens when mana is spent on one of these purposes. */
export interface ManaRider {
  for?: ManaPurpose[];
  uncounterable?: boolean;
  /** The permanent it becomes gets this. */
  enters?: { plus1?: number; keywords?: Keyword[]; until?: 'endOfTurn' | 'yourNextTurn' };
  text?: string; targets?: TargetKind[]; effects?: Effect[];
}
/** Unspent mana that is not just mana. */
export interface TiedMana { c: Color2; only?: ManaLimit; rider?: ManaRider; src?: string; /** Lasts until end of turn. */ keep?: boolean; /** Where it came from: snow, Treasure, Cave. */ kinds?: string[] }

/**
 * Object filter used by targets, groups, costs, triggers and counts. Encoded in effect data as the
 * string `q:` + JSON so it can be used wherever a TargetKind or group name is expected.
 */
export interface Query {
  /** Targeting only: may be left out / must differ from the other targets. */
  opt?: boolean;
  diff?: boolean;
  /** Zone: battlefield (default), graveyard, or spells on the stack. */
  z?: 'gy' | 'stack';
  /** On the stack: abilities (whose source matches) instead of spells, or both. */
  abil?: 'activated' | 'triggered' | 'any' | 'spells';
  /** Any of these card types / all of these / none of these. */
  t?: string[]; all?: string[]; nt?: string[];
  /** Any of these subtypes / supertypes, or none of them. */
  st?: string[]; nst?: string[]; sup?: string[]; nsup?: string[];
  /** Any of these colours / none of these; colourless; multicoloured. */
  c?: Color[]; nc?: Color[]; cl?: boolean; mc?: boolean;
  k?: Keyword; nk?: Keyword;
  /** The k, nk, power and toughness limits only apply to the creatures of a mixed list ("artifact or creature with flying"). */
  lc?: boolean;
  pmin?: number; pmax?: number; tmin?: number; tmax?: number; mvmin?: number; mvmax?: number;
  tap?: boolean; atk?: boolean; blk?: boolean; tok?: boolean; ctr?: boolean;
  /** Attacks a player, not a planeswalker. */
  atkP?: boolean;
  /** Historic (artifact, legendary or Saga); was dealt damage this turn; entered this turn; has any counter. */
  hist?: boolean; hurt?: boolean; ent?: boolean; cnt?: boolean;
  /** Blocking the source, or blocked by it. */
  opposing?: boolean;
  /** Vehicles count as well as the types in `t`. */
  veh?: boolean;
  /** Controlled by the defending player. */
  def?: boolean;
  /** Owned by you / an opponent. */
  own?: 'you' | 'opp';
  /** Has a counter of this name on it ('any' = any counter at all). */
  cn?: string;
  /** Entered this turn / attacked this turn. */
  fresh?: boolean; raided?: boolean;
  /** Targeting only: may repeat the previous slot's choice, in order (dividing damage or counters); at most `rep` different ones. */
  rep?: number;
  /** Attached to the source. */
  att?: boolean;
  /** Has exactly this name. */
  nm?: string;
  /** Not the source itself. */
  oth?: boolean;
  /** Attacking, blockers have been declared, and it is not blocked. */
  unb?: boolean;
  /** Face down. */
  fd?: boolean;
  ctl?: 'you' | 'opp';
  /** Also allows players. */
  pl?: 'any' | 'opp';
  /** Enchanted / equipped / has any counter / modified (counter, Equipment, or its controller's Aura) / monocoloured. */
  ench?: boolean; eqp?: boolean; anyctr?: boolean; mod?: boolean; mono?: boolean;
  /** Any of these card names; not this name. */
  name?: string[];
  notName?: string;
  /** Has the same name as the source. */
  sameName?: boolean;
  /** No other permanent matching this has its name. */
  unlike?: QueryKind;
  /** A card in a graveyard that was put there this turn ('field': from the battlefield). */
  gyNow?: 'any' | 'field';
  /** Power greater ('gt') or less ('lt') than the source's. */
  pcmp?: 'gt' | 'lt';
  /** Target slots only: from the same graveyard as the first target. */
  one?: boolean;
  /** Matches at least one of these as well. */
  any?: Query[];
  /** Total power and toughness. */
  sizemin?: number; sizemax?: number;
  /** Shares a creature type (or a colour, a card type) with the source. */
  kin?: 'type' | 'color' | 'card' | 'name';
  /** Limits read from the game as the effect happens (only in the effects of a spell or ability, not in its targets). */
  lim?: { of: 'power' | 'toughness' | 'mv'; cmp: 'max' | 'min' | 'eq'; a: Amt }[];
  /** Target slots only: a limit equal to the X that was paid; a slot that is used when X is more than this; interchangeable with the slot before it. */
  xl?: { of: 'power' | 'toughness' | 'mv'; cmp: 'max' | 'min' | 'eq' };
  need?: number;
  same?: boolean;
  /** Target slots only: it shares a creature type with the first target, shares none, or has the same controller. */
  tie?: 'type' | 'noType' | 'ctl';
  /** Target slots only: open while this amount is more than `i` ("up to X target creatures, where X is ..."). */
  slot?: { a: Amt; i: number };
  /** Only in the effects of a spell or ability: shares its name, a colour or its mana value with that object; not one of the remembered (chosen) permanents. */
  like?: { of: 'name' | 'color' | 'mv' | 'type'; as: AmtObject | 'paid' };
  rest?: boolean;
  /** Has the greatest or least power (toughness, mana value) of all that match the rest of the query. */
  peak?: { of: 'power' | 'toughness' | 'mv'; how: 'max' | 'min' };
  /** Is (or is not) all five colours; power and toughness differ; toughness is greater than power; base power. */
  allc?: boolean; uneven?: boolean; tough?: boolean; bpow?: number;
  /** Not that object, in the effects of a spell or ability ("each other creature" after a target). */
  besides?: AmtObject;
  /** One of those objects, in the effects of a spell or ability. */
  among?: AmtObject[];
  /** Has toxic; dealt damage this turn; is goaded... as a flag. */
  tox?: boolean; dealt?: boolean;
  /** Attached to something like this. */
  hostq?: Query;
  /** Dealt damage to by the source this turn. */
  byme?: boolean;
  /** On the stack: it has exactly one target. */
  single?: boolean;
  /** On the stack: abilities instead of (or, with 'also', as well as) spells. */
  ab?: 'any' | 'activated' | 'triggered' | 'also' | 'loyalty';
  /** Exactly these permanents / none of these. */
  id?: string[]; nid?: string[];
  /** Suspected; the source and the creature it is paired with; not paired. */
  susp?: boolean; pair?: boolean; unpaired?: boolean;
  /** At least one of these matches as well / this one doesn't match. */
  or?: Query[]; not?: Query;
  /** Attacking and blocked; attacking alone; goaded; tapped or untapped since it attacked; attacked or blocked this turn. */
  blkd?: boolean; solo?: boolean; goad?: boolean; foughtNow?: 'attacked' | 'blocked' | 'any' | 'duel';
  /** Attacking a player rather than a planeswalker; attacked during its controller's last turn. */
  atPl?: boolean; lastAtk?: boolean;
  /** Enchanted by an Aura of the player asking; power equal to toughness; compared with a number; the one with the least or most among those that fit the rest. */
  auraBy?: boolean; ptEq?: boolean; /** Toughness greater than its power. */ tall?: boolean; cmpA?: { of: 'mv' | 'power' | 'toughness'; is: '<' | '<=' | '='; a: Amt }; extreme?: 'leastPower' | 'mostPower' | 'leastMv' | 'mostMv';
  /** Compared only with its controller's other permanents. */
  extremeOwn?: boolean;
  /** Shares a colour with the most common colour (or one tied for it) among all permanents; attached to the same thing as the source. */
  commonCol?: boolean; sameHost?: boolean;
  /** Controlled (or with false: not controlled) by the player this is attached to, or who controls what it is attached to. */
  ctlHost?: boolean;
  /** How it stands to another object: '@self', '@host', or an id ('@chosen0' and the like are filled in as an effect happens). */
  rel?: { is: Relation; to: string }[];
  /** Mana value or power compared with X of the spell or ability ('=' or '<='). */
  xv?: { of: 'mv' | 'power'; is: '=' | '<=' };
  /** Has {X} in its mana cost. */
  xcost?: boolean;
  /** Saddled now; its controller's Ring-bearer; crewed or saddled the source this turn. */
  saddled?: boolean; bearer?: boolean; helped?: boolean;
  /** Enchanted or equipped. */
  dressed?: boolean;
  /** Has a Phyrexian symbol in its mana cost. */
  sym?: 'P';
}
export type QueryKind = `q:${string}`;
export type Relation = 'blocking' | 'blockedBy' | 'foughtWith' | 'blockedNow' | 'blockedByNow' | 'is' | 'controlledBy' | 'sharesType' | 'sharesColor' | 'sameName' | 'attachedTo' | 'not' | 'powerUpTo' | 'powerBelow' | 'mvUpTo' | 'shareCardType' | 'shareArtifactOrCreature';

/** A number read from the game; effects multiply their printed amount by it. */
export type Amt =
  /** `whose: 'them'`: "you" in the query is the player the event is about. */
  | { n: 'count'; q: QueryKind; whose?: 'them' }
  | { n: 'power' | 'toughness' | 'mv' | 'counters'; of: AmtObject }
  /** X of the spell that caused the trigger. */
  | { n: 'castX' }
  | { n: 'x' } | { n: 'named'; name: string } | { n: 'event' }
  /** How many of these objects match, or a value of theirs added up / the greatest one / the number of card types among them. */
  | { n: 'objs'; of: ObjectsOf; q?: QueryKind; sum?: 'power' | 'toughness' | 'mv' | 'counters'; best?: boolean; types?: boolean; /** Only those of this player. */ whose?: EffectTarget }
  /** 1 if this holds, otherwise 0: "for each opponent who controls ...". */
  | { n: 'truth'; if: Cond }
  /** Permanents that died, entered, were sacrificed or put into a graveyard this turn under a player's control and match the query. */
  | { n: 'log'; ev: 'died' | 'in' | 'sac' | 'toGy'; who: 'you' | 'opp' | 'any'; q?: QueryKind }
  | { n: 'hand'; who: 'you' | 'opponent' }
  /** A tally of this turn (see TurnFact). */
  | { n: 'turn'; f: TurnFact; who: 'you' | 'opp' | 'any' }
  /** Creatures blocking the source, less `over`. */
  | { n: 'blockers'; over?: number }
  /** The cards in hand, life, or half the life (rounded up) of the player the event is about. */
  | { n: 'theirHand' | 'theirLife' | 'theirHalfLife' }
  /** a - b (never below 0); a plain number is itself. */
  | { n: 'minus'; a: Amt | number; b: Amt | number }
  | { n: 'const'; v: number }
  | { n: 'sum' | 'max' | 'min'; all: Amt[] }
  | { n: 'times'; a: Amt; by: number }
  | { n: 'half'; a: Amt; up?: boolean }
  | { n: 'life' | 'handOf' | 'library' | 'graveyard' | 'poison' | 'experience'; who: EffectTarget }
  /** Largest or summed value among matching permanents. */
  | { n: 'greatest' | 'total'; of: 'power' | 'toughness' | 'mv' | 'counters'; q: QueryKind }
  /** How many different names, powers or colours matching permanents have. */
  | { n: 'distinct'; of: 'name' | 'power' | 'color' | 'mv'; q: QueryKind }
  /** Mana spent on the spell the event is about. */
  | { n: 'castMana' }
  /** How many colours an object has; `a` read for each permanent a static ability affects ('self' is that permanent). */
  | { n: 'colorsOf'; of: AmtObject } | { n: 'own'; a: Amt }
  /** Mana symbols of a colour in the mana costs of an object, or of all matching permanents. */
  | { n: 'pips'; c: Color; of?: AmtObject; q?: QueryKind }
  /** The difference between two amounts. */
  | { n: 'gap'; a: Amt; b: Amt }
  /** Your speed; how often the Ring has tempted you. */
  | { n: 'speed' } | { n: 'ringTempted' }
  | { n: 'devotion'; c: Color[] } | { n: 'domain' } | { n: 'party' }
  /** The greatest number of matching creatures with a creature type in common. */
  | { n: 'commonType'; q: QueryKind }
  /** 1 while this holds, otherwise 0. */
  | { n: 'when'; if: Cond }
  /** Card types among cards in your graveyard. */
  | { n: 'cardTypes' }
  /** Matching spells cast this turn. */
  | { n: 'spells'; q: QueryKind; who: 'you' | 'opp' | 'any' }
  /** What earlier effects of the same spell or ability really did ("... this way"). */
  | { n: 'done'; what: DoneFact }
  /** How many times an optional cost (by its name) was paid. */
  | { n: 'used'; name: string }
  /** Mana spent to cast it: all of it, of one colour, or the number of different colours. */
  | { n: 'spent'; of?: 'subject' | 'chosen0'; /** Also: mana of any colour, or the most of one colour. */ c?: Color2 | 'colors' | 'colored' | 'same'; /** Mana from such a source only. */ from?: string; /** Count two of them as one. */ pairs?: boolean }
  /** Unspent mana you have. */
  | { n: 'unspent'; c?: Color }
  /** Permanents sacrificed (or cards discarded...) to pay the cost. */
  | { n: 'paid'; of: 'power' | 'toughness' | 'mv' | 'count' | /** What it counts for when it stations. */ 'station' }
  /** Named counters on an object, or on all matching ones ('any' = every kind). */
  | { n: 'countersOn'; name: string; of: AmtObject | QueryKind }
  /** Attachments of these subtypes on the source ('self') or on what it is attached to. */
  | { n: 'attachments'; on: 'self' | 'host'; st: string[] }
  /** Remembered cards matching `q` (with `all`, everything revealed until them): how many, or the total of a characteristic. */
  | { n: 'mem'; q?: QueryKind; sum?: 'mv' | 'power' | 'toughness'; all?: boolean; /** All cards looked at, not only the ones taken since. */ seen?: boolean }
  /** Cards still in exile that were exiled with the source. */
  | { n: 'linkedCards' }
  /** Coins won or lost by the last flip, the last die roll, votes for an option. */
  | { n: 'wins' } | { n: 'losses' } | { n: 'rolled' } | { n: 'votes'; i: number }
  /** Matching cards in that player's zone; matching permanents that player controls. */
  | { n: 'cardsIn'; zone: 'hand' | 'graveyard' | 'library' | 'exile'; of: EffectTarget; q?: QueryKind }
  | { n: 'controls'; of: EffectTarget; q: QueryKind }
  /** a * times + plus. */
  | { n: 'plus'; a: Amt; plus: number; times?: number };

/**
 * Things counted each turn for each player: life gained and lost, permanents that left, creatures that died,
 * permanent cards put into the graveyard, cards that left it, crimes, cards drawn and discarded, sacrifices, tokens made,
 * spells cast (all, creature, noncreature, instant or sorcery, from hand) and permanents entered by type.
 */
export type TurnFact =
  | 'gained' | 'lost' | 'left' | 'died' | 'descended' | 'gyLeft' | 'crime' | 'drawn' | 'discarded' | 'sacrificed' | 'tokens'
  | 'cast' | 'castCreature' | 'castNoncreature' | 'castSpell' | 'castHand'
  | 'in' | 'inCreature' | 'inArtifact' | 'inEnchantment' | 'inLand' | 'inNonland' | 'leftNonland' | 'attackers'
  /** Sacrificed permanents by type (lower case), creatures that left, creature cards put into your graveyard, spells cast for a warp cost, noncombat damage taken. */
  | `sac:${string}` | 'leftCreature' | 'gyCreature' | 'warped' | 'noncombat';

export type AmtObject = 'self' | 'subject' | 'attachedTo' | 'chosen0' | 'chosen1' | 'chosen2';
export type DoneFact = 'destroyedYours' | 'destroyedTheirs' | 'lifeLost' | 'lifeGained' | 'damage' | 'discarded' | 'milled' | 'left' | 'destroyed' | 'counters' | 'drawn'

export type Cond =
  | { k: 'kicked' } | { k: 'yourTurn' } | { k: 'died' } | { k: 'attacked' }
  /** You attacked with a creature of one of these types this turn. */
  | { k: 'attackedAs'; st: string[] }
  | { k: 'count'; q: QueryKind; min?: number; max?: number }
  | { k: 'life'; min?: number; max?: number }
  | { k: 'hand'; max: number }
  | { k: 'recent' } | { k: 'evolve' } | { k: 'attacking' } | { k: 'oppLife'; max: number } | { k: 'oppDamaged' } | { k: 'monarch' }
  /** Named counters on the source. */
  | { k: 'counters'; name: string; min?: number; max?: number }
  | { k: 'energy'; min: number }
  /** The source entered the battlefield this turn. */
  | { k: 'entered' }
  | { k: 'turn'; f: TurnFact; who: 'you' | 'opp' | 'any'; min?: number; max?: number }
  /** The source was cast (from hand). */
  | { k: 'wasCast'; hand?: boolean }
  /** Your creatures' total power; you control creatures with this many different powers. */
  | { k: 'totalPower'; min: number; atk?: boolean } | { k: 'powers'; min: number }
  /** Card types among cards in your graveyard. */
  | { k: 'delirium'; min: number }
  /** A comparison of two amounts: a > b, or a >= b with `eq`. */
  | { k: 'more'; a: Amt; b: Amt; eq?: boolean }
  /** Before attackers are declared on your turn; the source attacked (or blocked) this turn. */
  | { k: 'beforeAttack' } | { k: 'iAttacked'; orBlocked?: boolean }
  /** Cards in the hand of the player the event is about. */
  | { k: 'theirHand'; min?: number; max?: number }
  /** The event is about a creature the source dealt damage to this turn. */
  | { k: 'hurtByMe' }
  /** The source is on the battlefield under your control. */
  | { k: 'here' }
  /** A number read from the game, compared with fixed numbers or (with `cmp`) relative to another one. */
  | { k: 'amt'; a: Amt; min?: number; max?: number; cmp?: Amt }
  /** You control at least `n` matching permanents with the same name as one another. */
  | { k: 'alike'; q: QueryKind; n: number }
  /** At least one (or between `min` and `max`) of these objects match. */
  | { k: 'objs'; of: ObjectsOf; q?: QueryKind; min?: number; max?: number }
  /** You, an opponent, or the player the event is about: has the initiative, is the monarch, has completed a dungeon, or it is their turn. */
  /** The source has done what `markOnce` marks this turn; with `n` exactly that often. */
  | { k: 'onceDone'; key: string; n?: number }
  | { k: 'status'; what: 'initiative' | 'monarch' | 'dungeon' | 'turn'; who: 'you' | 'opp' | 'them' }
  /** What the spell or ability that caused the trigger targets: something matching `q`, the source (`me`) or you; with `only` nothing else, and `one`: a single object. */
  | { k: 'aims'; q?: QueryKind; me?: boolean; you?: boolean; players?: boolean; only?: boolean }
  | { k: 'step'; at: Step[] }
  /** Before attackers are declared, on any turn. */
  | { k: 'beforeAttacks' }
  /** You played a land this turn; this ability is resolving for the nth time this turn. */
  | { k: 'playedLand' } | { k: 'resolvedNth'; n: number; orMore?: boolean }
  /** Your speed can still go up. */
  | { k: 'mayAccelerate' }
  /** You have the initiative; you have completed a dungeon. */
  | { k: 'hasInitiative' } | { k: 'doneDungeon' }
  /** You were not the starting player. */
  | { k: 'wentSecond' }
  /** Never true here (a commander is needed). */
  | { k: 'never' }
  /** An object the ability knows about matches, as it is or last was. */
  | { k: 'is'; of: AmtObject; q: QueryKind }
  | { k: 'and'; all: Cond[] } | { k: 'or'; any: Cond[] }
  /** Spells cast last turn: by everyone together at most `max`, or by one player at least `min`. */
  | { k: 'lastTurnSpells'; min?: number; max?: number }
  /** Day or night; neither when `is` is left out. */
  | { k: 'day'; is?: 'day' | 'night' }
  /** The source has a designation such as "prepared". */
  | { k: 'mark'; name: string }
  /** An optional cost or way of casting (by its name) was used. */
  | { k: 'used'; name: string; min?: number }
  | { k: 'spent'; c: Color; min: number }
  /** Zone it was cast from; 'any' = it was cast at all. */
  | { k: 'castFrom'; zone: 'hand' | 'graveyard' | 'exile' | 'any'; /** Asked of the permanent the event is about. */ of?: 'subject' }
  /** You have cast at least this many spells this turn. */
  | { k: 'castCount'; min: number }
  /** A creature with one of these subtypes dealt combat damage to a player under your control this turn. */
  | { k: 'hitBy'; st: string[] }
  /** The game is in one of these steps; `blocked` = blockers have (not) been declared this combat. */
  | { k: 'during'; steps?: Step[]; blocked?: boolean }
  /** The source is attached to something. */
  | { k: 'attached' }
  /** Blockers have been declared this combat, on your turn. */
  | { k: 'blocksDone' }
  /** This card was discarded this turn. */
  | { k: 'discardedNow' }
  | { k: 'noPlus' } | { k: 'noMinus' } | { k: 'not'; c: Cond }
  /** The source, or what it is attached to, matches. */
  | { k: 'self' | 'host'; q: QueryKind }
  | RulesCond
  /** The source card is in its owner's graveyard. */
  | { k: 'inGraveyard' }
  /** The remembered card is still in this zone. */
  /** You have the city's blessing or an enduring story; the source is paired. */
  | { k: 'honor'; name: string } | { k: 'paired' }
  /** That object is the source itself. */
  | { k: 'isSource'; of: AmtObject }
  /** How often this has been counted this turn (see `countUse`). */
  | { k: 'uses'; key: string; min?: number; max?: number }
  /** That permanent, still on the battlefield, matches when read with the source. */
  | { k: 'objFits'; of: AmtObject; q: QueryKind }
  /** What was chosen as the source entered includes this. */
  | { k: 'chose'; v: string }
  | { k: 'memIn'; zone: 'library' | 'exile' | 'hand' | 'graveyard' | 'aside' }
  /** A remembered card shares a creature type with the source. */
  | { k: 'sharesType' }
  /** An object of this ability, as it is or last was, has these printed qualities. */
  | { k: 'objIs'; of: 'self' | 'paid' | 'subject' | 'mem' | 'chosen0' | 'chosen1' | 'chosen2'; q: QueryKind };

export type TargetKind =
  | 'anyTarget' | 'creature' | 'creatureYouControl' | 'opponentCreature' | 'otherCreature'
  | 'nonblackCreature' | 'nonartifactCreature' | 'nonartifactNonblackCreature'
  | 'artifact' | 'enchantment' | 'artifactOrEnchantment' | 'permanent' | 'nonlandPermanent' | 'nonlandPermanentYouControl'
  | 'permanentYouControl' | 'land'
  | 'player' | 'opponent' | 'anyPlayer'
  | 'spell' | 'creatureSpell' | 'noncreatureSpell'
  | 'creatureInYourGraveyard' | 'instantOrSorceryInYourGraveyard' | 'creatureInAnyGraveyard'
  | QueryKind;

export interface TargetSpec {
  /** Which part of the card uses this target: its spell effect or its enter-the-battlefield trigger. */
  for: 'spell' | 'etb';
  kind: TargetKind;
}

export type EffectTarget =
  | 'you' | 'chosen0' | 'chosen1' | 'chosen2' | 'chosen3' | 'chosen4' | 'chosen5' | 'chosen6' | 'chosen7' | 'self' | 'triggerCreature'
  | 'opponent' | 'eachOpponent' | 'eachPlayer' | 'triggerPlayer'
  /** The player who is not the first target. */
  | 'otherThan0'
  | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject'
  /** Owners, where that may be another player. */
  | 'ownerOf0' | 'ownerOf1' | 'ownerOfSubject'
  /** The defending player in this combat. */
  | 'defender'
  /** The player an `eachDoes` effect is currently about. */
  | 'each'
  /** The player this is attached to, or who controls what it is attached to. */
  | 'hostPlayer';

/** Limits a group (a query) to permanents one player controls: "each creature target player controls". */
export interface Side { side?: EffectTarget }

export type PermanentEffectTarget =
  | 'chosen0' | 'chosen1' | 'chosen2' | 'chosen3' | 'chosen4' | 'chosen5' | 'chosen6' | 'chosen7' | 'self' | 'triggerCreature'
  | 'allCreatures' | 'allOtherCreatures' | 'eachCreature' | 'opponentsCreatures' | 'creaturesYouControl' | 'otherCreaturesYouControl'
  | 'allArtifacts' | 'allEnchantments' | 'allNonlandPermanents' | 'subject' | 'attachedTo' | 'mem' | QueryKind
  /** The attachments of an object with these subtypes: "worn:chosen0:Equipment+Aura". */
  | `worn:${string}:${string}`
  /** One particular permanent: "$by" in a granted ability is the permanent that grants it. */
  | `id:${string}`;

/** Further ways to describe created tokens. */
export interface TokenExtras {
  /** Exactly these card types (instead of a creature, with `artifact` and `enchantment`), and further supertypes. */
  types?: CardType[]; supers?: string[];
  /** Power and toughness read separately from the game; each replaces the printed number. */
  sizes?: { power?: Amt; toughness?: Amt };
  /** An Aura or Equipment token enters attached to each of these. */
  attachTo?: PermanentEffectTarget;
  /** Like `note`, but together with the tokens remembered before. */
  noteMore?: boolean;
}

/** `per` multiplies the printed number by a value read from the game. */
export type Effect =
  | { kind: 'damage'; target: PermanentEffectTarget | 'opponent' | 'hostPlayer' | 'eachOpponent' | 'eachPlayer' | 'you' | 'triggerPlayer' | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject' | 'attacked' | 'subjectAttacked' | 'defender'; amount: number; per?: Amt; from?: 'chosen0' | 'chosen1' | 'subject' | `id:${string}`; exile?: boolean } & Side
  | { kind: 'destroy'; target: PermanentEffectTarget; noRegen?: boolean } & Side
  | { kind: 'exile'; target: PermanentEffectTarget; controllerGainsLife?: boolean; untilLeaves?: boolean } & Side
  | { kind: 'returnToHand'; target: PermanentEffectTarget } & Side
  | { kind: 'toLibrary'; target: PermanentEffectTarget; top?: boolean; shuffle?: boolean }
  | { kind: 'pump'; target: PermanentEffectTarget; power: number; toughness: number; keywords?: Keyword[]; duration?: 'endOfTurn' | 'yourNextTurn'; per?: Amt } & Side
  /** `stun`: it does not untap in its next untap step; with `keep` that is all that happens. */
  | { kind: 'tap'; target: PermanentEffectTarget; stun?: boolean; keep?: boolean } & Side
  | { kind: 'untap'; target: PermanentEffectTarget } & Side
  | { kind: 'addCounters'; target: PermanentEffectTarget; count: number; per?: Amt }
  | { kind: 'fight'; a: 'chosen0' | 'chosen1' | 'self' | 'subject' | 'attachedTo'; b: 'chosen0' | 'chosen1' | 'subject' }
  | { kind: 'draw'; player: EffectTarget; count: number; per?: Amt }
  | { kind: 'discard'; player: EffectTarget; count: number; per?: Amt; random?: boolean }
  | { kind: 'gainLife'; player: EffectTarget; amount: number; per?: Amt }
  | { kind: 'loseLife'; player: EffectTarget; amount: number; per?: Amt }
  | { kind: 'mill'; player: EffectTarget; count: number; per?: Amt; exile?: boolean }
  | { kind: 'scry'; player: EffectTarget; count: number; per?: Amt; surveil?: boolean }
  | { kind: 'createTokens'; /** Later effects speak of these tokens ('mem'). */ note?: boolean; attachSource?: boolean; count: number; power: number; toughness: number; colors: Color[]; subtypes: string[]; name?: string; keywords?: Keyword[]; artifact?: boolean; enchantment?: boolean; /** Equipment and Vehicles. */ noncreature?: boolean; /** Lands; snow ones. */ land?: boolean; snow?: boolean; tapped?: boolean; attacking?: boolean; per?: Amt; forPlayer?: EffectTarget; abilities?: TokenAbilities; text?: string; hasteNow?: boolean; atEnd?: 'sacrifice' | 'exile'; endAt?: DelayedAt; perPower?: Amt; legendary?: boolean } & TokenExtras
  | { kind: 'namedToken'; name: 'Treasure' | 'Food' | 'Clue' | 'Blood' | 'Gold' | 'Map' | 'Lander' | 'Junk' | 'Mutagen' | 'Powerstone' | 'Vibranium' | 'Heartwood' | 'Shard' | 'Incubator'; count: number; noteMore?: boolean; note?: boolean; tapped?: boolean; per?: Amt; forPlayer?: EffectTarget }
  | { kind: 'searchLand'; count: number; tapped: boolean; oneToHand?: boolean }
  | { kind: 'search'; q: QueryKind; count: number; to: 'hand' | 'battlefield' | 'top'; tapped?: boolean; /** Another player searches their own library. */ who?: EffectTarget }
  /** `reveal`: everyone sees all of them, or just the cards taken. */
  | { kind: 'dig'; count: number; take: number; q?: QueryKind; rest: 'bottom' | 'graveyard' | 'top'; optional?: boolean; reveal?: 'all' | 'taken' }
  | { kind: 'counterSpell'; target: 'chosen0' | 'subject'; exile?: boolean }
  | { kind: 'counterUnlessPay'; target: 'chosen0' | 'subject'; amount: number; cost?: string; per?: Amt }
  | { kind: 'returnFromGraveyardToHand'; target: 'chosen0' }
  | { kind: 'fromGraveyard'; exileIfLeaves?: boolean; target: 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'subject'; to: 'hand' | 'battlefield' | 'exile' | 'libraryTop' | 'libraryBottom'; transformed?: boolean; tapped?: boolean; counters?: number; ownerControls?: boolean; haste?: boolean; with?: { name: string; count: number } }
  | { kind: 'exileGraveyard'; player: EffectTarget }
  | { kind: 'sacrifice'; target: PermanentEffectTarget }
  /** The player chooses permanents they control and sacrifices them (or does something else with them). */
  | { kind: 'edict'; /** Only among those with the greatest power or mana value. */ top?: 'power' | 'mv'; player: EffectTarget; q: QueryKind; count: number; act?: PickAct; per?: Amt; upTo?: boolean; any?: boolean; /** Remember what was sacrificed, whoever did it (amount 'paid'). */ note?: boolean; /** For the act 'attach': what they are attached to. */ host?: PermanentEffectTarget }
  | { kind: 'attach'; target: PermanentEffectTarget }
  | { kind: 'gainControl'; target: PermanentEffectTarget; untilEndOfTurn?: boolean } & Side
  | { kind: 'loseGame'; player: EffectTarget }
  | { kind: 'setLife'; player: EffectTarget; amount: number }
  | { kind: 'regenerate'; target: PermanentEffectTarget }
  | { kind: 'addMana'; mana: Color2[]; per?: Amt; player?: EffectTarget; only?: ManaLimit; rider?: ManaRider; /** Lasts until end of turn. */ keep?: boolean }
  /** `who` decides (and pays) instead of the controller. */
  /** Add mana whose colours are chosen as it is made. */
  | { kind: 'manaChoice'; m: ManaProduction; keep?: boolean; player?: EffectTarget }
  | { kind: 'may'; prompt: string; cost?: string; who?: EffectTarget; effects: Effect[]; otherwise?: Effect[] }
  /** `who` may pay; `effects` happen if they do not, `then` if they do. */
  | { kind: 'unless'; who: EffectTarget; pay: Payment; prompt: string; effects: Effect[]; then?: Effect[] }
  /** Do the effects once for each of these players in turn order, as the player the event is about. */
  | { kind: 'forPlayers'; who: EffectTarget; effects: Effect[]; /** That player does all of it: they are "you" in the effects. */ act?: boolean }
  /** Used by forPlayers: change (or restore) the player the event is about. */
  | { kind: 'asPlayer'; player?: PlayerId; be?: PlayerId }
  /** A choice made as the effect happens. */
  | { kind: 'choose'; who?: EffectTarget; prompt: string; options: { text: string; effects: Effect[]; if?: Cond }[] }
  /** "When you do, ...": a triggered ability of its own, with targets chosen as it goes on the stack. */
  | { kind: 'reflex'; text: string; targets?: TargetKind[]; upTo?: boolean; effects: Effect[] }
  | { kind: 'removeFromCombat'; target: PermanentEffectTarget }
  /** It does not untap during its controller's next untap step. */
  | { kind: 'skipUntap'; target: PermanentEffectTarget }
  /** The target blocks the source this turn if able. */
  | { kind: 'provoke'; target: 'chosen0' | 'subject' }
  /** The target can't block the source this turn. */
  | { kind: 'cantBlockMe'; target: PermanentEffectTarget }
  | { kind: 'cond'; if: Cond; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'delay'; effects: Effect[]; at?: DelayedAt; /** X in those effects is this amount, read now. */ fix?: Amt }
  /** They lose all unspent mana. */
  | { kind: 'emptyMana'; player: EffectTarget }
  /** As much again of every kind of unspent mana you have. */
  | { kind: 'doubleMana' }
  /** What tapping the source for the mana just made adds. Appended by the engine. */
  | { kind: 'tapExtra' }
  /** The other player gains control of it. */
  | { kind: 'giveAway'; target: PermanentEffectTarget; /** The opponent who gets it (the only one, if left out). */ to?: 'chosen0' }
  /** The permanent the spell of this event becomes enters with more +1/+1 counters or gains keywords. */
  | { kind: 'spellEnters'; plus1?: number; per?: Amt; keywords?: Keyword[]; until?: 'endOfTurn' | 'yourNextTurn' }
  /** Counts resolutions of this ability for `resolvedNth`. */
  | { kind: 'noteResolved'; key: string }
  | { kind: 'fog' }
  | { kind: 'prevent'; target: EffectTarget | QueryKind; amount: number; per?: Amt }
  /** Put named counters on the source, or on `target`. */
  | { kind: 'named'; name: string; count: number; per?: Amt; target?: PermanentEffectTarget }
  /** Double (or triple...) the number of +1/+1 counters, or of a named one ('any' = each kind). */
  | { kind: 'doubleCounters'; target: PermanentEffectTarget; name?: string }
  /** Move counters between permanents; the source may already have left. `count` missing = all of them, `name` missing = +1/+1, 'any' = every kind. */
  | { kind: 'moveCounters'; from: PermanentEffectTarget; to: PermanentEffectTarget; name?: string; count?: number }
  | { kind: 'removeCounters'; target: PermanentEffectTarget; name: string }
  | { kind: 'playerCounters'; player: EffectTarget; name: 'poison' | 'experience'; count: number; per?: Amt }
  | { kind: 'proliferate' } | { kind: 'populate'; how?: { tapped?: boolean; attacking?: boolean; haste?: boolean } }
  | { kind: 'amass'; subtype: string; count: number; per?: Amt }
  | { kind: 'bolster'; count: number; per?: Amt }
  | { kind: 'explore'; target: PermanentEffectTarget }
  | { kind: 'connive'; target: PermanentEffectTarget; count: number; per?: Amt }
  | { kind: 'incubate'; count: number; per?: Amt }
  /** Each target place stands for one damage or one counter; the same target may fill several. */
  | { kind: 'divide'; what: 'damage' | 'counters'; targets: PermanentEffectTarget[]; name?: string }
  /** Cumulative upkeep: add an age counter, then pay the cost once per age counter or sacrifice it. */
  | { kind: 'cumulative'; cost?: string; life?: number; /** Or something done, or paid, once for each age counter. */ does?: Effect[]; pay?: Payment; text?: string }
  /** Turn into another card definition for good (an Incubator transforms). */
  | { kind: 'become'; def: 'phyrexian' }
  /** Exchange power and toughness, or set them, until end of turn. */
  | { kind: 'switchPT'; target: PermanentEffectTarget }
  | { kind: 'basePT'; target: PermanentEffectTarget; power?: number; toughness?: number; per?: Amt }
  /** Create an Aura token attached to a creature. */
  | { kind: 'roleToken'; role: string; target: PermanentEffectTarget }
  /** Pay {X}: choose X, then the effects use it. */
  | { kind: 'payX'; prompt: string; cost: string; effects: Effect[]; /** X energy instead of mana. */ energy?: boolean }
  | { kind: 'energy'; count: number; per?: Amt; player?: 'opponent' }
  /** Change your speed, if you have any. */
  | { kind: 'speed'; count: number; per?: Amt; player?: 'opponent' }
  /** The Ring tempts you; and the event after a Ring-bearer was chosen. */
  | { kind: 'ringTempts' } | { kind: 'ringTempted' }
  /** It becomes saddled until end of turn; the source became crewed. */
  | { kind: 'saddle'; target: PermanentEffectTarget } | { kind: 'crewed' }
  /** Attach these permanents to another one, where that is possible; or take them off what they are on. */
  | { kind: 'attachThese'; what: PermanentEffectTarget; to: PermanentEffectTarget } | { kind: 'unattach'; target: PermanentEffectTarget; st?: string[] }
  | { kind: 'monarch' }
  /** With `until`, a triggered ability that only lasts for a while. */
  | { kind: 'emblem'; text: string; name?: string; until?: 'endOfTurn' | 'yourNextTurn'; player?: EffectTarget; triggers?: TriggerDef[]; static?: StaticEffect[]; /** Multiplies the cost change of its first static, read as this happens. */ scale?: Amt }
  /** Until end of turn it is also a creature with this size (its printed size when omitted). */
  /** Until end of turn it has another colour, base size or set of abilities; see layers.ts. */
  | { kind: 'change'; target: PermanentEffectTarget; change: Omit<ChangeStatic, 'kind' | 'to' | 'if' | 'per'> }
  | { kind: 'animate'; target: PermanentEffectTarget; power?: number; toughness?: number; keywords?: Keyword[]; subtypes?: string[]; colors?: Color[]; artifact?: boolean; duration?: 'yourNextTurn' | 'permanent'; lasting?: boolean }
  | { kind: 'copyToken'; /** The token is this printed card ("create a Black Lotus token"), not a copy of something in the game. */ printed?: CardDef; forPlayer?: EffectTarget; noteMore?: boolean; of: ObjectsOf; count: number; haste?: boolean; exileAtEnd?: boolean; atEnd?: 'sacrifice'; tapped?: boolean; except?: CopyExcept; attacking?: boolean; per?: Amt }
  /** You choose a matching card from that player's hand. */
  | { kind: 'handPick'; player: EffectTarget; q?: QueryKind; exile?: boolean }
  | { kind: 'extraTurn'; player?: EffectTarget }
  /** Exile cards from the top of your library; you may play them until end of turn (or your next turn's end). */
  | { kind: 'impulse'; count: number; next?: boolean }
  | { kind: 'shuffle'; player: EffectTarget }
  /** Turn a double-faced permanent over (or flip a flip card). */
  | { kind: 'transform'; target: PermanentEffectTarget }
  /** Exile the source, then return it to the battlefield transformed. `fromExile`: it was already exiled as a cost. */
  | { kind: 'flickerBack'; ownerControls?: boolean; fromExile?: boolean }
  | { kind: 'setDay'; to: 'day' | 'night' }
  /** Set a designation of the source: class level, solved, prepared. */
  | { kind: 'mark'; name: string; to: number }
  /** Unlock a door of the source Room. */
  | { kind: 'unlock'; door: 1 | 2 }
  /** Choose a colour, type...; "$color" and the like in the effects then stand for it. */
  | { kind: 'nameChoice'; what: EntryChoice; effects: Effect[] }
  | ZoneEffect
  | R2Effect
  | R2TokenEffect
  /** Top cards of your library onto the battlefield face down (cloak: with ward {2}; dread: one of the top two). */
  | { kind: 'manifest'; count: number; cloak?: boolean; dread?: boolean; /** Attach the source to it. */ attach?: boolean; per?: Amt }
  /** Cast a card now: `id`, or the source card. Free without `cost`. If it is not cast it goes to `else`. */
  | { kind: 'castNow'; id?: string; cost?: string; pay?: AbilityCost; else?: 'graveyard' | 'hand'; haste?: boolean; step?: CastNowStep }
  /** Exile from the top until a cheaper nonland card (discover: mana value at most `discover`), then maybe cast it. */
  | { kind: 'cascade'; discover?: number; per?: Amt }
  /** Those exiled cards that are still there go to the bottom of your library in a random order. */
  | { kind: 'restBottom'; ids: string[] }
  /** Take a time counter off the suspended source; it is cast when none are left. */
  | { kind: 'suspendTick' }
  /** Put the source from your hand onto the battlefield tapped and attacking. */
  | { kind: 'ninja' }
  /** Exile the source; it may be cast again on a later turn. */
  | { kind: 'warpExile' }
  /** The source stops being a creature while attached (reconfigure), or is itself again. */
  | { kind: 'reconfigure'; off?: boolean }
  | RulesEffect
  | { kind: 'noop' };

/** What a chosen permanent is made to do by `edict`. */
export type PickAct = 'hand' | 'tap' | 'untap' | 'exile' | 'counter' | 'destroy' | 'bury'
  /** Attach it to `host`; make it your Ring-bearer; only remember it for the effects after this ('mem'). */
  | 'attach' | 'bearer' | 'note';

/** When a delayed effect happens: the next end step (default), any upkeep, your next upkeep, the end of combat, your next end step. */
export type DelayedAt = 'upkeep' | 'yourUpkeep' | 'endCombat' | 'yourEnd' | 'combat' | 'nextTurnEnd'
  /** Your next main phase; your next first main phase. */
  | 'yourMain' | 'yourFirstMain';

/** Something a player may do or pay while an effect resolves. Exactly one field is set. */
export interface Payment {
  /** Mana, life or energy that must be paid as well as the rest. */
  with?: Payment;
  /** Put this many -1/-1 counters on a creature you control. */
  blight?: number;
  mana?: string;
  /** With `mana`: artifacts and creatures may be tapped to help. */
  waterbend?: boolean;
  life?: number;
  energy?: number;
  /** The amount of energy, worked out when the payment is offered. */
  energyPer?: Amt;
  sacSelf?: boolean;
  sac?: { q: QueryKind; count: number };
  /** Return permanents to hand / tap them. */
  bounce?: { q: QueryKind; count: number };
  tap?: { q: QueryKind; count: number };
  discard?: { q?: QueryKind; count: number; random?: boolean };
  /** Exile cards from the player's graveyard. */
  gy?: { q?: QueryKind; count: number };
}

/** Where cards go. 'library' shuffles them in; 'none' only remembers them. */
export type Dest = 'hand' | 'battlefield' | 'graveyard' | 'discard' | 'exile' | 'top' | 'bottom' | 'bottomRandom' | 'library' | 'second' | 'none';
/** How cards enter the battlefield. */
export interface EnterHow {
  tapped?: boolean;
  attacking?: boolean;
  /** +1/+1 counters. */
  counters?: number;
  named?: { name: string; count: number };
  haste?: boolean;
  /** Under its owner's control instead of yours. */
  ownerControls?: boolean;
  exileIfLeaves?: boolean;
  /** An Aura or Equipment enters attached to this. */
  attach?: 'self' | 'subject' | 'chosen0' | 'chosen1';
  /** The permanent `attach` stands for ('' when it is gone). Filled in by the engine. */
  host?: string;
  /** How the spell that becomes this was cast. Filled in by the engine. */
  cast?: { x?: number; kicked?: boolean; wasCast?: 'hand' | 'other'; used?: string[]; spent?: string; spentKinds?: string[]; from?: Zone; item?: StackItem };
}
/** Changes to a copy ("except it's a 1/1 and has flying"). */
export interface CopyExcept {
  power?: number; toughness?: number;
  keywords?: Keyword[];
  addTypes?: CardType[]; addSubtypes?: string[];
  /** Replace the colours / creature types. */
  colors?: Color[]; onlySubtypes?: string[];
  nonlegendary?: boolean;
  /** Has no mana cost. */
  noCost?: boolean;
  /** Enters with this many +1/+1 counters. */
  counters?: number;
  /** Another name; further supertypes; only these card types (with the subtypes that go with them); further colours. */
  name?: string; addSupers?: string[]; onlyTypes?: CardType[]; addColors?: Color[];
  /** Further abilities it has. */
  abilities?: TokenAbilities;
  /** "Except it has this ability": it keeps the abilities of the source marked with this word (see `kept`). */
  keep?: string;
  /** Power and toughness read from the game as the copy is made. */
  sizes?: { power?: Amt; toughness?: Amt };
  /** Counters it enters with; only if it has one of the card types in `t`, or only if the copied permanent is yours. */
  enterCounters?: { name: string; count: number; t?: CardType[]; mine?: boolean }[];
}
/** Objects an ability knows about: what it targets or remembers, permanents that left because of it, what was paid, cards exiled with its source. */
export type ObjectsOf = PermanentEffectTarget | 'gone' | 'paid' | 'pool' | 'linked' | 'targets'
  /** Cards that because of this were put from a library into a graveyard, discarded, or exiled from a zone other than the battlefield. */
  | 'milled' | 'discarded' | 'exiledCards'
  /** The permanents that the spell which caused the trigger targets. */
  | 'aimed';
export type R2TokenEffect =
  /** Run the effects once for each of these objects, which is then the subject. With `collect`, what each run made is remembered together. */
  | { kind: 'perObject'; of: ObjectsOf; q?: QueryKind; /** Only those of this player. */ whose?: EffectTarget; effects: Effect[]; collect?: boolean }
  | { kind: 'setSubject'; id?: string; gather?: 'start' | 'more' | 'end' }
  /** "Do this only once each turn": counts on the source how often it was done this turn (see the condition `onceDone`). */
  | { kind: 'markOnce'; key: string }
  /** "When that creature dies this turn, ...", "when that token leaves the battlefield, ...": a delayed trigger about these objects. */
  | { kind: 'whenLater'; of: ObjectsOf; ev: 'dies' | 'leaves'; thisTurn?: boolean; text: string; targets?: TargetKind[]; upTo?: boolean; effects: Effect[] }
  /** Copy a spell or ability once for each other thing it could target (matching `among`; players too with `players`), each copy with that target. */
  | { kind: 'copyForEach'; target: 'chosen0' | 'subject' | 'mem'; among: QueryKind; players?: boolean; who?: EffectTarget }
  /** Copy cards into exile, where the copies can be cast; those left over cease to exist with `copyCardEnd`. */
  | { kind: 'copyCard'; of: ObjectsOf; q?: QueryKind; count?: number; per?: Amt }
  | { kind: 'copyCardCast' }
  /** The tokens just made block this attacker. */
  | { kind: 'tokensBlock'; of: ObjectsOf }
  /** Each player gains control of all matching permanents they own. */
  | { kind: 'ownersRegain'; q: QueryKind }
  /** Follows the ability of a dungeon's last room: the dungeon is completed. */
  | { kind: 'dungeonDone' }
  | { kind: 'copyCardEnd' };
/**
 * Moving cards between zones, copying and chance (see zones.ts). `gather` collects cards into a
 * pool, `take` lets a player choose from it, and `place` moves the pool, the chosen ("mem") cards,
 * or another object. All three work wherever the cards are.
 */
/** Limits on a card's mana value that are only known as the ability resolves. */
export interface MvRange { min?: Amt; max?: Amt }

export type ZoneEffect =
  | { kind: 'gather'; from: ('top' | 'hand' | 'randomHand' | 'library' | 'graveyard' | 'battlefield' | 'mem')[]; player?: EffectTarget; count?: number; per?: Amt; q?: QueryKind; reveal?: boolean }
  /** Reveal from the top of the library until `count` matching cards are found (they are remembered; the rest is the pool). */
  | { kind: 'gatherUntil'; player?: EffectTarget; q: QueryKind; count?: number; per?: Amt; hidden?: boolean }
  | { kind: 'take'; /** Also choose among the cards a search "until" found. */ found?: boolean; q?: QueryKind; mv?: MvRange; min?: number; max: number; per?: Amt; who?: EffectTarget; to: Dest; how?: EnterHow; random?: boolean; add?: boolean; reveal?: boolean; ordered?: boolean; totalMv?: number }
  | { kind: 'place'; what: 'mem' | 'pool' | 'self' | 'card' | 'subject' | 'chosen0' | 'chosen1' | 'chosen2' | QueryKind; from?: Zone; to: Dest; how?: EnterHow; keep?: boolean }
  | { kind: 'moveAll'; player: EffectTarget; from: ('hand' | 'graveyard' | 'library')[]; q?: QueryKind; to: Dest; how?: EnterHow }
  /** Run the effects once for each of those players; 'each' then names that player. */
  | { kind: 'eachDoes'; player: EffectTarget; effects: Effect[] }
  | { kind: 'setEach'; id: PlayerId }
  | { kind: 'playerMay'; who: EffectTarget; prompt: string; cost?: string; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'flip'; count?: number; per?: Amt; untilLose?: boolean; who?: EffectTarget }
  | { kind: 'roll'; sides: number; count?: number }
  | { kind: 'vote'; options: string[]; effects?: Effect[][] }
  | { kind: 'clash' }
  /** Copy a spell on the stack: the target, the spell that caused the trigger, or this one. */
  | { kind: 'copySpell'; target: 'chosen0' | 'subject' | 'this' | 'mem'; count?: number; per?: Amt; retarget?: boolean; except?: CopyExcept; who?: EffectTarget }
  | { kind: 'retarget'; item: string; slot: number; /** Who chooses, when not its controller; whether it has to change. */ by?: PlayerId; must?: boolean }
  | { kind: 'returnSpell'; target: 'chosen0' | 'subject'; to: Dest }
  /** Cast a card without paying its mana cost. */
  | { kind: 'castFree'; from: 'mem' | 'pool' | 'hand' | 'graveyard'; q?: QueryKind; mv?: MvRange; count?: number; exileAfter?: boolean }
  /** You may play the remembered cards from where they are: this turn, until your next turn ends, or as long as they stay exiled. */
  | { kind: 'mayPlay'; until: 'turn' | 'next' | 'always' | 'endStep'; free?: boolean; anyMana?: boolean; exileAfter?: boolean; castOnly?: boolean; what?: 'mem' | 'chosen0'; /** Only while this is true. */ if?: Cond }
  /** Exile the remembered cards or the pool face down; only `look` may see them. */
  | { kind: 'exileDown'; what: 'mem' | 'pool'; look?: 'you' | 'nobody' }
  /** Becomes a copy of something, until end of turn or for good. */
  | { kind: 'becomeCopy'; target: PermanentEffectTarget; of: ObjectsOf; endOfTurn?: boolean; /** Until your next turn. */ yourNextTurn?: boolean; except?: CopyExcept }
  /** If it would die this turn, it is exiled instead. */
  | { kind: 'exileIfDies'; damaged?: boolean; target: PermanentEffectTarget }
  | { kind: 'haste'; target: PermanentEffectTarget; keywords?: Keyword[] }
  | { kind: 'enterAs'; card: string; controller: PlayerId; owner: PlayerId; how?: EnterHow; loose?: boolean }
  | { kind: 'untilNextTurn'; target: PermanentEffectTarget; power: number; toughness: number; keywords?: Keyword[] }
  /** Draw and reveal; the drawn cards are remembered. */
  | { kind: 'drawReveal'; count: number }
  /** Cards exiled with the source: remember them for its other abilities, or bring them back to mind. */
  | { kind: 'link'; of: 'mem' | 'chosen0' | 'chosen1' | 'chosen2'; untilLeaves?: boolean }
  | { kind: 'recall'; gone?: boolean; q?: QueryKind }
  /** Reveal the remembered cards. */
  | { kind: 'showMem' }
  | { kind: 'venture'; undercity?: boolean }
  | { kind: 'enterRoom'; dungeon: string; room: number }
  | { kind: 'initiative' };

/** Keyword actions and choices of r2-amounts.ts. */
export type R2Effect =
  /** You may sacrifice a creature. */
  | { kind: 'exploit' }
  /** Say that something with a name was done (by the source, or by the player with 'none'), for abilities that watch for it. */
  | { kind: 'keywordDone'; name: string; of?: 'none' }
  /** The city's blessing or an enduring story, if it is earned now. */
  | { kind: 'gainHonor'; name: string }
  /** What was just exiled lies face down: only you may look at it (hideaway). */
  | { kind: 'veil' }
  /** You may pair the source with another unpaired creature (or with the one the event is about). */
  | { kind: 'pairUp'; other?: 'subject' }
  | { kind: 'enlistTap' }
  | { kind: 'suspect'; target: PermanentEffectTarget; off?: boolean }
  | { kind: 'earthbend'; target: PermanentEffectTarget; count: number; per?: Amt }
  | { kind: 'empowerJace'; count: number; per?: Amt }
  /** Mana that does not empty until the combat phase or the turn ends. */
  | { kind: 'combatMana'; mana: Color2[]; per?: Amt; until: 'endCombat' | 'turn' }
  /** Abilities about the target that go off later ("when that creature dies this turn"); their `who` (or `other`, when it is `q:{"id":[]}`) becomes that permanent. */
  | { kind: 'watchFor'; target: PermanentEffectTarget; triggers: TriggerDef[]; until?: 'endOfTurn' | 'yourNextTurn'; text: string }
  /** Exile it; its owner may cast it for {2} while it stays exiled. */
  | { kind: 'airbend'; target: PermanentEffectTarget }
  /** Used by the engine: one draw that may be replaced by dredging. */
  | { kind: 'dredgeDraw'; id: PlayerId; step?: boolean }
  | { kind: 'endTurn' }
  /** You may play the remembered exiled card without paying its mana cost, right now. */
  | { kind: 'playMem' }
  /** Do the effects as many times as the amount says. */
  | { kind: 'repeat'; times: Amt; effects: Effect[] }
  /** Each player's life total becomes the amount ("their" amounts are read for that player). */
  | { kind: 'lifeBecomes'; player: EffectTarget; a: Amt }
  /** Each of them gets +X/+X until end of turn, X being `by` times its own power (or toughness). */
  | { kind: 'growOwn'; target: PermanentEffectTarget; power?: boolean; toughness?: boolean; by?: number }
  /** Attach an Aura or Equipment to something it can be attached to. */
  | { kind: 'attachTo'; what: PermanentEffectTarget; to: PermanentEffectTarget }
  /** Count one more use this turn of something named `key` (see the condition 'uses'). */
  | { kind: 'countUse'; key: string }
  /** Each of those players does this as if it were their own effect ("you" is that player). */
  | { kind: 'asIf'; player: EffectTarget; effects: Effect[] }
  | { kind: 'setMe'; id: PlayerId; mem?: string[] }
  /** Cipher: exile the resolved spell card encoded on the remembered creature. */
  | { kind: 'encode' }
  /** Paradigm: exile the resolved spell card; copies may be cast in later main phases. */
  | { kind: 'paradigm' }
  /** You may cast a copy of this exiled card without paying its mana cost; the copy is removed if it was not cast. */
  | { kind: 'castCopyOf'; id: string }
  | { kind: 'dropCopy'; id: string }
  /** Choose new targets for a spell or ability on the stack. */
  /** Look at face-down permanents, or at all of the other player's until end of turn. */
  | { kind: 'lookFaceDown'; target?: PermanentEffectTarget }
  | { kind: 'newTargets'; target: 'chosen0' | 'subject'; must?: boolean }
  /** Copy an activated or triggered ability on the stack; you may choose new targets for the copy. */
  /** For each permanent you control with a time counter and each suspended card you own, add or remove one. */
  | { kind: 'timeTravel'; ids?: string[] }
  /** Turn a permanent face up or face down. */
  | { kind: 'turnOver'; target: PermanentEffectTarget; up: boolean }
  /** Choose a number; it is the amount of the effects ('event'). */
  | { kind: 'chooseNumber'; min: number; max: number; prompt: string; effects: Effect[] }
  /** Sacrifice any number (with `power`, at least that much total power, or nothing happens). */
  | { kind: 'sacrificeAnyNumber'; q: QueryKind; player?: EffectTarget; max?: number; power?: number; prompt: string; then?: Effect[]; otherwise?: Effect[] }
  /** Choose permanents (this does not target); they are remembered. */
  | { kind: 'chooseFromSide'; q: QueryKind; who?: EffectTarget; side?: EffectTarget; min?: number; max?: number; random?: boolean; prompt: string }
  /** Each of those players keeps this many matching permanents and sacrifices the rest. */
  | { kind: 'keepSome'; q: QueryKind; player: EffectTarget; count: number; per?: Amt; /** Any number instead, with at most this much total power. */ power?: number };

export type R2Op =
  | { op: 'entry'; what: EntryChoice; perm: string }
  | { op: 'playLand'; id: string }
  | { op: 'number'; min: number; effects: Effect[] }
  | { op: 'timeTravel'; ids: string[] }
  | { op: 'exploit' } | { op: 'pairUp' } | { op: 'enlist' } | { op: 'pickMem' }
  | { op: 'empower'; n: number }
  | { op: 'dredge'; ids: string[]; step?: boolean }
  | { op: 'sacMany'; then: Effect[]; otherwise: Effect[]; power?: number }
  | { op: 'keep'; ids: string[]; power?: number };

export type TriggerEvent =
  | 'enters' | 'dies' | 'leaves' | 'toGraveyard' | 'attacks' | 'attacksAlone' | 'youAttack' | 'blocks' | 'becomesBlocked'
  | 'combatDamagePlayer' | 'damagePlayer' | 'dealtDamage' | 'upkeep' | 'endStep' | 'beginCombat'
  | 'cast' | 'gainLife' | 'draw' | 'discard' | 'sacrificed'
  /** A loyalty ability of `who` was activated. */
  | 'loyaltyAbility'
  | 'main1' | 'transforms' | 'dayChanges' | 'chapter' | 'levels' | 'unlocked'
  /** The card itself: cast, cycled. */
  | 'castSelf' | 'cycle'
  /** Tapped for mana; `player` is who did it. */
  | 'tapsForMana'
  | 'taps' | 'untaps' | 'targeted' | 'countersPut'
  /** One for each pair of creatures; `other` is the creature on the other side. */
  | 'blocksCreature' | 'blockedBy' | 'damageCreature' | 'combatDamageCreature'
  /** All damage dealt at the same time counts as one event for these. */
  | 'dealsDamage' | 'dealsCombatDamage' | 'dealtCombatDamage' | 'playerDamaged'
  | 'loseLife' | 'scry' | 'surveil' | 'gyLeave' | 'crime' | 'expend' | 'unblocked' | 'youBlocked'
  | 'drawStep' | 'main2' | 'endCombat'
  /** Goes off whenever `when` is true and it is not already waiting to resolve. */
  | 'state'
  | 'explored' | 'coinWon' | 'exerts'
  /** Crewed or saddled something (`other`); became crewed or saddled; the Ring tempted you (about the Ring-bearer); you got energy. */
  | 'crews' | 'saddles' | 'becomesCrewed' | 'becomesSaddled' | 'ringTempts' | 'getEnergy'
  | 'turnedUp'
  /** A keyword action named by `action`: 'exploit', 'enlist', 'earthbend'... */
  | 'keywordAction'
  /** A token `who` was created under the player's control. */
  | 'tokenMade'
  /** The player activated an ability of `who` that isn't a mana ability. */
  | 'activates'
  /** Something (`other`) became attached to `who`. */
  | 'attached'
  /** A card matching `who` was put into the player's graveyard (from `fromZone`, or anywhere). */
  | 'cardToGy'
  /** The player played the land `who` (`how`: from where). */
  | 'landPlayed'
  /** The player completed a dungeon. */
  | 'dungeonDone';

export interface AbilityMode { text: string; targets?: TargetKind[]; effects: Effect[] }

/** A triggered ability. It uses the stack, and its targets are chosen as it is put there. */
export interface TriggerDef {
  on: TriggerEvent;
  /** "Except it has this ability": marks the ability for `CopyExcept.keep`. */
  kept?: string;
  /** The object that must cause the event: this permanent, what it is attached to, or anything matching a query. */
  who?: 'self' | 'attachedTo' | QueryKind;
  /** Damage events: damage dealt to a planeswalker counts too. */
  walkers?: boolean;
  /** Attacks: only when the creature attacks a player, not a planeswalker. */
  atPlayer?: boolean;
  /** Whose step, spell, draw... it must be (relative to the controller; `host`: who controls what this is attached to, or is enchanted; `rival`: their opponent). */
  player?: 'you' | 'opp' | 'any' | 'host' | 'rival';
  /** What the other object of the event must be; effects then call that object the subject. */
  other?: QueryKind;
  /** Only checked when the event happens, unlike `if`. */
  when?: Cond;
  /** "One or more ...": at most once for things that happen at the same time; the amount is how many there were. */
  batch?: boolean;
  /** For `targeted`: only by a spell, and only one matching this. */
  by?: 'spell';
  spell?: QueryKind;
  /** For `cast`: only spells cast this way. */
  how?: 'kicked' | 'graveyard' | 'notHand' | 'exile' | 'library' | 'notOwned';
  /** For `playerDamaged`: only damage other than combat damage; only from sources you (don't) control. */
  noncombat?: boolean;
  /** The text also says "or copy": copies of spells count as well. */
  copies?: boolean;
  from?: 'you' | 'opp';
  /** `cardToGy`: only from this zone. */
  fromZone?: 'library' | 'battlefield' | 'hand' | 'exile' | 'stack';
  /** `activates`: only abilities whose name starts with this ("Exhaust"). */
  named?: string;
  /** For `countersPut`: which counters (default '+1'), and who put them there. */
  counter?: string;
  putBy?: 'you';
  /** "Whenever a counter is put": once for each of the counters. */
  eachCounter?: boolean;
  /** Works while the card is in this zone instead of on the battlefield. */
  zone?: 'graveyard';
  /** "You may exert this as it attacks. When you do, ...": decided as attackers are declared. */
  exert?: boolean;
  if?: Cond;
  targets?: TargetKind[];
  /** The targets are optional ("up to one target"). */
  upTo?: boolean;
  effects: Effect[];
  modes?: AbilityMode[];
  /** How many modes to choose (default one); `fresh` modes can be chosen once per game. */
  choose?: { min: number; max: number; fresh?: boolean };
  once?: boolean;
  /** "When you next ...": the emblem holding this ends as it triggers. */
  onlyNext?: boolean;
  /** Only the nth time it happens each turn (draws and spells). */
  nth?: number;
  /** `youAttack`: how many creatures it takes, counted as attackers are declared. */
  attackers?: { min: number; max?: number };
  /** For `keywordAction`: which one. */
  action?: string;
  /** For `leaves`: only when it goes to one of these zones. */
  dest?: ('graveyard' | 'exile' | 'hand' | 'library')[];
  /** Saga chapters this is the ability of. */
  chapters?: number[];
  text?: string;
}

export type StaticEffect =
  | { kind: 'anthem'; scope: 'you' | 'otherCreaturesYouControl'; subtype?: string; power: number; toughness: number; keywords?: Keyword[] }
  | { kind: 'attachedPump'; power: number; toughness: number; keywords?: Keyword[] }
  | { kind: 'attachedCantAttackOrBlock' }
  /** Bonus to what this is attached to, to itself, or to every permanent matching `q`. */
  | { kind: 'bonus'; to: 'attached' | 'self' | QueryKind; power: number; toughness: number; keywords?: Keyword[]; per?: Amt; if?: Cond; cda?: boolean }
  /** Spells cost less generic mana (more when negative). */
  | { kind: 'costLess'; q: QueryKind; n: number; who: 'you' | 'opp' | 'any'; if?: Cond; per?: Amt; add?: string } & CostScope & {
    /** Coloured mana less; what does not fit is lost, or with `spill` comes off generic mana. */
    pips?: string; spill?: boolean;
    /** Costs at least this much mana in the end. */
    floor?: number;
    /** Only spells cast from there, or in this way. */
    how?: 'graveyard' | 'exile' | 'hand' | 'notHand' | 'kicked' | 'faceDown' | 'notOwned' | 'flashback' | 'dash';
    /** Only the next such spell: the emblem holding this ends when it is cast. */
    next?: boolean;
    /** Only spells with {X} in their cost. */
    x?: boolean;
  }
  | { kind: 'extraLand'; n: number; if?: Cond }
  | { kind: 'noMaxHand' }
  /** You may play matching cards from your graveyard or the top of your library (`oncePerTurn`: once during each of your turns). */
  | { kind: 'playFrom'; zone: 'graveyard' | 'top' | 'hand'; q: QueryKind; free?: boolean; if?: Cond; exileAfter?: boolean; oncePerTurn?: boolean }
  /** The top card of your library is revealed to everyone, or you may look at it any time. */
  | { kind: 'topCard'; who: 'all' | 'you' | 'each' }
  /** Read on the card itself while it is in that zone: you may cast it from there. */
  | { kind: 'castSelf'; zone: 'graveyard' | 'exile'; if?: Cond }
  /** Players play with their hands revealed. */
  | { kind: 'openHand'; who: 'you' | 'opp' | 'all' }
  /** You control what this is attached to. */
  | { kind: 'control' }
  /** Tapping one of these permanents for mana gives more: `times` as much, one more of the same type, or this mana. */
  | { kind: 'tapMana'; /** Only when mana of this colour was made. */ whenMade?: ManaColor; to: 'attached' | QueryKind; who: 'you' | 'opp' | 'any'; times?: number; sameType?: boolean; colors?: ManaColor[]; units?: Color2[]; count?: number; each?: boolean; per?: Amt; if?: Cond }
  /** Unspent mana (of these colours) is kept as steps end, or becomes another kind. */
  | { kind: 'keepMana'; who: 'you' | 'opp' | 'any'; from?: Color2[]; become?: Color2; if?: Cond }
  /** Mana (of these colours) may be spent as though it were any colour, on these purposes; `mine`: only on this permanent's own abilities. */
  | { kind: 'manaAsAny'; who: 'you' | 'any'; from?: Color2[]; for?: ManaPurpose[]; mine?: boolean; if?: Cond }
  | ChangeStatic
  | RuleStatic
  | ReplaceStatic
  /** Activated abilities of matching permanents cost less generic mana, but at least `min` mana. */
  | { kind: 'abilityLess'; q: QueryKind | 'attached'; n: number; min: number; equip?: boolean; if?: Cond } & CostScope & {
    who?: 'you' | 'opp' | 'any'; per?: Amt;
    /** Only abilities with a name that starts like this (lower case); not mana abilities; of cards there. */
    named?: string; noMana?: boolean; zone?: 'graveyard' | 'hand' | 'any';
    word?: AbilityWord;
  }
  /** Your triggered abilities trigger an additional time: those of permanents matching `src`, for these events, caused by something matching `ev`. */
  | { kind: 'extraTrigger'; src?: QueryKind; ev?: QueryKind; on?: TriggerEvent[]; n?: number; if?: Cond }
  /** Plotting, foretelling or morph costs cost less generic mana; `anyTurn`: it can be done on any player's turn. */
  | { kind: 'specialLess'; how: 'plot' | 'foretell' | 'morph'; n: number; who: 'you' | 'any'; anyTurn?: boolean };

/** Less mana (more when negative) when it targets something like this ('any': whatever it targets). */
export interface AimPrice {
  n: number;
  pips?: string;
  aim: TargetKind | 'any' | TargetKind[];
  /** For each such target; only with two of them; times this amount read from the targets; for each colour of the target. */
  each?: boolean; two?: boolean; per?: Amt; colors?: boolean;
}
/** When a cost change applies. */
export interface CostScope {
  /** Only the nth such spell or ability of the player's turn count. */
  nth?: number;
  /** Only when it targets the source, or something like this. */
  aim?: 'self' | 'attached' | 'any' | TargetKind;
  /** Once for each such target. */
  eachAim?: boolean;
  /** Only during the caster's own turn, or only during other turns. */
  whoseTurn?: 'own' | 'other';
}

/** Changes what permanents are or which abilities they have (see layers.ts). */
export interface ChangeStatic {
  kind: 'change';
  to: 'attached' | 'self' | QueryKind;
  if?: Cond;
  /** Card types, subtypes, supertypes and colours: replaced, added or removed. */
  types?: CardType[]; addTypes?: CardType[]; notTypes?: CardType[];
  addSups?: string[];
  subs?: string[]; addSubs?: string[]; everyCreatureType?: boolean;
  colors?: Color[]; addColors?: Color[];
  /** Loses all abilities, or just these keywords; with `forever` it can't have them at all. */
  lose?: 'all' | Keyword[]; forever?: boolean;
  /** Base power and toughness; `per` multiplies them. */
  power?: number; toughness?: number; per?: Amt;
  /** Abilities it gains, and their text. */
  mana?: ManaProduction; activated?: ActivatedAbility[]; triggers?: TriggerDef[]; statics?: StaticEffect[];
  /** Toxic: poison counters added to the ones it already gives. */
  toxic?: number;
  /** Toxic added to what it has. */
  addToxic?: number;
  /** Those abilities speak of the permanent that grants them ("$by"). */
  named?: boolean;
  text?: string;
}

/** Things players can't do, or may do besides the usual. `who` is relative to the permanent's controller. */
export interface RuleStatic {
  kind: 'rule';
  /** 'manaInstead': what matching permanents produce when tapped for mana. */
  mana?: { colors?: ManaColor[]; one?: boolean; times?: number; least?: number };
  rule: 'cantCast' | 'maxSpells' | 'cantPlayLand' | 'cantGain' | 'uncounterable' | 'flash' | 'hexproof' | 'shroud' | 'skipDraw' | 'lifeLocked'
    | 'noLegendRule'
    | 'manaInstead'
    /** Damage is not removed from matching permanents as turns end. */
    | 'damageStays'
    /** This player may look at face-down creatures at any time. */
    | 'seeFaceDown'
    | 'cantLose' | 'noPrevent' | 'attackTax' | 'handSize'
    /** `who` can't attack this controller with matching creatures (`walkers`: nor their planeswalkers); at most `n` attackers; at most `n` matching permanents untap. */
    | 'noAttackYou' | 'maxAttackers' | 'untapLimit' | 'skipUntap' | 'skipUpkeep'
    /** Doesn't lose for having 0 life; can't win; has protection from matching sources (`own`: not from your own); damage doesn't cause life loss. */
    | 'zeroLife' | 'cantWin' | 'proPlayer' | 'damageNoLoss'
    /** At most `n` creatures block; blocking with a matching creature costs {n} (or `n` life with `life`). */
    | 'maxBlockers' | 'blockTax' | 'someAttack'
    /** Your speed can go beyond 4. */
    | 'overdrive'
    /** Equip abilities at any time. */
    | 'equipFlash';
  who: 'you' | 'opp' | 'any';
  q?: QueryKind;
  n?: number;
  per?: Amt;
  /** Only during the affected player's own turn, or only during other turns. */
  turn?: 'own' | 'other';
  walkers?: boolean;
  own?: boolean;
  /** Attack and block costs: paid in life; only for blocks of attackers matching this. */
  life?: boolean;
  vs?: QueryKind;
  /** Only the player this is attached to. */
  host?: boolean;
  if?: Cond;
}

/** "If ... would ..., instead": consulted by every damage, life, draw, token, counter, enter and leave (see replace.ts). */
export interface ReplaceStatic {
  kind: 'replace';
  on: 'damage' | 'gainLife' | 'loseLife' | 'draw' | 'token' | 'counter' | 'graveyard' | 'enter' | 'energy';
  /** Whose life, draw, token...; default the controller. */
  who?: 'you' | 'opp' | 'any';
  /** What the event happens to: permanents, and for damage also players. */
  to?: ('you' | 'opp' | 'self' | 'attached' | QueryKind)[];
  /** Damage only: its source. */
  src?: 'self' | 'attached' | QueryKind;
  combat?: boolean;
  /** Counters: only +1/+1 or only -1/-1 ones. */
  sign?: 1 | -1;
  /** How the amount changes. */
  prevent?: number | 'all'; allBut?: number; atMost?: number; times?: number; plus?: number; half?: boolean; per?: Amt;
  /** Damage: instead (or as well) put that many +1/+1 counters on it, or remove one / that many. */
  counters?: 'add' | 'removeOne' | 'removeMany';
  /** Life gain: lose it instead. Draw: not the first one in the draw step. */
  lose?: boolean; exceptDrawStep?: boolean;
  /** Graveyard: where it goes; `any` also covers cards that are not permanents. */
  zone?: 'exile' | 'hand' | 'libraryTop' | 'libraryShuffle'; any?: boolean;
  /** Enter: tapped, or with more +1/+1 counters. */
  tapped?: boolean; plusCounters?: number;
  /** Enter: untapped, whatever else says so. */
  untapped?: boolean;
  if?: Cond;
}

/** A choice made as a permanent enters, or while a spell resolves. */
export type EntryChoice =
  | { c: 'color'; not?: Color[] }
  | { c: 'type'; except?: string[]; only?: string[] } | { c: 'land'; only?: string[] }
  | { c: 'word'; list: string[] }
  | { c: 'payLife'; n: number }
  | { c: 'reveal'; q: QueryKind }
  /** Sacrifice any number; reveal any number; the opponent may add counters; a counter for not blocking; the first chapter. */
  | { c: 'devour'; q: QueryKind; n: number; square?: boolean } | { c: 'amplify'; n: number } | { c: 'tribute'; n: number } | { c: 'unleash' } | { c: 'readAhead'; last: number };

export interface AbilityCost {
  mana?: string;
  tap?: boolean;
  /** {Q}: untap it (it must be tapped). */
  untap?: boolean;
  sacrifice?: boolean;
  life?: number;
  /** Sacrifice `count` other permanents matching the query (chosen while paying). */
  sac?: { q: QueryKind; count: number };
  /** Discard cards (chosen while paying). */
  discard?: number;
  /** For abilities used from hand or graveyard: discard / exile this card. */
  discardSelf?: boolean;
  exileSelf?: boolean;
  /** Remove counters from this permanent ('+1' for +1/+1 counters). */
  counter?: { name: string; count: number };
  energy?: number;
  /** Craft: exile this and one other matching permanent you control or card from your graveyard. */
  craft?: QueryKind;
  /** Remove X counters of this kind ('+1' for +1/+1 counters); X is chosen by the player. */
  counterX?: string;
  /** Tap other untapped permanents. */
  tapOther?: { q: QueryKind; count: number };
  /** Return other permanents to their owner's hand, or exile them. */
  bounce?: { q: QueryKind; count: number; exile?: boolean };
  /** Exile cards from your graveyard. */
  exileGy?: { q?: QueryKind; count: number };
  /** Remove a counter from a matching permanent. */
  counterFrom?: { q: QueryKind; name: string };
  /** Only cards matching this may be discarded. */
  discardQ?: QueryKind;
  discardHand?: boolean;
  discardRandom?: number;
  /** Put counters on this permanent ('-1' for -1/-1 counters). */
  addCounter?: { name: string; count: number };
  /** Return this permanent to its owner's hand / exile it. */
  bounceSelf?: boolean;
  exileHere?: boolean;
  /** Exert this permanent: it won't untap during its controller's next untap step. */
  exertSelf?: boolean;
  /** Tap other untapped creatures with this much total power. */
  crew?: number;
  /** The same for a Mount: it becomes saddled. */
  saddle?: boolean;
  /** A loyalty ability: change this planeswalker's loyalty by this much ('X' removes X). */
  loyalty?: number | 'X';
  /** Other cards or permanents used up to pay (chosen while paying). */
  take?: CostTake[];
  /** Pay X life. */
  lifeX?: boolean;
  /** Artifacts and creatures may be tapped to help pay the generic mana. */
  waterbend?: boolean;
  /** Mill this many cards; exert this permanent; untap it ({Q}). */
  millCards?: number;
  exertThis?: boolean;
  /** Something done to the permanent that grants this ability. */
  granter?: { id: string; act: 'sacrifice' | 'unattach' | 'tap' };
  untapThis?: boolean;
}

/** Cards or permanents of yours that pay for something. `behold`: on the battlefield or in hand. */
export interface CostTake {
  from: 'hand' | 'graveyard' | 'battlefield' | 'behold';
  do: 'exile' | 'bounce' | 'tap' | 'discard' | 'sacrifice' | 'reveal' | 'blight' | 'emerge' | 'offering' | 'harmonize' | 'delve';
  q: QueryKind;
  /** Cards matching this count too. */
  or?: QueryKind;
  count: number;
  /** X of them. */
  x?: boolean;
  /** As many as you like with this total power / mana value. */
  power?: number;
  mv?: number;
  /** As many as you like, each taking this much generic mana off the spell's cost. */
  off?: number;
  /** -1/-1 counters it gets (blight). */
  n?: number;
  random?: boolean;
  text: string;
}

/** Another way to cast a card; at most one is used. */
export interface CastWay {
  name: string;
  /** Mana paid instead of the mana cost ('' = none); the mana cost when left out. */
  cost?: string;
  /** Mana paid on top. */
  plus?: string;
  /** Other costs. */
  pay?: AbilityCost;
  /** Zone it is cast from (default: wherever the card could normally be cast). */
  from?: 'hand' | 'graveyard' | 'exile';
  /** Only for a card put aside in exile like this on an earlier turn. */
  aside?: AsideKind;
  if?: Cond;
  /** At any time, only once blockers are declared, or only as a sorcery; otherwise as its type allows. */
  timing?: 'instant' | 'blocks' | 'sorcery';
  /** It is exiled instead of going anywhere else from the stack. */
  exile?: boolean;
  /** Targets and effects used instead of the printed ones. */
  spell?: { targets?: TargetSpec[]; effects: Effect[] };
  /** Characteristics it has instead (bestow, impending). */
  as?: Partial<CardDef>;
  /** It enters tapped and attacking. */
  attacking?: boolean;
  faceDown?: boolean;
  /** Cast like this it is sacrificed at the next cleanup step. */
  brief?: boolean;
}

/** An optional additional cost. */
export interface CastExtra {
  name: string;
  cost?: string;
  pay?: AbilityCost;
  /** It may be paid any number of times. */
  many?: boolean;
  /** Targets and effects used instead of the printed ones when it is paid. */
  spell?: { targets?: TargetSpec[]; effects: Effect[] };
  /** Splice: the text of a card in hand added to the spell, and that card. */
  splice?: { card: string; targets?: TargetSpec[]; effects: Effect[] };
}

/** Why a card waits in exile. */
export type AsideKind = 'foretold' | 'plotted' | 'warped' | 'suspended' | 'rebound';
export interface AsideCard { how: AsideKind; turn: number; time?: number }
/** What has been settled so far about a card being cast by an effect. */
export interface CastNowStep { /** The way that was picked, as JSON text; -1: not at all. */ how?: string | -1; targets?: string[]; pay?: string[]; split?: number[] }

/** An extra or alternative way to cast a card. */
export interface CastOptions {
  /** Mana for each target beyond the first (strive). */
  strive?: string;
  modes?: {
    min: number; max: number; list: AbilityMode[]; repeat?: boolean; kickedMax?: number;
    /** Mana for each chosen mode (spree). */
    costs?: string[];
    /** Mana for each mode beyond the first (escalate). */
    each?: string;
    /** Limits that apply instead once this optional cost is paid (entwine). */
    paid?: { name: string; min: number; max: number };
  };
  kicker?: string;
  /** The kicker is a buyback cost: the card returns to hand. */
  buyback?: boolean;
  /** Another cost that may be paid instead of the mana cost; it counts as kicked. */
  alt?: { name: string; cost: string; if?: Cond };
  flashback?: string;
  /** Generic mana the spell costs less. */
  less?: { n: number; per?: Amt; if?: Cond; /** Coloured mana less. */ pips?: string; /** Only when it targets something like this. */ aim?: TargetKind }[];
  /** Prices that depend on what it targets. */
  aims?: AimPrice[];
  /** Creatures (convoke) or artifacts (improvise) may be tapped, or graveyard cards exiled (delve), to help pay. */
  help?: 'convoke' | 'improvise' | 'delve';
  /** Additional cost paid while casting. */
  additional?: AbilityCost;
  ways?: CastWay[];
  /** Can only be cast while this holds. */
  only?: Cond;
  /** One of the `ways` has to be used ("sacrifice a creature or pay {3}"). */
  mustWay?: boolean;
  extras?: CastExtra[];
  /** While in hand it may be spliced onto a spell of this kind for this cost. */
  splice?: { onto: 'Arcane' | 'spell'; cost?: string; pay?: AbilityCost };
  /** How to pay when it matters: as many colours as possible, or the first of these pips that can be spent. */
  spend?: 'colors' | string[];
  /** Exile it from hand with time counters instead of casting it. */
  suspend?: { time: number | 'x'; cost: string };
  /** Exile it from hand face down for {2}. */
  foretell?: boolean;
  /** Exile it from hand for this cost. */
  plot?: string;
  /** Cast face down for {3}; this turns it face up (mega: with a +1/+1 counter; ward: it has ward {2} face down). */
  morph?: { cost?: string; pay?: AbilityCost; mega?: boolean; ward?: boolean };
  /** Discarded, it goes to exile and may be cast for this. */
  madness?: { cost: string; pay?: AbilityCost };
  /** Cast from hand, it is exiled as it resolves and may be cast again at your next upkeep. */
  rebound?: boolean;
}

export interface ActivatedAbility {
  name?: string;
  /** "Except it has this ability": marks the ability for `CopyExcept.keep`. */
  kept?: string;
  cost: AbilityCost;
  targets?: TargetKind[];
  effects: Effect[];
  /** Can only be activated during your main phase with an empty stack. */
  sorcery?: boolean;
  /** ...unless this holds: then at instant speed. */
  instantIf?: Cond;
  once?: boolean;
  /** Makes activating it cheaper; `to` replaces the mana cost. */
  less?: { n?: number; per?: Amt; if?: Cond; to?: string; /** Coloured mana less. */ pips?: string }[];
  /** Prices that depend on what it targets. */
  aims?: AimPrice[];
  /** Activations allowed each turn. */
  times?: number;
  /** Can only be activated once as long as this stays on the battlefield. */
  onceEver?: boolean;
  /** Any player may activate it. */
  any?: boolean;
  /** Can only be activated while this holds. */
  if?: Cond;
  /** Zone the ability works from (default: the battlefield). */
  zone?: 'hand' | 'graveyard';
  /** "X is the mana value of the exiled card": {X} in the cost can't be anything else. */
  xIs?: Amt;
  /** The ability word other cards may speak of. */
  word?: AbilityWord;
  /** It is a mana ability although adding mana is not the first thing it does: it resolves at once. */
  makesMana?: boolean;
}
export type AbilityWord = 'boast' | 'exhaust' | 'power-up' | 'unlock';

/** Abilities of a token, written out on the card that makes it; `text` is their wording, unless the effect gives it. */
export type TokenAbilities = Pick<Partial<CardDef>, 'keywords' | 'triggers' | 'activated' | 'static' | 'mana' | 'blockLimit' | 'toxic' | 'ward' | 'targets' | 'cantBlockQ' | 'entersTapped'> & { text?: string };

export interface SpellCastTrigger {
  filter: 'noncreature' | 'instantOrSorcery' | 'creature';
  effects: Effect[];
}

export interface CardDef {
  /** "A deck can have any number of cards named ~." */
  anyNumber?: boolean;
  id: string;
  name: string;
  manaCost: string | null;
  manaValue: number;
  colors: Color[];
  typeLine: string;
  cardTypes: CardType[];
  supertypes: string[];
  subtypes: string[];
  power?: number;
  toughness?: number;
  /** Starting loyalty of a planeswalker. */
  loyalty?: number;
  keywords: Keyword[];
  oracleText: string;
  flavorText?: string;
  rarity?: string;
  isToken?: boolean;
  /** Card whose picture to show, for copies and temporarily changed cards. */
  art?: string;
  /** Colour(s) of a token, for display. */
  tokenColors?: Color[];
  entersTapped?: boolean;
  /** Enters tapped unless this holds. */
  entersTappedUnless?: Cond;
  /** Creatures matching the query can't block this; `max` limits how many may block it. */
  blockLimit?: { q?: QueryKind; max?: number; min?: number; only?: QueryKind[]; weaker?: boolean; stronger?: boolean };
  /** It can't block creatures matching this. */
  cantBlockQ?: QueryKind;
  toxic?: number;
  /** Each life paid instead of coloured mana costs it loyalty. */
  compleated?: boolean;
  /** Mana ability of a land or creature: "{T}: Add ...". */
  mana?: ManaProduction;
  /** Target specs for the spell and/or ETB trigger, in chosen-target order. */
  targets?: TargetSpec[];
  spellEffects?: Effect[];
  etb?: Effect[];
  dies?: Effect[];
  attackTrigger?: Effect[];
  spellCastTrigger?: SpellCastTrigger;
  lifeGainTrigger?: Effect[];
  landfallTrigger?: Effect[];
  static?: StaticEffect[];
  activated?: ActivatedAbility[];
  autoConverted?: boolean;
  triggers?: TriggerDef[];
  cast?: CastOptions;
  /** "Enchant X": what an Aura can be attached to is its first target; this marks it as an Aura. */
  ward?: string;
  /** Choices made as it enters; the answers are kept in `Permanent.chosen`. */
  choose?: EntryChoice[];
  /** An Aura whose own protection does not make it fall off. */
  keepsAura?: boolean;
  /** Set by layers.ts: when it lost its abilities, and single keywords it lost. */
  lostAt?: number;
  lost?: { k: Keyword[]; at: number }[];
  entersCounters?: { name?: string; count: number; per?: Amt; if?: Cond };
  /** Other parts of the card, numbered from 1 (this definition is face 0). See multipart.ts. */
  faces?: CardDef[];
  /** On a face: the card it belongs to. */
  faceOf?: string;
  /** On a face: where it may be cast (or played) from; other faces only appear by transforming and the like. */
  castFrom?: 'hand' | 'handOnly' | 'graveyard' | 'prepared';
  /** On a face: what it costs to cast, when that is not its mana cost. */
  castCost?: string;
  /** On a face: what this way to cast the card is called. */
  way?: string;
  /** On a face: where the card goes once the spell has resolved. */
  after?: 'adventure' | 'shuffle' | 'exile';
  /** Split card: only its halves can be cast. */
  split?: boolean;
  /** Room: faces are left door, right door, both unlocked, both locked. */
  room?: boolean;
  /** Faces that replace this one while it has at least `at[i]` of a counter (class level, level, solved). */
  stages?: { counter: string; at: number[] };
  /** Double-faced card that can transform; flip card. */
  transforms?: boolean;
  flips?: boolean;
  saga?: { last: number };
  daybound?: 'day' | 'night';
  /** If it is neither day nor night, it becomes day as this enters. */
  entersDay?: boolean;
  entersPrepared?: boolean;
  /** It enters under the control of the opponent of whoever puts it onto the battlefield. */
  entersOpp?: boolean;
  /** As this land enters you may pay this much life; if you don't, it enters tapped. */
  entersPay?: number;
  /** It is exiled instead of being put into a graveyard. */
  exileInstead?: boolean;
  /** Further counters it enters with. */
  moreCounters?: { name?: string; count: number; per?: Amt; if?: Cond }[];
  /** Cost for casting it as the first card drawn in a turn; cards milled to return it from the graveyard instead of drawing. */
  miracle?: string;
  dredge?: number;
  /** Other costs of ward (a mana cost is `ward`). */
  wardPay?: Payment[];
  /** May (or with `must` does) enter as a copy of a permanent matching the query. */
  cloneOf?: { q: QueryKind; except?: CopyExcept; must?: boolean; /** It enters tapped if it is a copy. */ tapped?: boolean; if?: Cond };
}

export interface CardInstanceMap {
  [instanceId: string]: string; // instance id -> card def id
}

export interface Modifier {
  power: number;
  toughness: number;
  keywords?: Keyword[];
  /** 'nextTurn' ends as the next turn of player `by` begins. */
  expires: 'endOfTurn' | 'permanent' | 'nextTurn';
  by?: PlayerId;
  /** Sets base power and toughness, or switches them. */
  basePower?: number;
  baseToughness?: number;
  switched?: boolean;
  sourceId?: string;
  stamp?: number;
  /** Lasts only as long as this holds. */
  held?: Hold;
}

export interface Permanent {
  id: string;
  owner: PlayerId;
  controller: PlayerId;
  tapped: boolean;
  summoningSick: boolean;
  enteredTurn: number;
  damage: number;
  deathtouchDamage?: boolean;
  plus1Counters: number;
  /** Ids of auras attached to this permanent. */
  attachments: string[];
  /** For an Aura: the permanent it is attached to. */
  attachedTo?: string;
  modifiers?: Modifier[];
  markedDestroyed?: boolean;
  isToken?: boolean;
  abilityUses?: Record<string, number>;
  /** Regeneration shields this turn. */
  regen?: number;
  /** Skips its next untap step. */
  stunned?: boolean;
  /** Returns to this player's control at end of turn. */
  controlReturnsTo?: PlayerId;
  /** Cards exiled "until this leaves the battlefield". */
  exiledUntilLeaves?: string[];
  /** The same, but these go back to their owner's hand. */
  handUntilLeaves?: string[];
  /** Counters other than +1/+1 ones. */
  counters?: Record<string, number>;
  /** Damage that will be prevented this turn. */
  prevent?: number;
  /** An Aura that took control of this, and who gets it back. */
  /** The card it is again once a temporary change ends. */
  animatedFrom?: string;
  /** The changed card it stays beyond this turn, and until whose turn. */
  lasting?: { card: string; until: PlayerId | 'always' | 'endOfTurn' };
  /** The printed card of something that is (or became) a copy. */
  copiedFrom?: string;
  /** Exiled instead of dying this turn. */
  exileIfDies?: boolean;
  exileIfLeaves?: boolean;
  /** Class level, solved, prepared. */
  marks?: Record<string, number>;
  /** How often it has transformed. */
  turned?: number;
  /** The change to apply again if it turns over while temporarily changed. */
  animation?: Extract<Effect, { kind: 'animate' }>;
  heldBy?: { aura: string; from: PlayerId; hold?: Hold; prev?: Permanent['heldBy'] };
  /** It has dealt damage since it entered. */
  dealt?: boolean;
  /** What it phased out with: comes back with that permanent. */
  phasedWith?: string;
  /** It stays phased out as long as this holds; it is tapped as it phases in. */
  phasedUntil?: Hold;
  phasedTapped?: boolean;
  /** An `animate` that does not wear off at end of turn. */
  animatedForGood?: boolean;
  /** Attackers it can't block this turn. */
  cantBlockIds?: string[];
  /** It must block this attacker this turn if able. */
  provokedBy?: string;
  /** It attacked or blocked this turn. */
  fought?: 'attacked' | 'blocked';
  /** It was cast, and from where. */
  wasCast?: 'hand' | 'other';
  /** Modes of "choose one that hasn't been chosen" already used. */
  usedModes?: number[];
  /** Attacked this turn. */
  attackedTurn?: number;
  /** The last turn it attacked in, noted as that turn ended. */
  lastAttack?: number;
  /** When it entered or was last attached, to order continuous effects. */
  stamp?: number;
  /** When it was last turned into a creature by an effect that ends this turn. */
  animatedAt?: number;
  /** Changes that last until end of turn. */
  changes?: { stamp: number; st: ChangeStatic; /** It lasts for good, or as long as this holds. */ stays?: boolean; held?: Hold }[];
  /** What was chosen as it entered. */
  chosen?: Partial<Record<'color' | 'type' | 'land' | 'word', string>>;
  /** How it was cast. */
  kicked?: boolean;
  x?: number;
  /** Ways and optional costs used to cast it, mana spent (as "RRG"), and the zone it was cast from. */
  used?: string[];
  spent?: string;
  spentKinds?: string[];
  from?: Zone;
  /** The card it really is while it is face down, bestowed or lastingly changed. */
  trueCard?: string;
  faceDown?: 'morph' | 'manifest';
  /** Sacrificed at the next cleanup step. */
  brief?: boolean;
  /** The creature it is paired with (soulbond). */
  paired?: string;
  /** On the holder of a delayed ability: the permanent it is about. */
  /** Players who have looked at this face-down permanent. */
  seenBy?: PlayerId[];
  watches?: string;
  /** The turn it was last saddled; what crewed or saddled it, and on which turn. */
  saddled?: number;
  helpedBy?: { turn: number; ids: string[] };
  /** The Ring-bearer of this player. */
  bearer?: PlayerId;
  /** This emblem is The Ring. */
  ring?: boolean;
}

export interface PlayerState {
  life: number;
  library: string[];
  hand: string[];
  graveyard: string[];
  exile: string[];
  battlefield: Permanent[];
  /** Emblems: like permanents, but nothing can touch them. */
  emblems?: Permanent[];
  /** Phased out: they are treated as though they don't exist. */
  phased?: Permanent[];
  /** How many of the player's next untap steps, turns, combat phases ("combats": all of a turn) are skipped. */
  skips?: Partial<Record<'untap' | 'turn' | 'combat' | 'combats', number>>;
  landsPlayedThisTurn: number;
  deckOut: boolean;
  /** An effect said this player loses the game. */
  lost?: boolean;
  /** Unspent mana; empties when the step changes. */
  mana?: Color2[];
  /** Unspent mana with a restriction, a rider or a longer life. */
  tiedMana?: TiedMana[];
  /** Nothing is tapped for them: they pay with the mana they tapped for themself. */
  paysByHand?: true;
  poison?: number;
  energy?: number;
  speed?: number;
  /** How often the Ring has tempted this player. */
  ring?: number;
  experience?: number;
  prevent?: number;
  /** Exiled cards this player may play. */
  playable?: { id: string; until: number; only?: number; free?: boolean; anyMana?: boolean; exileAfter?: boolean; castOnly?: boolean; /** Mana paid instead of the mana cost. */ cost?: string; /** Only until the end step of the turn `until`. */ tillEnd?: boolean; if?: Cond }[];
  /** The dungeon this player is in and the room reached. */
  dungeon?: { id: string; room: number };
  dungeonsDone?: number;
  /** The city's blessing ('blessing'), an enduring story ('story'). */
  honors?: string[];
  /** Mana in the pool that lasts beyond the current step. */
  manaKept?: { c: Color2; until: 'endCombat' | 'turn' }[];
  /** Exiled cards waiting to be cast. Foretold ones are face down. */
  aside?: Record<string, AsideCard>;
}

export interface StackItem {
  id: string;
  kind: 'spell' | 'ability';
  controller: PlayerId;
  /** The card instance for a spell (and the source permanent for an ability). */
  card: string;
  targets: string[];
  abilityIndex?: number;
  abilityName?: string;
  /** Triggered abilities and modal spells carry their own effects. */
  effects?: Effect[];
  targetKinds?: TargetKind[];
  subject?: string;
  subjectPlayer?: PlayerId;
  amount?: number;
  x?: number;
  kicked?: boolean;
  modes?: number[];
  flashback?: boolean;
  /** A copy of a spell: it stops existing when it leaves the stack. */
  copy?: boolean;
  /** A Saga's chapter ability. */
  chapter?: boolean;
  /** How often the source had transformed when this was put on the stack. */
  turned?: number;
  /** Cast from hand. */
  fromHand?: boolean;
  /** What was sacrificed, discarded... to pay for it. */
  paid?: string[];
  /** The card's owner, when someone else cast it. */
  owner?: PlayerId;
  /** Remembered cards of a delayed effect. */
  mem?: string[];
  /** The zone it was cast from. */
  from?: Zone;
  /** The definition it had on the stack, for spells remembered after they left it. */
  as?: string;
  used?: string[];
  spent?: string;
  /** Tags of the sources of the mana spent on it, one per mana: snow, Treasure, Cave. */
  spentKinds?: string[];
  uncounterable?: boolean;
  /** What the permanent it becomes gets from the mana spent on it. */
  entersWith?: NonNullable<ManaRider['enters']>[];
  trueCard?: string;
  /** What it becomes has haste (suspend). */
  haste?: boolean;
  /** The spell this ability triggered from. */
  spell?: StackItem;
}

export interface QueuedTrigger {
  controller: PlayerId;
  source: string;
  text: string;
  if?: Cond;
  targets: TargetKind[];
  upTo?: boolean;
  chosen: string[];
  effects: Effect[];
  modes?: AbilityMode[];
  /** Choosing the first mode exerts the source; the second does nothing. */
  exert?: boolean;
  choose?: { min: number; max: number; fresh?: boolean };
  /** Modes chosen so far. */
  taken?: number[];
  subject?: string;
  subjectPlayer?: PlayerId;
  amount?: number;
  chapter?: boolean;
  mem?: string[];
  /** Ids of what was sacrificed for it. */
  paid?: string[];
  spell?: StackItem;
}

export interface CombatState {
  attackers: string[];
  /** Attackers attacking a planeswalker instead of the player: attacker id -> planeswalker id. */
  targets?: Record<string, string>;
  /** blocker permanent id -> attacker permanent id */
  blocks: Record<string, string>;
  blocksDeclared?: boolean;
  damageDone: boolean;
  firstStrikeRoundDone?: boolean;
  /** Attackers that became blocked without a blocker; attackers banded together. */
  forced?: string[];
  bands?: string[][];
}

export type ChoiceKind = 'cards' | 'yesNo' | 'option';

export type ChoiceEffect =
  | RulesChoice
  | { kind: 'discard'; player: PlayerId; count: number }
  | { kind: 'cleanupDiscard'; player: PlayerId; count: number }
  | { kind: 'searchLand'; player: PlayerId; count: number; tapped: boolean; oneToHand?: boolean }
  | { kind: 'scry'; player: PlayerId; count: number; surveil?: boolean }
  | { kind: 'may'; player: PlayerId; cost?: string; effects: Effect[]; otherwise: Effect[] }
  | { kind: 'triggerTarget'; player: PlayerId; ids: string[] }
  | { kind: 'triggerMode'; player: PlayerId; indices: number[] }
  | { kind: 'edict'; player: PlayerId; count: number; act?: PickAct }
  | { kind: 'unless'; player: PlayerId; pay: Payment; effects: Effect[]; then: Effect[] }
  | { kind: 'choose'; player: PlayerId; options: Effect[][] }
  | { kind: 'proliferate'; player: PlayerId }
  | { kind: 'populate'; player: PlayerId; how?: { tapped?: boolean; attacking?: boolean; haste?: boolean } }
  | { kind: 'bolster'; player: PlayerId; count: number; subtype?: string }
  | { kind: 'exploreBin'; player: PlayerId; card: string }
  | { kind: 'connive'; player: PlayerId; count: number; perm: string }
  | { kind: 'payX'; player: PlayerId; cost: string; effects: Effect[]; energy?: boolean }
  | { kind: 'handPick'; player: PlayerId; victim: PlayerId; exile?: boolean }
  | { kind: 'search'; player: PlayerId; to: 'hand' | 'battlefield' | 'top'; tapped?: boolean }
  | { kind: 'dig'; player: PlayerId; count: number; rest: 'bottom' | 'graveyard' | 'top'; reveal?: boolean }
  | { kind: 'legendRule'; player: PlayerId; ids: string[] }
  /** `more`: one of several payments (`any`: none is a valid answer; `power`/`mv`: the total needed). */
  | { kind: 'payCost'; player: PlayerId; count: number; action: Action; more?: boolean; any?: boolean; power?: number; mv?: number }
  | { kind: 'castNow'; player: PlayerId; effect: Extract<Effect, { kind: 'castNow' }>; ask: 'cast' | 'how' | 'target' | 'pay'; ids: string[]; count?: number; power?: number; mv?: number }
  | { kind: 'manifestDread'; player: PlayerId; cloak?: boolean; attach?: boolean }
  | { kind: 'mulliganBottom'; player: PlayerId; count: number }
  /** A choice as a permanent enters (`perm`), or one inside a resolving effect. */
  | { kind: 'entry'; player: PlayerId; what: EntryChoice; values: string[]; perm?: string; effects?: Effect[] }
  | { kind: 'counterUnlessPay'; player: PlayerId; spellId: string; amount: number; cost: string }
  | { kind: 'zone'; player: PlayerId; e: ZoneEffect; op: ZoneOp }
  | { kind: 'r2'; player: PlayerId; op: R2Op };

/** What is being decided in a zone effect's choice. `good`: taking more is good for the chooser. */
export type ZoneOp =
  | { op: 'take'; good: boolean; from: PlayerId }
  | { op: 'ifYes'; cost?: string; effects: Effect[]; otherwise: Effect[] }
  | { op: 'vote'; votes: number[] }
  | { op: 'retarget'; ids: string[] }
  | { op: 'castCard' }
  | { op: 'castModes'; card: string; sets: number[][] }
  | { op: 'castTarget'; card: string; modes?: number[]; targets: string[]; ids: string[] }
  | { op: 'castPay'; card: string; modes?: number[]; targets: string[] }
  | { op: 'host' }
  | { op: 'clone' };

export type AfterEffect = 'finishResolution' | 'finishCleanup' | 'finishUntap' | 'finishMulligan' | 'none';

export interface EffectCtx {
  controller: PlayerId;
  /** How many times this ability has resolved this turn, once counted. */
  resolved?: number;
  /** Mana this ability has added so far, when something wants to know. */
  made?: Color2[];
  sourceId?: string;
  stackItemId?: string;
  targets: string[];
  /** Spell card resolving (for its colours). */
  card?: string;
  subject?: string;
  subjectPlayer?: PlayerId;
  amount?: number;
  x?: number;
  kicked?: boolean;
  paid?: string[];
  /** What this spell or ability has done so far. */
  done?: Partial<Record<DoneFact, number>>;
  /** Cards being looked at, and cards chosen or moved ("those cards"). */
  pool?: string[];
  /** Every card that was looked at last. */
  seen?: string[];
  /** Nothing has been chosen from the pool yet: all of it is remembered. */
  whole?: boolean;
  mem?: string[];
  /** What chosen permanents are attached to. */
  host?: string;
  each?: PlayerId;
  wins?: number;
  losses?: number;
  rolled?: number;
  votes?: number[];
  used?: string[];
  spent?: string;
  spentKinds?: string[];
  from?: Zone;
  spell?: StackItem;
  /** Information about targets as the spell or ability began to resolve. */
  known?: Record<string, KnownInfo>;
  /** Permanents that left the battlefield because of this; copies of cards it made; objects collected so far. */
  goneIds?: string[];
  /** Cards this moved without their being on the battlefield: which card, whose, how. */
  movedCards?: { card: string; p: PlayerId; how: 'milled' | 'discarded' | 'exiledCards' }[];
  copies?: string[];
  kept?: string[];
  /** Whose permanents a group effect is limited to. */
  side?: PlayerId;
  /** Definition of the resolving spell, for its colours. */
  spellDef?: string;
  turned?: number;
  /** What anyone sacrifices now is remembered in `paid`. */
  noteAll?: boolean;
}

export interface KnownInfo { controller: PlayerId; power: number; toughness: number; mv: number; counters: number; /** The card of a spell that was on the stack. */ spell?: string }

export interface PendingResume {
  effect: ChoiceEffect;
  ctx: EffectCtx;
  remaining: Effect[];
  after: AfterEffect;
}

export interface PendingChoice {
  id: string;
  player: PlayerId;
  kind: ChoiceKind;
  purpose: string;
  prompt: string;
  zone?: Zone;
  candidates?: CardRef[];
  min?: number;
  max?: number;
  options?: string[];
  /** The options are targets. */
  aims?: Aims;
  resume: PendingResume;
}

/** What a choice between targets is about, for a screen that lets players click them. */
export interface Aims {
  /** For each option the permanent, card, player or stack item; '' for no target. */
  ids: string[];
  /** What needs the target: a permanent or card, or an item on the stack. */
  from: string;
  /** The targets chosen before this one. */
  picked?: string[];
  /** The target it already has, which may stay: the first option. */
  now?: string;
}

export interface CardRef {
  instanceId: string;
  cardId: string;
}

export interface GameState {
  /** Permanents tapped for mana by hand since the last other action. `fixed`: something came of it, so it cannot be taken back. */
  floated?: { perm: string; mana: Color2[]; tied: TiedMana[]; fixed?: boolean }[];
  version: string;
  seed: number;
  rng: number;
  cardDefs: Record<string, CardDef>;
  cardOf: CardInstanceMap;
  nextInstance: number;
  nextStackId: number;
  nextChoiceId: number;
  phase: Phase;
  turn: number;
  turnLimit: number;
  activePlayer: PlayerId;
  firstPlayer: PlayerId;
  priority: PlayerId | null;
  step: Step;
  consecutivePasses: number;
  players: Record<PlayerId, PlayerState>;
  stack: StackItem[];
  combat: CombatState | null;
  pending: PendingChoice | null;
  mulligan: Record<PlayerId, { count: number; kept: boolean }>;
  winner: PlayerId | null;
  endReason: EndReason | null;
  /** Additional phases still to come after this one, and the step the turn then goes on with. */
  extraPhases?: ('combat' | 'main')[];
  phaseResume?: Step;
  /** Combat phases that began this turn; the active player has none this turn. */
  combats?: number;
  noCombat?: boolean;
  /** Each player's last turn. */
  lastTurnOf?: Partial<Record<PlayerId, number>>;
  /** When it isn't 20. */
  startLife?: number;
  /** What stays tapped in the untap step being worked out, and the questions already answered. */
  untapPlan?: { keep: string[]; asked: string[] };
  /** Who blocked whom this turn (blocker, attacker). */
  duels?: [string, string][];
  triggerQueue?: QueuedTrigger[];
  /** "At the beginning of the next end step" effects. */
  /** Triggers waiting for one of these permanents to die or leave (`whenLater`); `turn`: only during that turn. */
  watched?: { ids: string[]; ev: 'dies' | 'leaves'; turn?: number; text: string; controller: PlayerId; source: string; targets?: TargetKind[]; upTo?: boolean; effects: Effect[]; mem?: string[] }[];
  delayed?: { controller: PlayerId; source: string; effects: Effect[]; targets: string[]; at?: DelayedAt; subject?: string; subjectPlayer?: PlayerId; mem?: string[]; turn?: number }[];
  /** Triggered abilities put on the stack since a player last did something; stops endless loops. */
  chain?: number;
  /** Cards about to enter that need a decision first (what an Aura enchants, what a Clone copies). */
  arriving?: { card: string; controller: PlayerId; owner: PlayerId; how?: EnterHow }[];
  initiative?: PlayerId;
  /** Copies of spells that left the stack while an ability still refers to them. */
  goneSpells?: Record<string, StackItem>;
  /** Cards that were exiled face down, and who may look at them ('': nobody). */
  downExile?: Record<string, PlayerId | ''>;
  monarch?: PlayerId;
  /** Extra turns to take, next first. */
  extraTurns?: PlayerId[];
  /** The current turn is one of those. */
  extraTurnNow?: boolean;
  /** Last known information about permanents that left this turn. */
  left?: Record<string, { perm: Permanent; creature?: boolean; card?: string; def?: CardDef; linked?: string[] } & KnownInfo>;
  day?: 'day' | 'night';
  /** Spells each player cast last turn. */
  lastCast?: Partial<Record<PlayerId, number>>;
  /** Definitions of permanents changed by continuous effects or choices (see layers.ts). Never mutated, only replaced. */
  derived?: Record<string, CardDef>;
  /** The turn ends as soon as the current effect is done. */
  /** Cards exiled face down, by who may look at them. */
  veiled?: Record<string, PlayerId>;
  turnEnding?: boolean;
  /** Choices still to be made for permanents that just entered. */
  entering?: { perm: string; what: EntryChoice }[];
  clock?: number;
  /** Cards exiled with a permanent, for its abilities that refer to them. */
  linked?: Record<string, string[]>;
  /** Things that happened this turn. */
  turnFacts?: { /** Creature types of what attacked ('*': all of them). */ attackedAs?: string[]; /** What spells cast this turn were paid with, by card and by stack id. */ paidWith?: Record<string, { s: string; kinds?: string[] }>; /** The graveyards as this turn began. */ gyStart?: string[]; /** Permanents that died, entered, were sacrificed or put into a graveyard this turn. */ log?: { ev: 'died' | 'in' | 'sac' | 'toGy'; p: PlayerId; id: string }[]; drewFirst?: PlayerId[]; uses?: Record<string, number>; dealers?: string[]; counts?: Record<string, number>; discarded?: string[]; hit?: Partial<Record<PlayerId, string[]>>; died?: boolean; fog?: boolean; attacked?: PlayerId; drawn?: Partial<Record<PlayerId, number>>; cast?: Partial<Record<PlayerId, number>>; damaged?: PlayerId[]; tally?: Record<string, number>; hurtBy?: Record<string, string[]>; /** Permanents that entered: under whose control, and the card (none for one that came face down). */ came?: { id: string; by: PlayerId; card?: string }[]; spells?: Partial<Record<PlayerId, string[]>>; playedFrom?: string[] };
}

export interface GameConfig {
  cards: CardDef[] | Record<string, CardDef>;
  life?: number;
  turnLimit?: number;
  firstPlayer?: PlayerId;
  skipDeckValidation?: boolean;
  skipMulligans?: boolean;
}

export type DeckInput = [string[], string[]] | { p1: string[]; p2: string[] };

/** What an action costs a player who pays by hand, as long as the mana in their pool does not cover it. */
export interface ToPay {
  cost: string;
  /** They have to tap for more mana first. Without this, creatures, artifacts or cards can pay for the rest. */
  short?: true;
}

export type Action =
  | { type: 'keepHand' }
  | { type: 'mulligan' }
  | { type: 'playLand'; card: string; face?: number }
  | { type: 'castSpell'; toPay?: ToPay; card: string; targets?: string[]; x?: number; modes?: number[]; kicked?: boolean; flashback?: boolean; face?: number; pay?: string[]; /** Way of casting and optional costs, by name; `split`: how `pay` divides over several costs. */ way?: string; extra?: string[]; split?: number[] }
  | { type: 'activateAbility'; toPay?: ToPay; permanent: string; ability: number; targets?: string[]; x?: number; pay?: string[]; split?: number[] }
  /** Actions that do not use the stack. `alt` turns a manifested card face up for its mana cost. */
  /** Tap a permanent for mana that stays in the pool. `mana`: one letter for each mana it gives, as listed by the legal actions. */
  | { type: 'tapForMana'; permanent: string; mana: string }
  /** Take back tapping it, while nothing else has happened since. */
  | { type: 'untapMana'; permanent: string }
  /** Turn automatic payment on or off, at any time. Without it only the mana in the pool is spent. */
  | { type: 'autoPay'; on: boolean }
  | { type: 'special'; toPay?: ToPay; card: string; how: 'suspend' | 'foretell' | 'plot' | 'faceUp'; x?: number; alt?: boolean; pay?: string[]; split?: number[] }
  /** `targets` sends attackers at a planeswalker; the others attack the player. */
  | { type: 'declareAttackers'; attackers: string[]; targets?: Record<string, string> }
  | { type: 'declareBlockers'; blocks: Record<string, string> }
  | { type: 'pass' }
  | { type: 'resolveChoice'; choiceId: string; selected?: string[]; yes?: boolean; option?: number }
  | { type: 'concede' };

export type DamageKind = 'combat' | 'spell' | 'ability' | 'fight';

export type GameEvent =
  | { type: 'gameCreated'; firstPlayer: PlayerId; life: number }
  | { type: 'mulliganTaken'; player: PlayerId; count: number }
  | { type: 'keptHand'; player: PlayerId; mulligans: number }
  | { type: 'turnStarted'; player: PlayerId; turn: number }
  | { type: 'turnEnded'; player: PlayerId; turn: number }
  | { type: 'stepChanged'; player: PlayerId; step: Step; turn: number }
  | { type: 'cardsDrawn'; player: PlayerId; cards: string[]; count: number }
  | { type: 'cardDiscarded'; player: PlayerId; card: string }
  | { type: 'cardsMoved'; player: PlayerId; cards: string[]; from: 'library' | 'graveyard' | 'hand' | 'exile' | 'stack'; to: 'graveyard' | 'hand' | 'library' | 'battlefield' | 'exile'; count: number; /** Moved face down: only this player sees the cards. */ faceDown?: boolean }
  | { type: 'libraryShuffled'; player: PlayerId }
  /** Cards (definitions) shown to everyone. */
  | { type: 'revealed'; player: PlayerId; cards: string[]; from?: 'library' | 'hand' }
  | { type: 'coinFlipped'; player: PlayerId; won: boolean }
  | { type: 'dieRolled'; player: PlayerId; sides: number; result: number }
  | { type: 'voted'; player: PlayerId; option: string }
  | { type: 'explored'; player: PlayerId; permanentId: string }
  | { type: 'keywordAction'; player: PlayerId; name: string; permanentId?: string; other?: string; amount?: number }
  | { type: 'speedChanged'; player: PlayerId; from: number; to: number }
  | { type: 'ringTempted'; player: PlayerId; bearer?: string }
  | { type: 'helped'; player: PlayerId; permanentId: string; by: string[]; how: 'crew' | 'saddle' | 'station' }
  | { type: 'becameReady'; player: PlayerId; permanentId: string; how: 'crew' | 'saddle' }
  | { type: 'permanentUnattached'; player: PlayerId; permanentId: string; card: string }
  | { type: 'energyGained'; player: PlayerId; count: number }
  | { type: 'spellCopied'; player: PlayerId; card: string; stackId: string }
  | { type: 'dungeonRoom'; player: PlayerId; dungeon: string; room: string }
  | { type: 'dungeonDone'; player: PlayerId }
  | { type: 'scryed'; player: PlayerId; count: number; surveil?: boolean }
  | { type: 'tapped' | 'untapped'; player: PlayerId; permanentId: string }
  | { type: 'countersPut'; player: PlayerId; permanentId: string; count: number; name?: string; by?: PlayerId }
  | { type: 'searched'; player: PlayerId; card: string; to: 'battlefield' | 'hand' }
  | { type: 'landPlayed'; player: PlayerId; card: string; permanentId: string; /** Not from the hand. */ from?: 'graveyard' | 'exile' | 'library' }
  | { type: 'manaPaid'; player: PlayerId; cost: string; sources: string[]; helped?: number }
  | { type: 'tappedForMana'; player: PlayerId; permanentId: string }
  | { type: 'spellCast'; player: PlayerId; card: string; stackId: string; targets: string[] }
  | { type: 'abilityActivated'; player: PlayerId; permanent: string; card: string; ability: number; name: string; targets: string[]; loyalty?: boolean; stackId?: string }
  | { type: 'spellCountered'; player: PlayerId; card: string; by: string }
  | { type: 'spellFizzled'; player: PlayerId; card: string }
  | { type: 'spellResolved'; player: PlayerId; card: string }
  | { type: 'permanentEntered'; player: PlayerId; card: string; permanentId: string; token?: boolean; tapped?: boolean }
  | { type: 'permanentLeft'; owner: PlayerId; controller: PlayerId; card: string; permanentId: string; to: 'graveyard' | 'exile' | 'hand' | 'library'; token?: boolean; reason: string }
  | { type: 'permanentAttached'; card: string; permanentId: string; target: string }
  | { type: 'lifeGained'; player: PlayerId; amount: number; total: number }
  | { type: 'lifeLost'; player: PlayerId; amount: number; total: number }
  | { type: 'damageDealt'; target: string; source: string | null; /** The spell that dealt it, when no permanent did. */ card?: string; amount: number; kind: DamageKind; controller?: PlayerId; poison?: boolean }
  | { type: 'creatureDestroyed'; permanentId: string; card: string; controller: PlayerId; reason: 'damage' | 'destroy' | 'toughness' | 'sacrifice' }
  | RulesEvent
  | { type: 'attacked'; player: PlayerId; attackers: string[]; targets?: Record<string, string> }
  | { type: 'blocked'; player: PlayerId; blocks: Record<string, string> }
  | { type: 'combatDamageDone'; player: PlayerId }
  | { type: 'tokenCreated'; player: PlayerId; permanentId: string; card: string }
  | { type: 'choiceRequested'; player: PlayerId; choiceId: string; purpose: string }
  | { type: 'choiceResolved'; player: PlayerId; choiceId: string }
  | { type: 'controlChanged'; permanentId: string; card: string; player: PlayerId }
  | { type: 'regenerated'; permanentId: string; card: string; player: PlayerId }
  | { type: 'abilityTriggered'; player: PlayerId; permanent: string; card: string; name: string; targets: string[] }
  | { type: 'emblemCreated'; player: PlayerId; card: string; permanentId: string; text: string }
  | { type: 'transformed'; player: PlayerId; permanentId: string; card: string }
  | { type: 'dayChanged'; to: 'day' | 'night'; from?: 'day' | 'night' }
  | { type: 'countReached'; player: PlayerId; permanentId: string; card: string; name: string; from: number; to: number }
  | { type: 'doorUnlocked'; player: PlayerId; permanentId: string; card: string; door: number; full?: boolean }
  | { type: 'cardsRevealed'; player: PlayerId; cards: string[] }
  | { type: 'entryChosen'; player: PlayerId; card: string; value: string }
  /** A card was put aside in exile; `card` is empty for the opponent of someone who foretold. */
  | { type: 'setAside'; player: PlayerId; card: string; how: AsideKind }
  | { type: 'turnedFaceUp'; player: PlayerId; permanentId: string; card: string }
  | { type: 'turnLimitReached' }
  | { type: 'gameEnded'; winner: PlayerId; reason: EndReason };

export interface ApplyResultOk {
  ok: true;
  state: GameState;
  events: GameEvent[];
}
export interface ApplyResultErr {
  ok: false;
  error: string;
}
export type ApplyResult = ApplyResultOk | ApplyResultErr;

export interface CreateGameResult {
  state: GameState;
  events: GameEvent[];
}
