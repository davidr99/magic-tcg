// Core types for the Magic TCG rules engine. The state is plain JSON so it can be
// serialized, sent over the wire after redaction, and resumed deterministically.

export type PlayerId = 'p1' | 'p2';
export type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export type CardType = 'land' | 'creature' | 'artifact' | 'enchantment' | 'instant' | 'sorcery' | 'planeswalker';
export type Phase = 'setup' | 'play' | 'ended';
export type Step = 'upkeep' | 'main1' | 'beginCombat' | 'declareAttackers' | 'declareBlockers' | 'combatDamage' | 'endCombat' | 'main2' | 'end';
export type EndReason = 'life' | 'deckOut' | 'concede' | 'turnLimit';
export type Zone = 'library' | 'hand' | 'battlefield' | 'graveyard' | 'exile' | 'stack';

export type Keyword =
  | 'flying' | 'reach' | 'vigilance' | 'haste' | 'trample'
  | 'firstStrike' | 'doubleStrike' | 'deathtouch' | 'lifelink'
  | 'hexproof' | 'shroud' | 'defender' | 'menace' | 'flash'
  | 'indestructible' | 'prowess' | 'unblockable' | 'cantBlock'
  | 'cantAttack' | 'mustAttack' | 'doesntUntap' | 'blocksOnlyFlying' | 'uncounterable'
  | 'fear' | 'intimidate' | 'shadow' | 'horsemanship' | 'skulk' | 'changeling' | 'infect' | 'wither'
  | 'plainswalk' | 'islandwalk' | 'swampwalk' | 'mountainwalk' | 'forestwalk'
  | 'proW' | 'proU' | 'proB' | 'proR' | 'proG';

export type ManaColor = Color | 'C' | 'any';

export interface ManaProduction {
  /** Colours this source can produce. "any" = one mana of any colour. */
  colors: ManaColor[];
  /** Fixed output of more than one mana, e.g. ["C","C"]; `colors` then lists the distinct colours. */
  units?: Color2[];
  /** The source is sacrificed when tapped for mana (Treasure). */
  sacrifice?: boolean;
}

export type Color2 = Color | 'C';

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
  /** Any of these card types / all of these / none of these. */
  t?: string[]; all?: string[]; nt?: string[];
  /** Any of these subtypes / supertypes, or none of them. */
  st?: string[]; nst?: string[]; sup?: string[]; nsup?: string[];
  /** Any of these colours / none of these; colourless; multicoloured. */
  c?: Color[]; nc?: Color[]; cl?: boolean; mc?: boolean;
  k?: Keyword; nk?: Keyword;
  pmin?: number; pmax?: number; tmin?: number; tmax?: number; mvmin?: number; mvmax?: number;
  tap?: boolean; atk?: boolean; blk?: boolean; tok?: boolean; ctr?: boolean;
  /** Not the source itself. */
  oth?: boolean;
  ctl?: 'you' | 'opp';
  /** Also allows players. */
  pl?: 'any' | 'opp';
  /** Any of these names (lower case). */
  nm?: string[];
  /** Target slots only: from the same graveyard as the first target. */
  one?: boolean;
}
export type QueryKind = `q:${string}`;

/** A number read from the game; effects multiply their printed amount by it. */
export type Amt =
  | { n: 'count'; q: QueryKind }
  | { n: 'power' | 'toughness' | 'mv' | 'counters'; of: 'self' | 'subject' | 'chosen0' | 'chosen1' }
  | { n: 'x' } | { n: 'named'; name: string } | { n: 'event' }
  | { n: 'hand'; who: 'you' | 'opponent' }
  /** Remembered cards matching `q`: how many, or the total of a characteristic. */
  /** The remembered cards, or with `all` everything revealed until them. */
  | { n: 'mem'; q?: QueryKind; sum?: 'mv' | 'power' | 'toughness'; all?: boolean }
  /** Coins won or lost by the last flip, the last die roll, votes for an option. */
  | { n: 'wins' } | { n: 'losses' } | { n: 'rolled' } | { n: 'votes'; i: number }
  | { n: 'cardsIn'; zone: 'hand' | 'graveyard' | 'library'; of: EffectTarget; q?: QueryKind }
  /** Permanents that player controls. */
  | { n: 'controls'; of: EffectTarget; q: QueryKind }
  /** Card types among cards in your graveyard. */
  | { n: 'typesInGraveyard' }
  | { n: 'sum'; a: Amt; plus: number; times?: number };

