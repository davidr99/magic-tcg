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
  /** Attacking, blockers have been declared, and it is not blocked. */
  unb?: boolean;
  /** Face down. */
  fd?: boolean;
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
  | { n: 'hand'; who: 'you' | 'opponent' }
  /** How many times an optional cost (by its name) was paid. */
  | { n: 'paid'; name: string }
  /** Mana spent to cast it: all of it, of one colour, or the number of different colours. */
  | { n: 'spent'; c?: Color | 'colors' }
  /** Greatest or total power among permanents matching the query. */
  | { n: 'maxPower' | 'sumPower'; q: QueryKind };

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
  /** An optional cost or way of casting (by its name) was used. */
  | { k: 'paid'; name: string; min?: number }
  | { k: 'spent'; c: Color; min: number }
  /** Zone it was cast from; 'any' = it was cast at all. */
  | { k: 'castFrom'; zone: 'hand' | 'graveyard' | 'exile' | 'any' }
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

export type PermanentEffectTarget =
  | 'chosen0' | 'chosen1' | 'chosen2' | 'self' | 'triggerCreature'
  | 'allCreatures' | 'allOtherCreatures' | 'eachCreature' | 'opponentsCreatures' | 'creaturesYouControl' | 'otherCreaturesYouControl'
  | 'allArtifacts' | 'allEnchantments' | 'allNonlandPermanents' | 'subject' | 'attachedTo' | QueryKind;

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
  | { kind: 'createTokens'; attachSource?: boolean; count: number; power: number; toughness: number; colors: Color[]; subtypes: string[]; name?: string; keywords?: Keyword[]; artifact?: boolean; enchantment?: boolean; tapped?: boolean; attacking?: boolean; per?: Amt; forPlayer?: EffectTarget }
  | { kind: 'namedToken'; name: 'Treasure' | 'Food' | 'Clue' | 'Blood'; count: number; tapped?: boolean; per?: Amt; forPlayer?: EffectTarget }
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
  | { kind: 'animate'; target: PermanentEffectTarget; power?: number; toughness?: number; keywords?: Keyword[]; subtypes?: string[]; colors?: Color[]; artifact?: boolean; /** It lasts. */ forever?: boolean }
  | { kind: 'copyToken'; of: PermanentEffectTarget; count: number; haste?: boolean; exileAtEnd?: boolean; tapped?: boolean; per?: Amt; /** Its power and toughness, if not the original's. */ size?: number }
  /** You choose a matching card from that player's hand. */
  | { kind: 'handPick'; player: EffectTarget; q?: QueryKind; exile?: boolean }
  | { kind: 'extraTurn'; player?: EffectTarget }
  /** Exile cards from the top of your library; you may play them until end of turn (or your next turn's end). */
  | { kind: 'impulse'; count: number; next?: boolean }
  | { kind: 'shuffle'; player: EffectTarget }
  /** Top cards of your library onto the battlefield face down (cloak: with ward {2}; dread: one of the top two). */
  | { kind: 'manifest'; count: number; cloak?: boolean; dread?: boolean; /** Attach the source to it. */ attach?: boolean; per?: Amt }
  /** Cast a card now: `id`, or the source card. Free without `cost`. If it is not cast it goes to `else`. */
  | { kind: 'castNow'; id?: string; cost?: string; pay?: AbilityCost; else?: 'graveyard' | 'hand'; haste?: boolean; step?: CastNowStep }
  /** Exile from the top until a cheaper nonland card (discover: mana value at most `discover`), then maybe cast it. */
  | { kind: 'cascade'; discover?: number }
  /** Those exiled cards that are still there go to the bottom of your library in a random order. */
  | { kind: 'restBottom'; ids: string[] }
  /** Copy the spell this ability triggered from. */
  | { kind: 'copyThisSpell'; count: number; per?: Amt; /** The opponent makes the copies. */ opponent?: boolean; /** Copy this targeted spell instead. */ target?: 'chosen0' }
  /** Choose new targets for a copied spell. */
  | { kind: 'retarget'; item: string; at: number }
  /** Take a time counter off the suspended source; it is cast when none are left. */
  | { kind: 'suspendTick' }
  /** Put the source from your hand onto the battlefield tapped and attacking. */
  | { kind: 'ninja' }
  /** Exile the source; it may be cast again on a later turn. */
  | { kind: 'warpExile' }
  /** The source stops being a creature while attached (reconfigure), or is itself again. */
  | { kind: 'reconfigure'; off?: boolean }
  | { kind: 'noop' };

export type TriggerEvent =
  | 'enters' | 'dies' | 'leaves' | 'toGraveyard' | 'attacks' | 'attacksAlone' | 'youAttack' | 'blocks' | 'becomesBlocked'
  | 'combatDamagePlayer' | 'damagePlayer' | 'dealtDamage' | 'upkeep' | 'endStep' | 'beginCombat'
  | 'cast' | 'gainLife' | 'draw' | 'discard' | 'sacrificed'
  | 'turnedUp';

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
  /** Other cards or permanents used up to pay (chosen while paying). */
  take?: CostTake[];
  /** Pay X life. */
  lifeX?: boolean;
}

