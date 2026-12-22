// Core types for the Magic TCG rules engine. The state is plain JSON so it can be
// serialized, sent over the wire after redaction, and resumed deterministically.

export type PlayerId = 'p1' | 'p2';
export type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export type CardType = 'land' | 'creature' | 'artifact' | 'enchantment' | 'instant' | 'sorcery' | 'planeswalker';
export type Phase = 'setup' | 'play' | 'ended';
export type Step = 'upkeep' | 'main1' | 'beginCombat' | 'declareAttackers' | 'declareBlockers' | 'combatDamage' | 'endCombat' | 'main2' | 'end';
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
  /** The k, nk, power and toughness limits only apply to the creatures of a mixed list ("artifact or creature with flying"). */
  lc?: boolean;
  pmin?: number; pmax?: number; tmin?: number; tmax?: number; mvmin?: number; mvmax?: number;
  tap?: boolean; atk?: boolean; blk?: boolean; tok?: boolean; ctr?: boolean;
  /** Not the source itself. */
  oth?: boolean;
  ctl?: 'you' | 'opp';
  /** Also allows players. */
  pl?: 'any' | 'opp';
}
export type QueryKind = `q:${string}`;

/** A number read from the game; effects multiply their printed amount by it. */
export type Amt =
  | { n: 'count'; q: QueryKind }
  | { n: 'power' | 'toughness' | 'mv' | 'counters'; of: 'self' | 'subject' | 'chosen0' | 'chosen1' }
  | { n: 'x' } | { n: 'named'; name: string } | { n: 'event' }
  | { n: 'hand'; who: 'you' | 'opponent' };

export type Cond =
  | { k: 'kicked' } | { k: 'yourTurn' } | { k: 'died' } | { k: 'attacked' }
  | { k: 'count'; q: QueryKind; min?: number; max?: number }
  | { k: 'life'; min?: number; max?: number }
  | { k: 'hand'; max: number }
  | { k: 'recent' } | { k: 'evolve' } | { k: 'attacking' } | { k: 'oppLife'; max: number } | { k: 'oppDamaged' } | { k: 'monarch' }
  /** Named counters on the source. */
  | { k: 'counters'; name: string; min?: number; max?: number }
  | { k: 'energy'; min: number }
  /** The source entered the battlefield this turn. */
  | { k: 'entered' }
  | { k: 'and'; all: Cond[] } | { k: 'or'; any: Cond[] }
  /** Spells cast last turn: by everyone together at most `max`, or by one player at least `min`. */
  | { k: 'lastTurnSpells'; min?: number; max?: number }
  /** Day or night; neither when `is` is left out. */
  | { k: 'day'; is?: 'day' | 'night' }
  /** The source has a designation such as "prepared". */
  | { k: 'mark'; name: string }
  | { k: 'noPlus' } | { k: 'noMinus' } | { k: 'not'; c: Cond };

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
  | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject';

/** Limits a group (a query) to permanents one player controls: "each creature target player controls". */
export interface Side { side?: EffectTarget }

export type PermanentEffectTarget =
  | 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'triggerCreature'
  | 'allCreatures' | 'allOtherCreatures' | 'eachCreature' | 'opponentsCreatures' | 'creaturesYouControl' | 'otherCreaturesYouControl'
  | 'allArtifacts' | 'allEnchantments' | 'allNonlandPermanents' | 'subject' | 'attachedTo' | QueryKind;

/** Abilities printed on a token; `text` next to it holds their words. */
export type TokenAbilities = Pick<CardDef, 'triggers' | 'static' | 'activated' | 'mana'>;