export type Cond =
  | { k: 'kicked' } | { k: 'yourTurn' } | { k: 'died' } | { k: 'attacked' }
  | { k: 'count'; q: QueryKind; min?: number; max?: number }
  | { k: 'life'; min?: number; max?: number }
  | { k: 'hand'; max: number }
  | { k: 'recent' } | { k: 'evolve' } | { k: 'attacking' } | { k: 'oppLife'; max: number } | { k: 'oppDamaged' } | { k: 'monarch' }
  /** Named counters on the source. */
  | { k: 'counters'; name: string; min?: number; max?: number }
  | { k: 'energy'; min: number }
  | { k: 'and'; all: Cond[] } | { k: 'or'; any: Cond[] }
  | { k: 'noPlus' } | { k: 'noMinus' } | { k: 'not'; c: Cond }
  /** A number read from the game, compared with fixed numbers or (with `cmp`) relative to another one. */
  | { k: 'amt'; a: Amt; min?: number; max?: number; cmp?: Amt }
  /** The source card is in its owner's graveyard. */
  | { k: 'inGraveyard' }
  /** The source is on the battlefield. */
  | { k: 'here' }
  /** The remembered card is still in this zone. */
  | { k: 'memIn'; zone: 'library' | 'exile' | 'hand' | 'graveyard' }
  /** A remembered card shares a creature type with the source. */
  | { k: 'sharesType' }
  /** An object of this ability, as it is or last was, has these printed qualities. */
  | { k: 'objIs'; of: 'self' | 'subject' | 'mem' | 'chosen0' | 'chosen1' | 'chosen2'; q: QueryKind };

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
  | 'you' | 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'triggerCreature'
  | 'opponent' | 'eachOpponent' | 'eachPlayer' | 'triggerPlayer'
  | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject'
  /** The player an `eachDoes` effect is currently about. */
  | 'each';

export type PermanentEffectTarget =
  | 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'triggerCreature'
  | 'allCreatures' | 'allOtherCreatures' | 'eachCreature' | 'opponentsCreatures' | 'creaturesYouControl' | 'otherCreaturesYouControl'
  | 'allArtifacts' | 'allEnchantments' | 'allNonlandPermanents' | 'subject' | 'attachedTo' | 'mem' | QueryKind;

