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
  | 'proW' | 'proU' | 'proB' | 'proR' | 'proG'
  /** Defender does not stop it attacking; it untaps in the other player's untap step too. */
  | 'ignoresDefender' | 'untapsEachTurn'
  /** Its activated abilities can't be activated (at all / unless they are mana abilities). */
  | 'noActivate' | 'noActivateNonMana'
  | 'cantAttackAlone' | 'cantBlockAlone' | 'mustBlock' | 'mustBeBlocked' | 'lure' | 'assignsToughness' | 'umbraArmor' | 'exileIfDies'
  | ParamKeyword;

/**
 * Keywords with a parameter: a query as JSON, or a number. "pro" protection from; "hexfrom" can't be targeted by
 * opponents' matching sources, "shroudfrom" by anyone's; "cantBlock" can't block matching creatures; "notBy" / "onlyBy" what can('t) block it;
 * "minBlockers" / "maxBlockers"; "ward" a cost.
 */
export type ParamKeyword = `${'pro' | 'hexfrom' | 'shroudfrom' | 'cantBlock' | 'notBy' | 'onlyBy' | 'minBlockers' | 'maxBlockers' | 'ward'}:${string}`;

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
  /** Enchanted / equipped / has any counter / modified (counter, Equipment, or its controller's Aura) / monocoloured. */
  ench?: boolean; eqp?: boolean; anyctr?: boolean; mod?: boolean; mono?: boolean;
  /** Historic: legendary, an artifact or a Saga. */
  hist?: boolean;
  /** Any of these card names. */
  name?: string[];
  /** Entered the battlefield this turn. */
  fresh?: boolean;
  /** Power greater ('gt') or less ('lt') than the source's. */
  pcmp?: 'gt' | 'lt';
}
export type QueryKind = `q:${string}`;

/** A number read from the game; effects multiply their printed amount by it. */
export type Amt =
  | { n: 'count'; q: QueryKind }
  | { n: 'power' | 'toughness' | 'mv' | 'counters'; of: 'self' | 'subject' | 'chosen0' | 'chosen1' }
  | { n: 'x' } | { n: 'named'; name: string } | { n: 'event' }
  | { n: 'hand'; who: 'you' | 'opponent' }
  | { n: 'const'; v: number }
  /** a + b + ..., then k times that. */
  | { n: 'sum'; a: Amt[]; k?: number }
  /** Total or greatest value among matching permanents, or how many different names or colours they have. */
  | { n: 'total' | 'most'; what: 'power' | 'toughness' | 'mv'; q: QueryKind }
  | { n: 'names' | 'colors'; q: QueryKind }
  | { n: 'life' | 'poison'; who: 'you' | 'opponent' }
  /** Card types among cards in your graveyard; basic land types among your lands; mana symbols of these colours among your permanents. */
  | { n: 'gyTypes' } | { n: 'domain' } | { n: 'devotion'; c: Color[] }
  /** Attachments on the source ('self') or on what it is attached to. */
  | { n: 'attachments'; on: 'self' | 'host'; st: string[] }
  /** Something counted this turn (see facts.ts). */
  | { n: 'turn'; f: TurnFact; who: 'you' | 'opponent' };

export type TurnFact = 'cast' | 'castCreature' | 'castNoncreature' | 'castInstantSorcery' | 'drawn' | 'gained' | 'lost' | 'sacrificed' | 'discarded' | 'died' | 'left' | 'entered' | 'attackers';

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
  /** The source, or what it is attached to, matches. */
  | { k: 'self' | 'host'; q: QueryKind }
  /** An amount is within bounds, or more than another one. */
  | { k: 'amt'; a: Amt; min?: number; max?: number } | { k: 'more'; a: Amt; b: Amt }
  /** A target or the subject of the trigger matches, now or as it last existed. */
  | { k: 'is'; of: 'chosen0' | 'chosen1' | 'chosen2' | 'subject'; q: QueryKind }
  /** Never true: it asks for something this game never has, such as a commander. */
  | { k: 'never' };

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
  | { kind: 'damage'; target: PermanentEffectTarget | 'opponent' | 'eachOpponent' | 'eachPlayer' | 'you' | 'triggerPlayer' | 'controllerOf0' | 'controllerOf1' | 'controllerOfSubject'; amount: number; per?: Amt; from?: 'chosen0'; exile?: boolean }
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
  | { kind: 'namedToken'; name: 'Treasure' | 'Food' | 'Clue' | 'Blood'; count: number; tapped?: boolean; per?: Amt }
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
  /** Until end of turn it has another colour, base size or set of abilities; see layers.ts. */
  | { kind: 'change'; target: PermanentEffectTarget; change: Omit<ChangeStatic, 'kind' | 'to' | 'if' | 'per'> }
  | { kind: 'animate'; target: PermanentEffectTarget; power?: number; toughness?: number; keywords?: Keyword[]; subtypes?: string[]; colors?: Color[]; artifact?: boolean }
  | { kind: 'copyToken'; of: PermanentEffectTarget; count: number; haste?: boolean; exileAtEnd?: boolean; tapped?: boolean }
  /** You choose a matching card from that player's hand. */
  | { kind: 'handPick'; player: EffectTarget; q?: QueryKind; exile?: boolean }
  | { kind: 'extraTurn'; player?: EffectTarget }
  /** Exile cards from the top of your library; you may play them until end of turn (or your next turn's end). */
  | { kind: 'impulse'; count: number; next?: boolean }
  | { kind: 'shuffle'; player: EffectTarget }
  /** Choose a colour, type...; "$color" and the like in the effects then stand for it. */
  | { kind: 'choose'; what: EntryChoice; effects: Effect[] }
  | { kind: 'noop' };