/** `per` multiplies the printed number by a value read from the game. */
export type Effect =
  | { kind: 'damage'; target: PermanentEffectTarget | 'opponent' | 'eachOpponent' | 'eachPlayer' | 'you' | 'triggerPlayer' | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject' | 'attacked' | 'subjectAttacked'; amount: number; per?: Amt; from?: 'chosen0' } & Side
  | { kind: 'destroy'; target: PermanentEffectTarget; noRegen?: boolean } & Side
  | { kind: 'exile'; target: PermanentEffectTarget; controllerGainsLife?: boolean; untilLeaves?: boolean } & Side
  | { kind: 'returnToHand'; target: PermanentEffectTarget } & Side
  | { kind: 'toLibrary'; target: PermanentEffectTarget; top?: boolean; shuffle?: boolean }
  | { kind: 'pump'; target: PermanentEffectTarget; power: number; toughness: number; keywords?: Keyword[]; duration?: 'endOfTurn' | 'yourNextTurn'; per?: Amt } & Side
  | { kind: 'tap'; target: PermanentEffectTarget; stun?: boolean; /** Skips its next untap step without being tapped now. */ onlyStun?: boolean } & Side
  | { kind: 'untap'; target: PermanentEffectTarget } & Side
  | { kind: 'addCounters'; target: PermanentEffectTarget; count: number; per?: Amt }
  | { kind: 'fight'; a: 'chosen0' | 'chosen1' | 'self'; b: 'chosen0' | 'chosen1' }
  | { kind: 'draw'; player: EffectTarget; count: number; per?: Amt }
  | { kind: 'discard'; player: EffectTarget; count: number; per?: Amt; random?: boolean }
  | { kind: 'gainLife'; player: EffectTarget; amount: number; per?: Amt }
  | { kind: 'loseLife'; player: EffectTarget; amount: number; per?: Amt }
  | { kind: 'mill'; player: EffectTarget; count: number; per?: Amt }
  | { kind: 'scry'; player: EffectTarget; count: number; surveil?: boolean }
  | { kind: 'createTokens'; attachSource?: boolean; count: number; power: number; toughness: number; colors: Color[]; subtypes: string[]; name?: string; keywords?: Keyword[]; artifact?: boolean; enchantment?: boolean; tapped?: boolean; attacking?: boolean; per?: Amt; forPlayer?: EffectTarget; abilities?: TokenAbilities; text?: string; hasteNow?: boolean; atEnd?: 'exile' | 'sacrifice' }
  | { kind: 'namedToken'; name: 'Treasure' | 'Food' | 'Clue' | 'Blood'; count: number; tapped?: boolean; per?: Amt }
  | { kind: 'searchLand'; count: number; tapped: boolean; oneToHand?: boolean }
  | { kind: 'search'; q: QueryKind; count: number; to: 'hand' | 'battlefield' | 'top'; tapped?: boolean }
  | { kind: 'dig'; count: number; take: number; q?: QueryKind; rest: 'bottom' | 'graveyard' | 'top'; optional?: boolean }
  | { kind: 'counterSpell'; target: 'chosen0'; exile?: boolean }
  | { kind: 'counterUnlessPay'; target: 'chosen0'; amount: number; cost?: string; per?: Amt }
  | { kind: 'returnFromGraveyardToHand'; target: 'chosen0' }
  | { kind: 'fromGraveyard'; exileIfLeaves?: boolean; target: 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'subject'; to: 'hand' | 'battlefield' | 'exile' | 'libraryTop' | 'libraryBottom'; transformed?: boolean; tapped?: boolean; counters?: number; ownerControls?: boolean; haste?: boolean }
  | { kind: 'exileGraveyard'; player: EffectTarget }
  | { kind: 'sacrifice'; target: PermanentEffectTarget }
  | { kind: 'edict'; player: EffectTarget; q: QueryKind; count: number }
  | { kind: 'attach'; target: 'chosen0' | 'subject' }
  | { kind: 'gainControl'; target: PermanentEffectTarget; untilEndOfTurn?: boolean } & Side
  | { kind: 'loseGame'; player: EffectTarget }
  | { kind: 'setLife'; player: EffectTarget; amount: number }
  | { kind: 'regenerate'; target: PermanentEffectTarget }
  | { kind: 'addMana'; mana: Color2[]; per?: Amt }
  | { kind: 'may'; prompt: string; cost?: string; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'cond'; if: Cond; effects: Effect[]; otherwise?: Effect[] }
  | { kind: 'delay'; effects: Effect[]; at?: 'upkeep' }
  | { kind: 'fog' }
  | { kind: 'prevent'; target: EffectTarget; amount: number; per?: Amt }
  /** Put named counters on the source, or on `target`. */
  | { kind: 'named'; name: string; count: number; per?: Amt; target?: PermanentEffectTarget }
  | { kind: 'energy'; count: number; per?: Amt }
  | { kind: 'monarch' }
  /** With `until`, a triggered ability that only lasts for a while. */
  | { kind: 'emblem'; text: string; until?: 'endOfTurn' | 'yourNextTurn'; player?: EffectTarget; triggers?: TriggerDef[]; static?: StaticEffect[] }
  /** Until end of turn it is also a creature with this size (its printed size when omitted). */
  | { kind: 'animate'; target: PermanentEffectTarget; power?: number; toughness?: number; keywords?: Keyword[]; subtypes?: string[]; colors?: Color[]; artifact?: boolean; duration?: 'yourNextTurn' | 'permanent' }
  | { kind: 'copyToken'; of: PermanentEffectTarget; count: number; haste?: boolean; exileAtEnd?: boolean; tapped?: boolean }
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
  | { kind: 'noop' };

export type TriggerEvent =
  | 'enters' | 'dies' | 'leaves' | 'toGraveyard' | 'attacks' | 'attacksAlone' | 'youAttack' | 'blocks' | 'becomesBlocked'
  | 'combatDamagePlayer' | 'damagePlayer' | 'dealtDamage' | 'upkeep' | 'endStep' | 'beginCombat'
  | 'cast' | 'gainLife' | 'draw' | 'discard' | 'sacrificed'
  /** A loyalty ability of `who` was activated. */
  | 'loyaltyAbility'
  | 'main1' | 'transforms' | 'dayChanges' | 'chapter' | 'levels' | 'unlocked';

export interface AbilityMode { text: string; targets?: TargetKind[]; effects: Effect[] }

/** A triggered ability. It uses the stack, and its targets are chosen as it is put there. */
export interface TriggerDef {
  on: TriggerEvent;
  /** The object that must cause the event: this permanent, what it is attached to, or anything matching a query. */
  who?: 'self' | 'attachedTo' | QueryKind;
  /** Damage events: damage dealt to a planeswalker counts too. */
  walkers?: boolean;
  /** Attacks: only when the creature attacks a player, not a planeswalker. */
  atPlayer?: boolean;
  /** Whose step, spell, draw... it must be (relative to the controller). */
  player?: 'you' | 'opp' | 'any';
  if?: Cond;
  targets?: TargetKind[];
  /** The targets are optional ("up to one target"). */
  upTo?: boolean;
  effects: Effect[];
  modes?: AbilityMode[];
  once?: boolean;
  /** Only the nth time it happens each turn (draws and spells). */
  nth?: number;
  /** `youAttack`: how many creatures it takes, counted as attackers are declared. */
  attackers?: { min: number; max?: number };
  /** Saga chapters this is the ability of. */
  chapters?: number[];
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
  /** Craft: exile this and one other matching permanent you control or card from your graveyard. */
  craft?: QueryKind;
  /** Tap other untapped creatures with this much total power. */
  crew?: number;
  /** A loyalty ability: change this planeswalker's loyalty by this much ('X' removes X). */
  loyalty?: number | 'X';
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
  /** ...unless this holds: then at instant speed. */
  instantIf?: Cond;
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
  /** As this land enters you may pay this much life; if you don't, it enters tapped. */
  entersPay?: number;
  /** It is exiled instead of being put into a graveyard. */
  exileInstead?: boolean;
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
  /** Counters other than +1/+1 ones. */
  counters?: Record<string, number>;
  /** Damage that will be prevented this turn. */
  prevent?: number;
  /** An Aura that took control of this, and who gets it back. */
  /** The card it is again once a temporary change ends. */
  animatedFrom?: string;
  /** The changed card it stays beyond this turn, and until whose turn. */
  lasting?: { card: string; until: PlayerId | 'always' | 'endOfTurn' };
  exileIfLeaves?: boolean;
  /** Class level, solved, prepared. */
  marks?: Record<string, number>;
  /** How often it has transformed. */
  turned?: number;
  /** The change to apply again if it turns over while temporarily changed. */
  animation?: Extract<Effect, { kind: 'animate' }>;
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
  /** Emblems: like permanents, but nothing can touch them. */
  emblems?: Permanent[];
  landsPlayedThisTurn: number;
  deckOut: boolean;
  /** An effect said this player loses the game. */
  lost?: boolean;
  /** Unspent mana; empties when the step changes. */
  mana?: Color2[];
  poison?: number;
  energy?: number;
  prevent?: number;
  /** Exiled cards this player may play. */
  playable?: { id: string; until: number; only?: number }[];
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
  chapter?: boolean;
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
  | { kind: 'dig'; player: PlayerId; count: number; rest: 'bottom' | 'graveyard' | 'top' }
  | { kind: 'legendRule'; player: PlayerId; ids: string[] }
  | { kind: 'payCost'; player: PlayerId; count: number; action: Action }
  | { kind: 'mulliganBottom'; player: PlayerId; count: number }
  | { kind: 'counterUnlessPay'; player: PlayerId; spellId: string; amount: number; cost: string };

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
  /** Information about targets as the spell or ability began to resolve. */
  known?: Record<string, KnownInfo>;
  /** Whose permanents a group effect is limited to. */
  side?: PlayerId;
  /** Definition of the resolving spell, for its colours. */
  spellDef?: string;
  turned?: number;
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
  delayed?: { controller: PlayerId; source: string; effects: Effect[]; targets: string[]; at?: 'upkeep' }[];
  monarch?: PlayerId;
  /** Extra turns to take, next first. */
  extraTurns?: PlayerId[];
  /** Last known information about permanents that left this turn. */
  left?: Record<string, { perm: Permanent; creature?: boolean; card?: string } & KnownInfo>;
  day?: 'day' | 'night';
  /** Spells each player cast last turn. */
  lastCast?: Partial<Record<PlayerId, number>>;
  /** Things that happened this turn. */
  turnFacts?: { died?: boolean; fog?: boolean; attacked?: PlayerId; drawn?: Partial<Record<PlayerId, number>>; cast?: Partial<Record<PlayerId, number>>; damaged?: PlayerId[] };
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
  | { type: 'playLand'; card: string; face?: number }
  | { type: 'castSpell'; card: string; targets?: string[]; x?: number; modes?: number[]; kicked?: boolean; flashback?: boolean; face?: number; pay?: string[] }
  | { type: 'activateAbility'; permanent: string; ability: number; targets?: string[]; x?: number; pay?: string[] }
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
  | { type: 'cardsMoved'; player: PlayerId; cards: string[]; from: 'library' | 'graveyard' | 'hand' | 'exile'; to: 'graveyard' | 'hand' | 'library' | 'battlefield' | 'exile'; count: number }
  | { type: 'libraryShuffled'; player: PlayerId }
  | { type: 'scryed'; player: PlayerId; count: number }
  | { type: 'searched'; player: PlayerId; card: string; to: 'battlefield' | 'hand' }
  | { type: 'landPlayed'; player: PlayerId; card: string; permanentId: string }
  | { type: 'manaPaid'; player: PlayerId; cost: string; sources: string[] }
  | { type: 'spellCast'; player: PlayerId; card: string; stackId: string; targets: string[] }
  | { type: 'abilityActivated'; player: PlayerId; permanent: string; card: string; ability: number; name: string; targets: string[]; loyalty?: boolean }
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