/** `per` multiplies the printed number by a value read from the game. */
export type Effect =
  | { kind: 'damage'; target: PermanentEffectTarget | 'opponent' | 'eachOpponent' | 'eachPlayer' | 'you' | 'triggerPlayer' | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject'; amount: number; per?: Amt; from?: 'chosen0' }
  | { kind: 'destroy'; target: PermanentEffectTarget; noRegen?: boolean }
  | { kind: 'exile'; target: PermanentEffectTarget; controllerGainsLife?: boolean; untilLeaves?: boolean }
  | { kind: 'returnToHand'; target: PermanentEffectTarget }
  | { kind: 'toLibrary'; target: PermanentEffectTarget; top?: boolean; shuffle?: boolean }
  | { kind: 'pump'; target: PermanentEffectTarget; power: number; toughness: number; keywords?: Keyword[]; duration?: 'endOfTurn'; per?: Amt }
  | { kind: 'tap'; target: PermanentEffectTarget; stun?: boolean }
  | { kind: 'untap'; target: PermanentEffectTarget }
  | { kind: 'addCounters'; target: PermanentEffectTarget; count: number; per?: Amt }
  | { kind: 'fight'; a: 'chosen0' | 'chosen1' | 'self'; b: 'chosen0' | 'chosen1' }
  | { kind: 'draw'; player: EffectTarget; count: number; per?: Amt }
  | { kind: 'discard'; player: EffectTarget; count: number; per?: Amt; random?: boolean }
  | { kind: 'gainLife'; player: EffectTarget; amount: number; per?: Amt }
  | { kind: 'loseLife'; player: EffectTarget; amount: number; per?: Amt }
  | { kind: 'mill'; player: EffectTarget; count: number; per?: Amt }
  | { kind: 'scry'; player: EffectTarget; count: number; surveil?: boolean }
  | { kind: 'createTokens'; attachSource?: boolean; count: number; power: number; toughness: number; colors: Color[]; subtypes: string[]; name?: string; keywords?: Keyword[]; artifact?: boolean; enchantment?: boolean; tapped?: boolean; attacking?: boolean; legendary?: boolean; per?: Amt; forPlayer?: EffectTarget }
  | { kind: 'namedToken'; name: 'Treasure' | 'Food' | 'Clue' | 'Blood'; forPlayer?: EffectTarget; count: number; tapped?: boolean; per?: Amt }
  | { kind: 'searchLand'; count: number; tapped: boolean; oneToHand?: boolean }
  | { kind: 'search'; q: QueryKind; count: number; to: 'hand' | 'battlefield' | 'top'; tapped?: boolean }
  | { kind: 'dig'; count: number; take: number; q?: QueryKind; rest: 'bottom' | 'graveyard'; optional?: boolean }
  | { kind: 'counterSpell'; target: 'chosen0'; exile?: boolean }
  | { kind: 'counterUnlessPay'; target: 'chosen0'; amount: number; cost?: string; per?: Amt }
  | { kind: 'returnFromGraveyardToHand'; target: 'chosen0' }
  | { kind: 'fromGraveyard'; exileIfLeaves?: boolean; target: 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'subject'; to: 'hand' | 'battlefield' | 'exile' | 'libraryTop' | 'libraryBottom'; tapped?: boolean; counters?: number; ownerControls?: boolean; haste?: boolean }
  | { kind: 'exileGraveyard'; player: EffectTarget }
  | { kind: 'sacrifice'; target: PermanentEffectTarget }
  | { kind: 'edict'; player: EffectTarget; q: QueryKind; count: number }
  | { kind: 'attach'; target: 'chosen0' | 'subject' }
  | { kind: 'gainControl'; target: 'chosen0'; untilEndOfTurn?: boolean }
  | { kind: 'regenerate'; target: PermanentEffectTarget }
  | { kind: 'addMana'; mana: Color2[]; per?: Amt }
  | { kind: 'may'; prompt: string; cost?: string; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'cond'; if: Cond; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'delay'; effects: Effect[]; at?: 'upkeep' }
  | { kind: 'fog' }
  | { kind: 'prevent'; target: EffectTarget; amount: number; per?: Amt }
  | { kind: 'named'; name: string; count: number; per?: Amt }
  | { kind: 'energy'; count: number; per?: Amt }
  | { kind: 'monarch' }
  /** Until end of turn it is also a creature with this size (its printed size when omitted). */
  | { kind: 'animate'; target: PermanentEffectTarget; power?: number; toughness?: number; keywords?: Keyword[]; subtypes?: string[]; colors?: Color[]; artifact?: boolean }
  | { kind: 'copyToken'; of: PermanentEffectTarget; count: number; haste?: boolean; exileAtEnd?: boolean; tapped?: boolean; except?: CopyExcept; attacking?: boolean }
  /** You choose a matching card from that player's hand. */
  | { kind: 'handPick'; player: EffectTarget; q?: QueryKind; exile?: boolean }
  | { kind: 'extraTurn'; player?: EffectTarget }
  /** Exile cards from the top of your library; you may play them until end of turn (or your next turn's end). */
  | { kind: 'impulse'; count: number; next?: boolean }
  | { kind: 'shuffle'; player: EffectTarget }
  | ZoneEffect
  | { kind: 'noop' };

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
}