export type TriggerEvent =
  | 'enters' | 'dies' | 'leaves' | 'toGraveyard' | 'attacks' | 'attacksAlone' | 'youAttack' | 'blocks' | 'becomesBlocked'
  | 'combatDamagePlayer' | 'damagePlayer' | 'dealtDamage' | 'upkeep' | 'endStep' | 'beginCombat'
  | 'cast' | 'gainLife' | 'draw' | 'discard' | 'sacrificed';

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
  | { kind: 'bonus'; to: 'attached' | 'self' | QueryKind; power: number; toughness: number; keywords?: Keyword[]; per?: Amt; if?: Cond; cda?: boolean }
  /** Spells cost less generic mana (more when negative). */
  | { kind: 'costLess'; q: QueryKind; n: number; who: 'you' | 'opp' | 'any'; if?: Cond; per?: Amt; add?: string }
  | { kind: 'extraLand'; n: number }
  | { kind: 'noMaxHand' }
  /** You control what this is attached to. */
  | { kind: 'control' }
  | ChangeStatic
  | RuleStatic
  | ReplaceStatic
  /** Activated abilities of matching permanents cost less generic mana, but at least `min` mana. */
  | { kind: 'abilityLess'; q: QueryKind; n: number; min: number; equip?: boolean; if?: Cond };

/** Changes what permanents are or which abilities they have (see layers.ts). */
export interface ChangeStatic {
  kind: 'change';
  to: 'attached' | 'self' | QueryKind;
  if?: Cond;
  /** Card types, subtypes, supertypes and colours: replaced, added or removed. */
  types?: CardType[]; addTypes?: CardType[]; notTypes?: CardType[];
  subs?: string[]; addSubs?: string[]; everyCreatureType?: boolean;
  colors?: Color[]; addColors?: Color[];
  /** Loses all abilities, or just these keywords; with `forever` it can't have them at all. */
  lose?: 'all' | Keyword[]; forever?: boolean;
  /** Base power and toughness; `per` multiplies them. */
  power?: number; toughness?: number; per?: Amt;
  /** Abilities it gains, and their text. */
  mana?: ManaProduction; activated?: ActivatedAbility[]; triggers?: TriggerDef[]; statics?: StaticEffect[];
  text?: string;
}

/** Things players can't do, or may do besides the usual. `who` is relative to the permanent's controller. */
export interface RuleStatic {
  kind: 'rule';
  rule: 'cantCast' | 'maxSpells' | 'cantPlayLand' | 'cantGain' | 'uncounterable' | 'flash' | 'hexproof' | 'shroud' | 'skipDraw' | 'lifeLocked'
    | 'cantLose' | 'noPrevent' | 'attackTax' | 'handSize';
  who: 'you' | 'opp' | 'any';
  q?: QueryKind;
  n?: number;
  per?: Amt;
  /** Only during the affected player's own turn, or only during other turns. */
  turn?: 'own' | 'other';
  if?: Cond;
}

/** "If ... would ..., instead": consulted by every damage, life, draw, token, counter, enter and leave (see replace.ts). */
export interface ReplaceStatic {
  kind: 'replace';
  on: 'damage' | 'gainLife' | 'loseLife' | 'draw' | 'token' | 'counter' | 'graveyard' | 'enter';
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
  if?: Cond;
}

/** A choice made as a permanent enters, or while a spell resolves. */
export type EntryChoice =
  | { c: 'color'; not?: Color[] }
  | { c: 'type' } | { c: 'land' }
  | { c: 'word'; list: string[] }
  | { c: 'payLife'; n: number }
  | { c: 'reveal'; q: QueryKind };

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
  /** Choices made as it enters; the answers are kept in `Permanent.chosen`. */
  choose?: EntryChoice[];
  /** An Aura whose own protection does not make it fall off. */
  keepsAura?: boolean;
  /** Set by layers.ts: when it lost its abilities, and single keywords it lost. */
  lostAt?: number;
  lost?: { k: Keyword[]; at: number }[];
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
  stamp?: number;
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
  /** When it entered or was last attached, to order continuous effects. */
  stamp?: number;
  /** When it was last turned into a creature by an effect that ends this turn. */
  animatedAt?: number;
  /** Changes that last until end of turn. */
  changes?: { stamp: number; st: ChangeStatic }[];
  /** What was chosen as it entered. */
  chosen?: Partial<Record<'color' | 'type' | 'land' | 'word', string>>;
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
  playable?: { id: string; until: number }[];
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
  /** A choice as a permanent enters (`perm`), or one inside a resolving effect. */
  | { kind: 'entry'; player: PlayerId; what: EntryChoice; values: string[]; perm?: string; effects?: Effect[] }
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
  left?: Record<string, { perm: Permanent; creature?: boolean; def?: CardDef } & KnownInfo>;
  /** Definitions of permanents changed by continuous effects or choices (see layers.ts). Never mutated, only replaced. */
  derived?: Record<string, CardDef>;
  /** Choices still to be made for permanents that just entered. */
  entering?: { perm: string; what: EntryChoice }[];
  clock?: number;
  /** Things that happened this turn. */
  turnFacts?: { counts?: Record<string, number>; died?: boolean; fog?: boolean; attacked?: PlayerId; drawn?: Partial<Record<PlayerId, number>>; cast?: Partial<Record<PlayerId, number>>; damaged?: PlayerId[] };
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
  | { type: 'cardsRevealed'; player: PlayerId; cards: string[] }
  | { type: 'entryChosen'; player: PlayerId; card: string; value: string }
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
