# Magic TCG Engine: API Reference

This is the pure, deterministic rules engine behind Magic TCG. It models a focused subset of Magic: The Gathering using real card text: 60-card decks, 20 life, London mulligans, land drops, automatic mana payment, a priority/stack system with instants and counterspells, full attacker/blocker combat with evergreen keyword abilities, triggered abilities, Auras/anthems, tokens, scry, search, discard, and state-based actions.

| Package | Purpose |
|---|---|
| `@magic-tcg/engine` | Pure rules engine. Zero runtime dependencies, no Node/DOM APIs; safe to import in the browser. |
| `@magic-tcg/cards` | Playable card definitions, starter decks, shop/deck-building rules, catalogue and the Computer opponent. |
| `@magic-tcg/protocol` | WebSocket message types (client ↔ server). |

Commands: `npm install`, `npm run build`, `npm test`, `npm run typecheck`.

---

## 1. Quick start (server side)

```ts
import {
  createGame, applyAction, getLegalActions, getPlayerView, redactEvents,
} from '@magic-tcg/engine';
import { ALL_CARDS, getStarterDeck } from '@magic-tcg/cards';

const { state, events } = createGame(
  { cards: ALL_CARDS },                                           // card pool (array or map by id)
  [getStarterDeck('ember-legion')!.cards, getStarterDeck('azure-tempest')!.cards], // p1, p2 60-card decks
  Date.now() >>> 0,                                               // seed; the game is deterministic in it
);

// Send each seat only its own redacted view.
for (const seat of ['p1', 'p2'] as const) {
  send(seat, { type: 'events', events: redactEvents(events, seat), seq });
  send(seat, {
    type: 'gameView', view: getPlayerView(state, seat),
    legalActions: getLegalActions(state, seat), pendingChoice: getPlayerView(state, seat).pending, seq,
  });
}

// Apply a client action.
const r = applyAction(state, seat, action);
if (!r.ok) send(seat, { type: 'error', code: 'illegalAction', reason: r.error });
else { state = r.state; broadcast(r.events); }
```

`applyAction` never mutates its input. The state is plain JSON; `JSON.stringify(state)` / `JSON.parse` round-trips it exactly. RNG state lives in `state.rng` and is advanced only by shuffles, draws of first player and random discard helpers.

## 2. Public API (`@magic-tcg/engine`)

```ts
createGame(config: GameConfig, decks: DeckInput, seed: number): CreateGameResult       // { state, events }
createQuickGame(config, decks, seed)                                                   // createGame with skipMulligans
applyAction(state: GameState, player: PlayerId, action: Action): ApplyResult           // { ok: true, state, events } | { ok: false, error }
checkAction(state, player, action): string | null                                      // dry-run validation
getLegalActions(state: GameState, player: PlayerId): Action[]
getPlayerView(state: GameState, viewer: PlayerId | null): PlayerView                   // null = spectator
redactEvents(events: GameEvent[], viewer: PlayerId | null): GameEvent[]
cloneState(state: GameState): GameState
cardDefOf(state, instanceId): CardDef

validateDeck(cardIds: string[], defs): { ok: boolean; errors: string[] }
validateCardDef(def: unknown): string[]
loadCards(defs: CardDef[]): Record<string, CardDef>
validateDeclareAttackers / validateDeclareBlockers
castBlockReason / playLandBlockReason / activationBlockReason
hasInstantActions / targetCombos / castTargetCombos / possibleAttackers / hasPossibleBlockers / blockerBlockReason
defOf, targetCandidates, isLegalTarget, targetLabel, effectivePower, effectiveToughness,
keywordsOf, hasKeyword, canAttackNow, canBlockNow, findPermanent, canPayMana, findManaPayment, manaSources,
parseManaCost, manaValueOfCost, isBasicLand, isInstantSpeed, opponentOf, nextRandom, seedToRng
ENGINE_VERSION, DECK_SIZE = 60, MAX_COPIES = 4, STARTING_LIFE = 20, MAX_HAND_SIZE = 7, OPENING_HAND = 7,
DEFAULT_TURN_LIMIT = 200
// plus every type in types.ts (GameState, Action, GameEvent, CardDef, Effect, ...)
```