/** Changes to a copy ("except it's a 1/1 and has flying"). */
export interface CopyExcept {
  power?: number; toughness?: number;
  keywords?: Keyword[];
  addTypes?: CardType[]; addSubtypes?: string[];
  /** Replace the colours / creature types. */
  colors?: Color[]; onlySubtypes?: string[];
  nonlegendary?: boolean;
  /** Enters with this many +1/+1 counters. */
  counters?: number;
}

/**
 * Moving cards between zones, copying and chance (see zones.ts). `gather` collects cards into a
 * pool, `take` lets a player choose from it, and `place` moves the pool, the chosen ("mem") cards,
 * or another object. All three work wherever the cards are.
 */
export type ZoneEffect =
  | { kind: 'gather'; from: ('top' | 'hand' | 'randomHand' | 'library' | 'graveyard' | 'battlefield' | 'mem')[]; player?: EffectTarget; count?: number; per?: Amt; q?: QueryKind; reveal?: boolean }
  /** Reveal from the top of the library until `count` matching cards are found (they are remembered; the rest is the pool). */
  | { kind: 'gatherUntil'; player?: EffectTarget; q: QueryKind; count?: number; per?: Amt; hidden?: boolean }
  | { kind: 'take'; q?: QueryKind; min?: number; max: number; per?: Amt; who?: EffectTarget; to: Dest; how?: EnterHow; random?: boolean; add?: boolean; reveal?: boolean; ordered?: boolean; totalMv?: number }
  | { kind: 'place'; what: 'mem' | 'pool' | 'self' | 'card' | 'subject' | 'chosen0' | 'chosen1' | 'chosen2' | QueryKind; from?: Zone; to: Dest; how?: EnterHow; keep?: boolean }
  | { kind: 'moveAll'; player: EffectTarget; from: ('hand' | 'graveyard' | 'library')[]; q?: QueryKind; to: Dest; how?: EnterHow }
  /** Run the effects once for each of those players; 'each' then names that player. */
  | { kind: 'eachDoes'; player: EffectTarget; effects: Effect[] }
  | { kind: 'setEach'; id: PlayerId }
  /** A player picks one of the options. */
  | { kind: 'choose'; who: EffectTarget; prompt: string; options: { text: string; effects: Effect[]; if?: Cond }[] }
  | { kind: 'playerMay'; who: EffectTarget; prompt: string; cost?: string; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'flip'; count?: number; per?: Amt; untilLose?: boolean; who?: EffectTarget }
  | { kind: 'roll'; sides: number; count?: number }
  | { kind: 'vote'; options: string[]; effects?: Effect[][] }
  | { kind: 'clash' }
  | { kind: 'explore'; target: PermanentEffectTarget }
  /** Copy a spell on the stack: the target, the spell that caused the trigger, or this one. */
  | { kind: 'copySpell'; target: 'chosen0' | 'subject' | 'this'; count?: number; per?: Amt; retarget?: boolean; except?: CopyExcept; who?: EffectTarget }
  | { kind: 'retarget'; item: string; slot: number }
  | { kind: 'returnSpell'; target: 'chosen0' | 'subject'; to: Dest }
  /** Cast a card without paying its mana cost. */
  | { kind: 'castFree'; from: 'mem' | 'pool' | 'hand' | 'graveyard'; q?: QueryKind; count?: number; exileAfter?: boolean }
  /** You may play the remembered cards from where they are: this turn, until your next turn ends, or as long as they stay exiled. */
  | { kind: 'mayPlay'; until: 'turn' | 'next' | 'always'; free?: boolean; anyMana?: boolean; exileAfter?: boolean; castOnly?: boolean; what?: 'mem' | 'chosen0' }
  /** Becomes a copy of something, until end of turn or for good. */
  | { kind: 'become'; target: PermanentEffectTarget; of: PermanentEffectTarget; endOfTurn?: boolean; except?: CopyExcept }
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
  /** "When you do, ...": a new ability goes on the stack, choosing its own targets. */
  | { kind: 'reflex'; text: string; targets: TargetKind[]; upTo?: boolean; effects: Effect[] }
  /** Reveal the remembered cards. */
  | { kind: 'showMem' }
  | { kind: 'venture'; undercity?: boolean }
  | { kind: 'enterRoom'; dungeon: string; room: number }
  | { kind: 'initiative' };