/** Cards or permanents of yours that pay for something. `behold`: on the battlefield or in hand. */
export interface CostTake {
  from: 'hand' | 'graveyard' | 'battlefield' | 'behold';
  do: 'exile' | 'bounce' | 'tap' | 'discard' | 'sacrifice' | 'reveal' | 'blight' | 'emerge' | 'harmonize' | 'delve';
  q: QueryKind;
  /** Cards matching this count too. */
  or?: QueryKind;
  count: number;
  /** X of them. */
  x?: boolean;
  /** As many as you like with this total power / mana value. */
  power?: number;
  mv?: number;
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
}

/** Why a card waits in exile. */
export type AsideKind = 'foretold' | 'plotted' | 'warped' | 'suspended' | 'rebound';
export interface AsideCard { how: AsideKind; turn: number; time?: number }
/** What has been settled so far about a card being cast by an effect. */
export interface CastNowStep { how?: number; targets?: string[]; pay?: string[]; split?: number[] }

/** An extra or alternative way to cast a card. */
export interface CastOptions {
  modes?: {
    min: number; max: number; list: AbilityMode[];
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
  less?: { n: number; per?: Amt; if?: Cond; /** Only when it targets something like this. */ aim?: TargetKind }[];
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
}

export interface CardInstanceMap {
  [instanceId: string]: string; // instance id -> card def id
}

export interface Modifier {
  power: number;
  toughness: number;
  keywords?: Keyword[];
  expires: 'endOfTurn' | 'permanent';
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
  exileIfLeaves?: boolean;
  heldBy?: { aura: string; from: PlayerId };
  /** How it was cast. */
  kicked?: boolean;
  x?: number;
  /** Ways and optional costs used to cast it, mana spent (as "RRG"), and the zone it was cast from. */
  paid?: string[];
  spent?: string;
  from?: Zone;
  /** The card it really is while it is face down, bestowed or lastingly changed. */
  trueCard?: string;
  faceDown?: 'morph' | 'manifest';
  /** Sacrificed at the next cleanup step. */
  brief?: boolean;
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
  playable?: { id: string; until: number }[];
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
  paid?: string[];
  spent?: string;
  from?: Zone;
  trueCard?: string;
  /** A copy of a spell: not a card, so it goes nowhere afterwards. */
  copy?: boolean;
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
  subject?: string;
  subjectPlayer?: PlayerId;
  amount?: number;
  spell?: StackItem;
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
  /** `more`: one of several payments (`any`: none is a valid answer; `power`/`mv`: the total needed). */
  | { kind: 'payCost'; player: PlayerId; count: number; action: Action; more?: boolean; any?: boolean; power?: number; mv?: number }
  | { kind: 'castNow'; player: PlayerId; effect: Extract<Effect, { kind: 'castNow' }>; ask: 'cast' | 'how' | 'target' | 'pay'; ids: string[]; count?: number; power?: number; mv?: number }
  | { kind: 'manifestDread'; player: PlayerId; cloak?: boolean; attach?: boolean }
  | { kind: 'retarget'; player: PlayerId; item: string; at: number; ids: string[] }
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
  paid?: string[];
  spent?: string;
  from?: Zone;
  spell?: StackItem;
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
  delayed?: { controller: PlayerId; source: string; effects: Effect[]; targets: string[]; at?: 'upkeep' }[];
  monarch?: PlayerId;
  /** Extra turns to take, next first. */
  extraTurns?: PlayerId[];
  /** Last known information about permanents that left this turn. */
  left?: Record<string, { perm: Permanent; creature?: boolean; card?: string } & KnownInfo>;
  /** Things that happened this turn. */
  turnFacts?: { discarded?: string[]; hit?: Partial<Record<PlayerId, string[]>>; died?: boolean; fog?: boolean; attacked?: PlayerId; drawn?: Partial<Record<PlayerId, number>>; cast?: Partial<Record<PlayerId, number>>; damaged?: PlayerId[] };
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
  | { type: 'castSpell'; card: string; targets?: string[]; x?: number; modes?: number[]; kicked?: boolean; flashback?: boolean; pay?: string[]; /** Way of casting and optional costs, by name; `split`: how `pay` divides over several costs. */ way?: string; extra?: string[]; split?: number[] }
  | { type: 'activateAbility'; permanent: string; ability: number; targets?: string[]; x?: number; pay?: string[]; split?: number[] }
  /** Actions that do not use the stack. `alt` turns a manifested card face up for its mana cost. */
  | { type: 'special'; card: string; how: 'suspend' | 'foretell' | 'plot' | 'faceUp'; x?: number; alt?: boolean; pay?: string[]; split?: number[] }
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
  | { type: 'cardsMoved'; player: PlayerId; cards: string[]; from: 'library' | 'graveyard' | 'hand' | 'exile'; to: 'graveyard' | 'hand' | 'library' | 'battlefield' | 'exile'; count: number }
  | { type: 'libraryShuffled'; player: PlayerId }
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
  /** A card was put aside in exile; `card` is empty for the opponent of someone who foretold. */
  | { type: 'setAside'; player: PlayerId; card: string; how: AsideKind }
  | { type: 'turnedFaceUp'; player: PlayerId; permanentId: string; card: string }
  | { type: 'revealed'; player: PlayerId; cards: string[] }
  | { type: 'spellCopied'; player: PlayerId; card: string; stackId: string }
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