`GameConfig`: `{ cards, life?: 20, turnLimit?: 200, firstPlayer?: 'p1'|'p2', skipDeckValidation?: boolean, skipMulligans?: boolean }`.
`DeckInput`: `[p1Ids, p2Ids]` or `{ p1, p2 }`. Players are always `p1` and `p2`.

Card instance ids (`c1`, `c2`, …, tokens `k1`, …) are assigned from the shuffled decks, so ids reveal nothing. `state.cardOf[instanceId]` maps an instance to its `CardDef` id in `state.cardDefs` (only defs used by the two decks and tokens created in the game are stored in the state).

## 3. Game flow

`state.phase`: `'setup'` → `'play'` → `'ended'`. `state.step`: `'upkeep' | 'main1' | 'beginCombat' | 'declareAttackers' | 'declareBlockers' | 'combatDamage' | 'endCombat' | 'main2' | 'end'`.

### Setup and mulligans

`createGame` shuffles both libraries, draws 7 cards each and flips a coin (or uses `config.firstPlayer`). During setup there is no priority: each player may answer their own opening hand in any order.

- `{ type: 'keepHand' }` — keep the current hand.
- `{ type: 'mulligan' }` — shuffle the hand into the library, redraw 7, and increment `mulligans` (maximum 7). Only legal before keeping.
- Once both players have kept, each player with N mulligans gets a pending `cards` choice (`purpose: 'mulliganBottom'`, `min = max = N`) to put N cards from hand on the bottom of their library. When all bottoming is done the game starts.

The first player skips their draw on turn 1. Turn numbers start at 1; each subsequent turn increments the counter.

### Priority, passing and auto-pass

`state.priority` is the player who may act. `state.consecutivePasses` tracks consecutive passes with the stack unchanged. A pass alternates priority; when both players pass in a row:

- if the stack is non-empty, the top item resolves and priority returns to the active player (`consecutivePasses = 0`);
- if the stack is empty, the game advances to the next step (or cleans up and starts the next turn).

Any cast, activation, attacker/blocker declaration or land play resets `consecutivePasses` to 0 and (except for playing a land) gives the opponent priority so they can respond.

The engine **auto-passes** a player whenever they have no meaningful decision (`shouldAutoPass`):

- a player with no legal instant-speed action passes automatically (the active player in a main phase with an empty stack is never auto-passed — they choose when to leave the phase);
- in `declareAttackers` with no attackers declared, the active player is auto-passed only if they have no possible attackers and no instant-speed actions;
- in `declareBlockers` before blocks are declared, the defender is auto-passed only if no legal block exists and they have no instant-speed actions.

This means a spell with no possible responses resolves immediately after being cast, while a spell the opponent can answer waits on the stack with priority on the opponent. `settle` runs state-based actions and the auto-pass loop after every action and stack resolution.

### Actions