export type TriggerEvent =
  | 'enters' | 'dies' | 'leaves' | 'toGraveyard' | 'attacks' | 'attacksAlone' | 'youAttack' | 'blocks' | 'becomesBlocked'
  | 'combatDamagePlayer' | 'damagePlayer' | 'dealtDamage' | 'upkeep' | 'endStep' | 'beginCombat'
  | 'cast' | 'gainLife' | 'draw' | 'discard' | 'sacrificed'
  | 'explored' | 'coinWon' | 'castOrCopy';

export interface AbilityMode { text: string; targets?: TargetKind[]; effects: Effect[] }

/** A triggered ability. It uses the stack, and its targets are chosen as it is put there. */
export interface TriggerDef {
  on: TriggerEvent;
  /** The object that must cause the event: this permanent, what it is attached to, or anything matching a query. */
  who?: 'self' | 'attachedTo' | QueryKind;
  /** Whose step, spell, draw... it must be (relative to the controller). */
  player?: 'you' | 'opp' | 'any';
  if?: Cond;
  targets?: TargetKind[];
  /** The targets are optional ("up to one target"). */
  upTo?: boolean;
  effects: Effect[];
  modes?: AbilityMode[];
  once?: boolean;
  /** Works while the card is in its owner's graveyard instead of on the battlefield. */
  zone?: 'graveyard';
  /** Only the nth time it happens each turn (draws and spells). */
  nth?: number;
  text?: string;
}

export type StaticEffect =
  | { kind: 'anthem'; scope: 'you' | 'otherCreaturesYouControl'; subtype?: string; power: number; toughness: number; keywords?: Keyword[] }
  | { kind: 'attachedPump'; power: number; toughness: number; keywords?: Keyword[] }
  | { kind: 'attachedCantAttackOrBlock' }
  /** Bonus to what this is attached to, to itself, or to every permanent matching `q`. */
  | { kind: 'bonus'; to: 'attached' | 'self' | QueryKind; power: number; toughness: number; keywords?: Keyword[]; per?: Amt; if?: Cond }
  /** Spells cost less generic mana (more when negative). */
  | { kind: 'costLess'; q: QueryKind; n: number; who: 'you' | 'opp' | 'any'; if?: Cond }
  | { kind: 'extraLand'; n: number }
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
  | { kind: 'control' };

export interface AbilityCost {
  mana?: string;
  tap?: boolean;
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
  /** Tap other untapped creatures with this much total power. */
  crew?: number;
  /** Return this permanent / other permanents you control to their owners' hands. */
  returnSelf?: boolean;
  bounce?: { q: QueryKind; count: number; exile?: boolean };
  /** Exile cards from your graveyard. */
  exileCards?: { q: QueryKind; count: number };
  /** What the discarded cards must be. */
  discardQ?: QueryKind;
  /** Cards discarded at random. */
  discardRandom?: number;
}

/** An extra or alternative way to cast a card. */
export interface CastOptions {
  modes?: { min: number; max: number; list: AbilityMode[] };
  kicker?: string;
  /** The kicker is a buyback cost: the card returns to hand. */
  buyback?: boolean;
  /** Another cost that may be paid instead of the mana cost; it counts as kicked. */
  alt?: { name: string; cost: string; if?: Cond };
  flashback?: string;
  /** Generic mana the spell costs less. */
  less?: { n: number; per?: Amt; if?: Cond }[];
  /** Creatures (convoke) or artifacts (improvise) may be tapped to help pay. */
  help?: 'convoke' | 'improvise';
  /** Additional cost paid while casting. */
  additional?: AbilityCost;
}

export interface ActivatedAbility {
  name?: string;
  cost: AbilityCost;
  targets?: TargetKind[];
  effects: Effect[];
  /** Can only be activated during your main phase with an empty stack. */
  sorcery?: boolean;
  once?: boolean;
  /** Can only be activated while this holds. */
  if?: Cond;
  /** Zone the ability works from (default: the battlefield). */
  zone?: 'hand' | 'graveyard';
}

export interface SpellCastTrigger {
  filter: 'noncreature' | 'instantOrSorcery' | 'creature';
  effects: Effect[];
}

export interface CardDef {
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
  blockLimit?: { q?: QueryKind; max?: number };
  toxic?: number;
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
  entersCounters?: { name?: string; count: number; per?: Amt; if?: Cond };
  /** May enter as a copy of a permanent matching the query. */
  /** Enters tapped unless its controller reveals such a card from their hand. */
  revealOrTapped?: QueryKind;
  cloneOf?: { q: QueryKind; except?: CopyExcept; must?: boolean };
}

export interface CardInstanceMap {
  [instanceId: string]: string; // instance id -> card def id
}

export interface Modifier {
  power: number;
  toughness: number;
  keywords?: Keyword[];
  /** 'nextTurn': until the start of `by`'s next turn. */
  expires: 'endOfTurn' | 'permanent' | 'nextTurn';
  by?: PlayerId;
  sourceId?: string;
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
  /** The printed card of something that is (or became) a copy. */
  copiedFrom?: string;
  /** Exiled instead of dying this turn. */
  exileIfDies?: boolean;
  exileIfLeaves?: boolean;
  heldBy?: { aura: string; from: PlayerId };
  /** How it was cast. */
  kicked?: boolean;
  x?: number;
}

export interface PlayerState {
  life: number;
  library: string[];
  hand: string[];
  graveyard: string[];
  exile: string[];
  battlefield: Permanent[];
  landsPlayedThisTurn: number;
  deckOut: boolean;
  /** Unspent mana; empties when the step changes. */
  mana?: Color2[];
  poison?: number;
  energy?: number;
  prevent?: number;
  /** Exiled cards this player may play. */
  playable?: { id: string; until: number; free?: boolean; anyMana?: boolean; exileAfter?: boolean; castOnly?: boolean }[];
  /** The dungeon this player is in and the room reached. */
  dungeon?: { id: string; room: number };
  dungeonsDone?: number;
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
  /** A copy: it is not a card and ceases to exist. */
  copy?: boolean;
  /** The card's owner, when someone else cast it. */
  owner?: PlayerId;
  /** Remembered cards of a delayed effect. */
  mem?: string[];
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
  subject?: string;
  subjectPlayer?: PlayerId;
  amount?: number;
  mem?: string[];
}

export interface CombatState {
  attackers: string[];
  /** blocker permanent id -> attacker permanent id */
  blocks: Record<string, string>;
  blocksDeclared?: boolean;
  damageDone: boolean;
  firstStrikeRoundDone?: boolean;
}

export type ChoiceKind = 'cards' | 'yesNo' | 'option';