| Action | Rules |
|---|---|
| `{ type: 'keepHand' }` / `{ type: 'mulligan' }` | Setup only, before that player has kept. |
| `{ type: 'playLand', card }` | Active player, own main phase, empty stack, at most one land per turn. The card enters the battlefield (tapped if `entersTapped`), landfall triggers fire; priority stays with the active player. |
| `{ type: 'castSpell', card, targets?, x?, modes?, kicked?, flashback?, pay? }` | Instants and cards with flash may be cast whenever the player has priority. All other spells require the active player, own main phase `main1`/`main2`, and an empty stack. `targets` must match one of `castTargetCombos` for the card's target specs (spell + ETB targets, in order). ETB targets are optional: when an ETB slot has no legal target (Gravedigger with no creature card in the graveyard, Man-o'-War on an empty board) the creature is cast without that target and its trigger does nothing. Mana is paid automatically; the spell goes on the stack; spell-cast triggers (Prowess, etc.) fire; priority passes to the opponent. |
| `{ type: 'activateAbility', permanent, ability, targets?, x?, pay? }` | Activated ability `def.activated[ability]`. Pays mana automatically (never tapping the ability's own source for mana when `{T}` is part of the cost), plus `tap`, `sacrifice` and `life` costs. A creature sacrificed as a cost runs its `dies` trigger. Sorcery-speed abilities (`sorcery: true`) require own main phase with an empty stack. Tapping a summoning-sick creature is illegal unless it has haste. The ability goes on the stack; priority passes. `permanent` may also be a card in hand or graveyard when the ability has a `zone` (cycling, unearth). `def.mana` is never activated manually — it is used by the auto-payment solver. Activated abilities whose first effect is `addMana` resolve at once and fill the mana pool. Costs that need a choice (sacrifice, discard, crew) are settled by a `payCost` choice, or up front with `pay`. |
| `{ type: 'declareAttackers', attackers }` | Active player, priority, `declareAttackers` step, attackers not yet declared. Each attacker must be an untapped creature without summoning sickness (or with haste), without defender or a Pacifism-style restriction. Attackers are tapped unless they have vigilance; attack triggers fire; priority passes to the defender. |
| `{ type: 'declareBlockers', blocks }` | Defending player, priority, `declareBlockers` step, blocks not yet declared. `blocks` maps blocker permanent id → attacker permanent id. Each blocker blocks at most one attacker; several blockers may block the same attacker. Flying/reach, unblockable and menace (two or more or none) are enforced. Priority passes to the active player. |
| `{ type: 'pass' }` | Requires priority. See passing rules above. |
| `{ type: 'resolveChoice', choiceId, selected?, yes?, option? }` | Answer the pending choice (only by the player who owns it). |
| `{ type: 'autoPay', on }` | Turns automatic payment on or off for that player, at any time during the game. Each game starts with it on. See "Paying by hand". |
| `{ type: 'concede' }` | Allowed at any time, including during setup and while a choice is pending. |

`getLegalActions(state, player)` returns concrete legal actions (always including `concede` while the game is running):

- during setup: `keepHand`, `mulligan`, `concede` (or just `resolveChoice`/`concede` while a bottoming choice is pending);
- when a choice is pending for the player: `resolveChoice` and `concede`;
- when it is not the player's priority: only `concede`;
- otherwise: playable lands and spells with every legal target combination, every activatable ability with target combinations, and `pass`.
- Attackers and blockers are constructed by the client/bot and validated by `applyAction`, because enumerating every subset of attackers/blockers is exponential.

### Turns and cleanup

- Turn start: the active player is toggled, their permanents untap and lose summoning sickness, `landsPlayedThisTurn` resets, the turn counter increments, `turnStarted` fires, and they draw a card (unless they are the first player on turn 1). If the library is empty, `deckOut` is set and state-based actions end the game.
- `upkeep` is entered only when something triggers there; those triggers resolve before the draw.
- `main1` → `beginCombat` → `declareAttackers` (if no attackers were declared, combat is skipped to `endCombat`) → `declareBlockers` → `combatDamage` (resolves automatically) → `endCombat` → `main2` → `end` → cleanup.
- Cleanup: discard down to 7 cards via a pending `cleanupDiscard` choice; then all marked damage, deathtouch marks and end-of-turn modifiers are cleared and the next turn begins.
- Turn limit (default 200): at the next turn start, the player with higher life wins; ties go to the larger library; a remaining tie goes to the player who just finished their turn. `endReason: 'turnLimit'`.

### Automatic payment

`planMana` (`core.ts`) decides whether a cost can be paid; `choosePayment` (`payment.ts`) picks between the ways to pay it. It looks at the other cards in the player's hand that could still be cast before their lands untap, and at their activated abilities. It then taps the sources that leave as many of these payable as possible. Where that leaves a choice, mana that can only be spent on some things goes first, then lands and artifacts before creatures, and among those the ones whose colours the player needs least. Sources that are used up, such as Treasures, are only for when nothing else will do. Legality checks use `canPayMana` only.

### Paying by hand

After `{ type: 'autoPay', on: false }` (`paysByHand` on the player, shown only to them) nothing is tapped for that player: costs are paid from the mana pool alone (`by-hand.ts`).

- `getLegalActions` still lists everything they could pay for by tapping, so cards light up and priority stops as usual. An action the pool does not cover carries `toPay: { cost, short? }`. With `short` it needs more mana and is refused with "Tap for mana first"; without it, convoke, delve and the like pay the rest. A client sends the action once `short` is gone.
- While a choice asks for mana ("unless you pay", "you may pay"), the player may use `tapForMana` and `untapMana`, and their view of the choice has `pays: { cost, short? }`. Agreeing with too little mana is refused and leaves the choice open.
- Attack and block taxes are paid from the pool as well.

## 4. Combat

1. **Declare attackers**: attackers are tapped (unless vigilance) and attack triggers run. If nobody has instant-speed actions, priority passes through to `declareBlockers` automatically.
2. **Declare blockers**: the defender assigns legal blockers. When both players pass, combat damage resolves.
3. **First-strike round**: if any participating creature has first strike or double strike, creatures with first strike or double strike deal damage first. State-based actions run.
4. **Regular round**: creatures with double strike or without first strike deal damage. Blocked creatures whose blockers died in the first-strike round remain blocked and deal no damage to the player unless they have trample. State-based actions run.
5. **Damage**: an unblocked attacker deals its power to the defending player. Blocked attackers assign damage to blockers in increasing toughness order with lethal (or 1 with deathtouch) assigned before moving on; trample sends the excess to the player. Without trample, the last blocker takes all remaining damage. Blockers deal damage equal to their power to the attackers they block. Deathtouch marks are lethal, lifelink gains life immediately, and all damage in a round is simultaneous.

A creature is destroyed by state-based actions when its marked damage is at least its toughness (after modifiers/counters), it has deathtouch damage and toughness > 0, its toughness is 0 or less, or it was marked by a destroy effect. Indestructible creatures ignore destroy effects and lethal damage unless their toughness is 0. Tokens cease to exist when they leave the battlefield. Auras that are no longer attached to a permanent go to the graveyard.

## 5. Choosing targets

`TargetKind` values:

- permanents: `creature`, `creatureYouControl`, `opponentCreature`, `otherCreature`, `nonblackCreature`, `nonartifactCreature`, `nonartifactNonblackCreature`, `artifact`, `enchantment`, `artifactOrEnchantment`, `permanent`, `nonlandPermanent`, `nonlandPermanentYouControl`, `permanentYouControl`, `land`;
- players: `anyTarget` (creature or player), `player`, `opponent`, `anyPlayer`;
- stack: `spell`, `creatureSpell`, `noncreatureSpell`;
- queries: `q:{…}`, a JSON filter over permanents, players' graveyards or spells (type, subtype, colour, keyword, power, controller, …; see `Query` in `types.ts`). `opt` makes the target optional (`''` leaves it empty) and `diff` requires a different target from the earlier ones;
- graveyards: `creatureInYourGraveyard`, `instantOrSorceryInYourGraveyard`, `creatureInAnyGraveyard`.

`targetCandidates(state, player, kind, sourceId?)` applies hexproof (opponents cannot target), shroud (nobody can target), controller and card-type filters, and returns deterministic candidates. `targetCombos` builds ordered combinations for a list of target specs; each separate target slot may choose any legal target, including the same one as another slot (as with Agony Warp's two "target creature" sentences or Bounty of Might's three). For `declareAttackers`/`declareBlockers` subsets the client picks them directly and `applyAction` validates. Target identifiers are permanent instance ids, player ids (`p1`/`p2`), or stack item ids (`s1`, …). Targets are re-checked as a spell or ability resolves: a target that has left, gained hexproof/shroud or no longer matches its restriction is skipped, and a spell or ability whose targets are all illegal fizzles (`spellFizzled`) without any of its effects (an Aura goes to the graveyard; a creature still enters but its ETB trigger does nothing).

## 6. Card definitions

See `packages/engine/src/types.ts` for the complete `CardDef`, effect, trigger, static ability and keyword unions. Key fields:

- identity: `id`, `name`, `manaCost`, `manaValue`, `colors`, `typeLine`, `cardTypes`, `supertypes`, `subtypes`, `power`, `toughness`, `keywords`, `oracleText`.
- play: `entersTapped`, `mana` (`{ colors: ['W'|'U'|'B'|'R'|'G'|'C'|'any'] }`), `targets` (`{ for: 'spell'|'etb', kind }[]` in chosen-target order), `spellEffects`, `etb`, `dies`, `attackTrigger`, `spellCastTrigger` (`filter: 'noncreature'|'instantOrSorcery'|'creature'`), `lifeGainTrigger`, `landfallTrigger`, `static`, `activated`.

Effects (`Effect`): `damage`, `destroy`, `exile` (optionally `controllerGainsLife` equal to power), `returnToHand`, `pump` (power/toughness and/or keywords until end of turn), `tap`, `untap`, `addCounters` (+1/+1), `fight`, `draw`, `discard`, `gainLife`, `loseLife`, `mill`, `scry`, `createTokens`, `searchLand` (basic land onto the battlefield tapped), `counterSpell`, `counterUnlessPay`, `returnFromGraveyardToHand`, `noop`.

Static abilities: `anthem` (scope `you`/`otherCreaturesYouControl`, optional subtype filter), `attachedPump` (Auras) and `attachedCantAttackOrBlock` (Pacifism). Activated abilities support `mana`, `tap`, `sacrifice` and `life` costs, `targets`, `effects` and `sorcery` timing.

Parsed cards mostly use the general forms: `triggers` (`TriggerDef[]`: an event `on`, `who`/`player` filters, an `if` condition, targets or modes, effects; see `triggers.ts`), `cast` (`CastOptions`: modes, kicker, buyback, alternative cost, flashback, cost reductions, convoke/improvise, additional cost), `entersCounters`, `entersTappedUnless`, `ward`, `blockLimit` and `toxic`. Amounts may count things (`per`), and `cond`, `may` and `delay` wrap other effects. Copies and temporarily changed permanents point at a derived definition whose `art` names the card to picture.

Keywords (the full list is the `Keyword` union): `flying`, `reach`, `vigilance`, `haste`, `trample`, `firstStrike`, `doubleStrike`, `deathtouch`, `lifelink`, `hexproof`, `shroud`, `defender`, `menace`, `flash`, `indestructible`, `prowess`, `unblockable`, `cantBlock`.

`validateCardDef` checks structural integrity (ids, names, supported mana symbols, types, keywords, target kinds, effect kinds, numeric power/toughness for creatures, activated costs). `validatePlayableCards()` in `@magic-tcg/cards` runs it over every curated and auto-converted card and returns no errors.

## 7. Pending choices

When an effect needs a decision, the interpreter stops and stores a `PendingChoice` in `state.pending`. It is answered with `{ type: 'resolveChoice', choiceId, selected? | yes? | option? }`. The pending choice includes a `resume` continuation that is never sent to clients.

| Kind | Purpose | Fields |
|---|---|---|
| `cards` | `discard`, `cleanupDiscard`, `search`, `scry`, `mulliganBottom`, `payCost` (choosing none cancels), `sacrifice`, `dig`, `handPick` | `zone`, `candidates`, `min`, `max` |
| `yesNo` | `counterUnlessPay`, `may` | `prompt` |
| `option` | `triggerTarget`, `retarget`, `castHow`, `triggerMode` | `options`, `aims` |

`aims` is there when the options are targets, so that a screen can let players click them: `ids` has the permanent, card, player or stack item of each option (`''` for no target), `from` what needs the target, `picked` the targets chosen before it, and `now` the target a copied spell already has. Only the player who chooses receives it.

Auto-resolution: a discard with no cards in hand, a scry with an empty library, and a basic-land search with no basics in the library do nothing (a search with no basics still shuffles). Deck searches always ask the player. When a choice is resolved, the effect interpreter continues with the remaining effects of the interrupted list (for example Opt's scry is followed by drawing a card).

## 8. Views and redaction

`getPlayerView(state, viewer)` returns `{ viewer, phase, turn, turnLimit, activePlayer, firstPlayer, priority, step, stack, combat, players, pending, winner, endReason, defs, lifeTotals }`.

- Each `PlayerSideView`: `life`, `hand?` (only the viewer's own hand), `handCount`, `libraryCount`, `graveyard`, `exile`, `battlefield` (with effective `power`/`toughness`, `keywords`, `canAttack`, `canBlock`, tapped/damage/counters/attachment state, and `traits`: present when something else sets the permanent apart, such as a regeneration shield, an ability already used this turn or a card it holds in exile; otherwise equal permanents with the same `traits` are interchangeable; and `holds`: the cards in exile that go with it, exiled until it leaves or "exiled with" it, face-down ones without their identity), `landsPlayedThisTurn`, `mulligans`, and when present `mana`, `poison`, `energy`, `monarch` and `playable` (exiled cards that may be played).
- `stack`: visible spells/abilities with controller, card id, name and targets.
- `combat`: `attackers`, `blocks`, `blocksDeclared`, `damageDone`, and while blockers are being declared `canBlock` (blocker id → attackers it may block).
- `pending`: the `ChoiceView` without `resume`. If the pending choice is for the opponent and its zone is hidden (`hand` or `library`), `candidates` are omitted.
- `defs`: definitions for cards visible to this viewer (battlefields, graveyards, exile, stack, own hand, visible choice candidates and tokens). Opponent library/hand contents are never leaked.

`redactEvents(events, viewer)` removes hidden information:

- `cardsDrawn` for another player gets `cards: []` (the `count` is kept);
- `cardsMoved` for another player into a hidden zone (`hand` or `library`) gets `cards: []`;
- `searched` for another player into hand gets `card: ''`.

## 9. Events

Every change emits typed events in order: `gameCreated`, `mulliganTaken`, `keptHand`, `turnStarted`, `turnEnded`, `stepChanged`, `cardsDrawn`, `cardDiscarded`, `cardsMoved`, `libraryShuffled`, `scryed`, `searched`, `landPlayed`, `manaPaid`, `spellCast`, `abilityActivated`, `spellCountered`, `spellFizzled`, `spellResolved`, `permanentEntered`, `permanentLeft`, `permanentAttached`, `lifeGained`, `lifeLost`, `damageDealt`, `creatureDestroyed`, `attacked`, `blocked`, `combatDamageDone`, `tokenCreated`, `abilityTriggered`, `controlChanged`, `regenerated`, `choiceRequested`, `choiceResolved`, `turnLimitReached`, `gameEnded`.

Card references in client-facing events (`cardsDrawn`, `cardDiscarded`, `cardsMoved`, `searched`, `spellCast`, etc.) are card definition ids, so a client can display their names; hidden-zone references are stripped by `redactEvents`. Permanent references are instance ids.

## 10. Progression rules (`@magic-tcg/cards`)

- `validateDeck(cardIds, defs)`: exactly 60 cards, max 4 copies by name (basic lands unlimited), at least one land, every card playable.
- `rollPack(packId, rng)`: pure pack roller for `arcane` (4 cards, common/uncommon heavy), `planeswalker` (5 cards, final card guaranteed rare or better) and `spellbook` (3 noncreature spells + 1 land). Only playable cards are rolled.
- `starterCollection()`: the Ember Legion starter deck plus 24 copies of each basic land (a free land station).
- `canAddToDeck(collection, deckCards, cardId)`: ownership, 60-card cap, 4-per-name limit and playable-only checks.
- `validateCollectionDeck(collection, cards)`: returns every problem with a custom deck.
- `singlePrice(entry)`: $25 common / $45 uncommon / $90 rare / $220 mythic.

`packages/client/src/profile.ts` persists money, record, streaks, collection, packs opened and up to 12 saved decks in `localStorage` under `mtg.profile.v1`. Match rewards are keyed by `matchId` so reconnects/replays cannot pay twice.

## 11. Tests

`npm test` runs 496 tests in 50 files. Engine tests build controlled scenarios from real card definitions via `packages/engine/test/scenario.ts`; `packages/engine/test/every-card.ts` exercises every playable card in every way it can be used, split over 24 test files so they run in parallel, and `all-cards.test.ts` checks the simpler cards' results more strictly. Card tests validate all playable definitions and simulate full Computer-vs-Computer games with all starter decks and all difficulties; server tests use real `ws` clients against an ephemeral HTTP server.

```sh
npx vitest run packages/engine/test/engine.test.ts     # rules engine
npx vitest run packages/engine/test/all-cards.test.ts  # simple cards, strict results
npx vitest run packages/engine/test/every-card         # every playable card, 24 parallel slices
npx vitest run packages/cards/test                     # cards, progression, bot self-play
npx vitest run packages/server/test                    # WebSocket rooms and server
npm test                                               # everything
```