export type ChoiceEffect =
  | { kind: 'discard'; player: PlayerId; count: number }
  | { kind: 'cleanupDiscard'; player: PlayerId; count: number }
  | { kind: 'searchLand'; player: PlayerId; count: number; tapped: boolean; oneToHand?: boolean }
  | { kind: 'scry'; player: PlayerId; count: number; surveil?: boolean }
  | { kind: 'may'; player: PlayerId; cost?: string; effects: Effect[]; otherwise: Effect[] }
  | { kind: 'triggerTarget'; player: PlayerId; ids: string[] }
  | { kind: 'triggerMode'; player: PlayerId; indices: number[] }
  | { kind: 'edict'; player: PlayerId; count: number }
  | { kind: 'handPick'; player: PlayerId; victim: PlayerId; exile?: boolean }
  | { kind: 'search'; player: PlayerId; to: 'hand' | 'battlefield' | 'top'; tapped?: boolean }
  | { kind: 'dig'; player: PlayerId; count: number; rest: 'bottom' | 'graveyard' }
  | { kind: 'payCost'; player: PlayerId; count: number; action: Action }
  | { kind: 'mulliganBottom'; player: PlayerId; count: number }
  | { kind: 'counterUnlessPay'; player: PlayerId; spellId: string; amount: number; cost: string }
  | { kind: 'zone'; player: PlayerId; e: ZoneEffect; op: ZoneOp };

/** What is being decided in a zone effect's choice. `good`: taking more is good for the chooser. */
export type ZoneOp =
  | { op: 'take'; good: boolean; from: PlayerId }
  | { op: 'options'; effects: Effect[][] }
  | { op: 'ifYes'; cost?: string; effects: Effect[]; otherwise: Effect[] }
  | { op: 'vote'; votes: number[] }
  | { op: 'retarget'; ids: string[] }
  | { op: 'castCard' }
  | { op: 'castModes'; card: string; sets: number[][] }
  | { op: 'castTarget'; card: string; modes?: number[]; targets: string[]; ids: string[] }
  | { op: 'castPay'; card: string; modes?: number[]; targets: string[] }
  | { op: 'host' }
  | { op: 'clone' } | { op: 'show' };

export type AfterEffect = 'finishResolution' | 'finishCleanup' | 'finishMulligan' | 'none';

export interface EffectCtx {
  controller: PlayerId;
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
  /** Cards being looked at, and cards chosen or moved ("those cards"). */
  pool?: string[];
  /** Nothing has been chosen from the pool yet: all of it is remembered. */
  whole?: boolean;
  mem?: string[];
  each?: PlayerId;
  wins?: number;
  losses?: number;
  rolled?: number;
  votes?: number[];
  /** Information about targets as the spell or ability began to resolve. */
  known?: Record<string, KnownInfo>;
}

export interface KnownInfo { controller: PlayerId; power: number; toughness: number; mv: number; counters: number }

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
  resume: PendingResume;
}

export interface CardRef {
  instanceId: string;
  cardId: string;
}

export interface GameState {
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
  triggerQueue?: QueuedTrigger[];
  /** "At the beginning of the next end step" effects. */
  delayed?: { controller: PlayerId; source: string; effects: Effect[]; targets: string[]; at?: 'upkeep'; mem?: string[] }[];
  /** Cards about to enter that need a decision first (what an Aura enchants, what a Clone copies). */
  entering?: { card: string; controller: PlayerId; owner: PlayerId; how?: EnterHow }[];
  initiative?: PlayerId;
  /** Copies of spells that left the stack while an ability still refers to them. */
  goneSpells?: Record<string, StackItem>;
  monarch?: PlayerId;
  /** Extra turns to take, next first. */
  extraTurns?: PlayerId[];
  /** Last known information about permanents that left this turn. */
  left?: Record<string, { perm: Permanent; creature?: boolean; as?: string; linked?: string[] } & KnownInfo>;
  /** Cards exiled with a permanent, for its abilities that refer to them. */
  linked?: Record<string, string[]>;
  /** Things that happened this turn. */
  turnFacts?: { died?: boolean; fog?: boolean; attacked?: PlayerId; drawn?: Partial<Record<PlayerId, number>>; cast?: Partial<Record<PlayerId, number>>; damaged?: PlayerId[]; playedFrom?: string[] };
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

export type Action =
  | { type: 'keepHand' }
  | { type: 'mulligan' }
  | { type: 'playLand'; card: string }
  | { type: 'castSpell'; card: string; targets?: string[]; x?: number; modes?: number[]; kicked?: boolean; flashback?: boolean; pay?: string[] }
  | { type: 'activateAbility'; permanent: string; ability: number; targets?: string[]; x?: number; pay?: string[] }
  | { type: 'declareAttackers'; attackers: string[] }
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
  | { type: 'cardsMoved'; player: PlayerId; cards: string[]; from: 'library' | 'graveyard' | 'hand' | 'exile' | 'stack'; to: 'graveyard' | 'hand' | 'library' | 'battlefield' | 'exile'; count: number }
  | { type: 'libraryShuffled'; player: PlayerId }
  /** Cards (definitions) shown to everyone. */
  | { type: 'revealed'; player: PlayerId; cards: string[]; from: 'library' | 'hand' }
  | { type: 'coinFlipped'; player: PlayerId; won: boolean }
  | { type: 'dieRolled'; player: PlayerId; sides: number; result: number }
  | { type: 'voted'; player: PlayerId; option: string }
  | { type: 'explored'; player: PlayerId; permanentId: string }
  | { type: 'spellCopied'; player: PlayerId; card: string; stackId: string }
  | { type: 'dungeonRoom'; player: PlayerId; dungeon: string; room: string }
  | { type: 'scryed'; player: PlayerId; count: number }
  | { type: 'searched'; player: PlayerId; card: string; to: 'battlefield' | 'hand' }
  | { type: 'landPlayed'; player: PlayerId; card: string; permanentId: string }
  | { type: 'manaPaid'; player: PlayerId; cost: string; sources: string[] }
  | { type: 'spellCast'; player: PlayerId; card: string; stackId: string; targets: string[] }
  | { type: 'abilityActivated'; player: PlayerId; permanent: string; card: string; ability: number; name: string; targets: string[] }
  | { type: 'spellCountered'; player: PlayerId; card: string; by: string }
  | { type: 'spellFizzled'; player: PlayerId; card: string }
  | { type: 'spellResolved'; player: PlayerId; card: string }
  | { type: 'permanentEntered'; player: PlayerId; card: string; permanentId: string; token?: boolean; tapped?: boolean }
  | { type: 'permanentLeft'; owner: PlayerId; controller: PlayerId; card: string; permanentId: string; to: 'graveyard' | 'exile' | 'hand' | 'library'; token?: boolean; reason: string }
  | { type: 'permanentAttached'; card: string; permanentId: string; target: string }
  | { type: 'lifeGained'; player: PlayerId; amount: number; total: number }
  | { type: 'lifeLost'; player: PlayerId; amount: number; total: number }
  | { type: 'damageDealt'; target: string; source: string | null; amount: number; kind: DamageKind; controller?: PlayerId }
  | { type: 'creatureDestroyed'; permanentId: string; card: string; controller: PlayerId; reason: 'damage' | 'destroy' | 'toughness' | 'sacrifice' }
  | { type: 'attacked'; player: PlayerId; attackers: string[] }
  | { type: 'blocked'; player: PlayerId; blocks: Record<string, string> }
  | { type: 'combatDamageDone'; player: PlayerId }
  | { type: 'tokenCreated'; player: PlayerId; permanentId: string; card: string }
  | { type: 'choiceRequested'; player: PlayerId; choiceId: string; purpose: string }
  | { type: 'choiceResolved'; player: PlayerId; choiceId: string }
  | { type: 'controlChanged'; permanentId: string; card: string; player: PlayerId }
  | { type: 'regenerated'; permanentId: string; card: string; player: PlayerId }
  | { type: 'abilityTriggered'; player: PlayerId; permanent: string; card: string; name: string; targets: string[] }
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
