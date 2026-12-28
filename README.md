# Magic TCG — Battle Arena

A two-player **Magic: The Gathering** trading card game for the browser, built around **real Magic cards**. Each player starts at **20 life** with a 60-card deck, plays lands for mana, casts creatures and spells, attacks and blocks, and fights over **the stack** with instants and counterspells. Reduce your opponent from 20 life to 0 — or make them run out of cards — to win.

There is also a persistent single-player **Planeswalker Card** that saves in your browser, just like a classic cartridge game:

- **Money from battles** — every finished match pays out ($150 for a win, $40 for a loss).
- **Shop & Packs** — spend money on Arcane Boosters ($150, 4 cards), Planeswalker Boosters ($300, 5 cards with a guaranteed Rare or better) and Spellbook Packs ($200, 3 noncreature spells + 1 land), or buy specific playable single cards at rarity prices ($25 / $45 / $90 / $220).
- **Collection** — browse all **32,752 cards across 284 sets** from the public Scryfall oracle catalogue, filter by type, set, ownership or playability, track completion, and inspect every card's official art and text.
- **Deck Builder** — build 60-card decks using only cards you own, with 4-per-name limits (basic lands unlimited), validation, up to 12 saved decks, quick-add basic lands and one-click **Use in lobby**.
- Progress (name, money, record, collection, packs opened and saved decks) is stored in `localStorage` and restores automatically after a reload.

Online multiplayer rooms run on the Node server, which enforces every rule. Each client only receives its own view of the game, so hands, libraries and pending choices stay hidden. Single-player **Play offline on this device** runs the same rules engine and Computer opponent directly in the browser, so it works with no server at all — including as an installable web app (PWA) and as a bundled signed Android app.

| Package | What it is |
|---|---|
| `packages/engine` | Pure, deterministic Magic rules engine (zero runtime dependencies; see [`docs/ENGINE.md`](docs/ENGINE.md)) |
| `packages/cards` | Curated playable cards, auto-converted playable cards, the 32,752-card catalogue, 5 starter decks, shop/deck-building rules and the Computer opponent (`chooseBotAction`) |
| `packages/protocol` | WebSocket message types shared by server and client |
| `packages/server` | Node HTTP + WebSocket server: rooms, sessions, authoritative game, same-origin card-image proxy |
| `packages/client` | Browser client (Vite + Preact): game board, Planeswalker Card, Shop, Collection and Deck Builder |

## Cards and assets

Card data comes from the public [`Scryfall`](https://scryfall.com/docs/api) oracle-cards bulk dataset and card images come from `cards.scryfall.io`.

- **32,752 cards** in the catalogue, covering **284 sets** from Alpha through the newest 2026 releases (tokens, art-series cards, emblems, planes, schemes and other non-deck objects are excluded, and so are Un-set, acorn, Arena-only and playtest cards: a card must be known to Vintage or Commander, even if banned there).
- **24,682 playable cards** (14,314 creatures, 5,154 instants and sorceries, 2,326 enchantments, 1,720 artifacts, 1,034 lands, 134 planeswalkers), from every regular set:
  - **62 hand-curated cards** with bespoke engine logic (Lightning Bolt, Shock, Incinerate, Lava Spike, Opt, Preordain, Counterspell, Cancel, Essence Scatter, Negate, Mana Leak, Unsummon, Divination, Murder, Doom Blade, Disfigure, Sign in Blood, Mind Rot, Giant Growth, Titanic Growth, Rampant Growth, Prey Upon, Naturalize, Pacifism, Raise the Alarm, Revitalize, Disenchant, Wrath of God, Swords to Plowshares, Glorious Anthem, Holy Strength, Flight, Unflinching Courage, Unholy Strength, Serra Angel, Cloudkin Seer, Man-o'-War, Gravedigger, Phyrexian Rager, Ravenous Rats, Ajani's Pridemate, Vampire Nighthawk, Llanowar Elves and more), plus all five basic lands and fetch lands.
  - **24,620 auto-converted cards** generated from exact Scryfall oracle text by `scripts/build-card-data.mjs` and `scripts/card-parser.mjs`. A card is converted only when every line of its text is understood; otherwise it stays collector-only. Covered abilities include enters/dies/attack/upkeep and many other triggers, modal and X spells, kicker, buyback, flashback, evoke, dash, convoke, affinity, cycling, unearth, Equipment, Auras, Vehicles, regeneration, persist, undying, ward, protection, infect, energy, the monarch, tutors, copying, gaining control, planeswalkers, double-faced, split, adventure and Room cards, Sagas, Classes, Cases and dungeons, morph, manifest and other face-down cards, suspend, foretell, madness, escape, cascade, storm, sacrifice, blink and graveyard effects, replacement effects, "choose a colour or creature type" cards, phasing, suspect, soulbond, snow, Phyrexian and restricted mana, crew, saddle, station, speed, the Ring, and copies of spells, abilities and cards.
- **10,194 collector-only cards** (battles, and cards with at least one line of text the game does not model yet). They stay browsable and collectible with official card text and images, but cannot enter a deck.
- **54 locally bundled card images** cover every starter-deck card and curated card, so starter decks work fully offline. All other catalogue images load through the server's same-origin `/img/<card-id>` proxy (disk-cached under `packages/client/dist/.img-cache/`) when the page is served by the Node server, or directly from Scryfall on a static host. A styled CSS card frame is shown if no image can be loaded.

### Refreshing the card data

The generator reads `card-data-cache/oracle-cards.jsonl.gz` (download the `oracle_cards` bulk file from <https://api.scryfall.com/bulk-data>). If `card-data-cache/default-cards.jsonl.gz` (the `default_cards` bulk file) is also there, it writes `aliases.generated.ts`, the alternate printed names that deck-list import accepts:

```sh
npm run cards:build       # regenerate catalogue, auto, curated and aliases .generated.ts files
npm run cards:assets      # download the 54 locally bundled card images (resumable)
npm run cards:sync        # cards:build + cards:assets
```

`scripts/build-card-data.mjs` also writes `scripts/curated-image-manifest.json`. Hand-written card behaviour lives in `packages/cards/src/curated-data.json`; starter deck lists live in the same file. Useful audits:

```sh
node scripts/audit-cards.mjs      # checks target/effect consistency across every playable card and its modes, triggers and abilities
node scripts/sim-bot.mjs 20 hard  # self-play simulations across the starter decks
node scripts/fuzz-bot.mjs 30 easy # random playable decks drafted from the whole pool (add a batch number to run several at once)
node scripts/build-card-data.mjs --rejected # also lists the line that kept each card collector-only
```

The curated card data, generated card data and bundled images are included in this repository. `card-data-cache/` is only needed to regenerate them.

## Requirements

Node.js 20 or newer (developed on Node 26) and npm.

> **Windows note:** if `npm run …` says `'tsc'` or `'node'` "is not recognized", your `PATH` is longer than cmd.exe can handle. Shorten it for the current session first, e.g. in PowerShell:
> `$env:Path="C:\Program Files\nodejs;C:\Windows\system32;C:\Windows;C:\Program Files\Git\cmd"`

## Development

```sh
npm install
npm run dev
```

`npm run dev` builds the shared packages and then starts three processes:

- TypeScript in watch mode for the engine, cards, protocol and server packages
- the game server on port 3000 (or `$env:PORT`), which restarts when its build changes
- the Vite dev server on http://localhost:5173, which proxies `/ws` and `/img` to the game server

Open http://localhost:5173. To play yourself, open a second **tab or window** (use a private window if you want a separate Planeswalker Card): each tab has its own multiplayer session.

## Build, test, run in production

```sh
npm run build     # type-checks everything, builds the server and the client (packages/client/dist), generates the service worker
npm test          # vitest: engine, cards, bot self-play, progression, profile, local game, protocol and server integration tests
npm run typecheck # type-checks the tests and the client too
npm start         # production server on port 3000: serves the client, WebSocket and image proxy on one port
```

Then open http://localhost:3000.

### Environment variables (`npm start`)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket port |
| `HOST` | all interfaces | Interface to bind, e.g. `127.0.0.1` behind a proxy |
| `STATIC_DIR` | `packages/client/dist` | Directory containing the built client |
| `RECONNECT_GRACE_SECONDS` | `120` | How long a disconnected player keeps their seat before forfeiting |
| `ALLOWED_ORIGINS` | not set | Comma-separated list of allowed `Origin`s for WebSocket upgrades |

The server keeps all rooms in memory. Restarting it ends games in progress; Planeswalker Cards are saved in each player's browser and are unaffected. `GET /healthz` returns `{"ok":true}`. `GET /img/<card-id>` proxies and caches a catalogue card image for browsers that cannot reach the Scryfall CDN directly.

## Docker

The repository includes a multi-stage `Dockerfile` that builds the client and server, prunes dev dependencies and serves the web client, WebSocket game server and card-image proxy from one container on internal port 3000.

```sh
docker build -t magic-tcg:latest .
docker run -d --name magic-tcg --restart unless-stopped -p 3001:3000 magic-tcg:latest
```

The host port is configurable (`-p 3001:3000` above avoids clashing with the Pokémon TCG app running on port 3000). `GET /healthz` is used by the container health check.

### Live LAN service

The game runs alongside the Pokémon TCG app on the same Docker host, on a different host port:

| Service | Value |
|---|---|
| Game URL | <http://192.168.10.131:3001> |
| Source | <https://github.com/davidr99/magic-tcg> |
| Remote host | `david@192.168.10.131` |
| Deploy directory | `/home/david/magic-tcg` |
| Image / container | `magic-tcg:latest` / `magic-tcg` |
| Port mapping | host `3001` → container `3000` |
| Health check | `GET /healthz` |
| Android APK | `/download/MagicTCG-Android.apk` |

Redeploy after pushing to Git:

```sh
REMOTE=david@192.168.10.131
ROOT=/home/david/magic-tcg
git archive --format=tar.gz -o /tmp/magic-tcg-deploy.tar.gz HEAD
scp /tmp/magic-tcg-deploy.tar.gz "$REMOTE:/tmp/"
scp artifacts/MagicTCG-Android.apk "$REMOTE:/tmp/"
ssh "$REMOTE" "rm -rf $ROOT && mkdir -p $ROOT/packages/client/public/download && tar -xzf /tmp/magic-tcg-deploy.tar.gz -C $ROOT && cp /tmp/MagicTCG-Android.apk $ROOT/packages/client/public/download/MagicTCG-Android.apk && cd $ROOT && docker build -t magic-tcg:latest ."
ssh "$REMOTE" "docker rm -f magic-tcg; docker run -d --name magic-tcg --restart unless-stopped -p 3001:3000 magic-tcg:latest"
ssh "$REMOTE" "curl -fsS http://127.0.0.1:3001/healthz"
```

The container keeps rooms in memory, so recreate it during a quiet period. Planeswalker Card progress is stored in each player's browser and survives restarts.

## How the Magic rules work

The engine implements a focused, fully-tested subset of Magic designed around real card text:

- **Setup**: 60-card decks, 20 life, 7-card opening hands, **London mulligan** (shuffle back and redraw 7; after keeping, bottom one card per mulligan), a seeded coin-flip for who goes first, and the first player skips their turn-1 draw.
- **Turn structure**: untap → draw → first main → beginning of combat → declare attackers → declare blockers → combat damage → end of combat → second main → end step/cleanup (discard down to 7) → next turn.
- **Mana**: one land per turn; lands and mana creatures tap for mana. Click a permanent to tap it for mana yourself; what your pool does not cover is **paid automatically** when casting a spell or activating an ability, preferring lands over creatures and matching coloured pips first. Creatures have summoning sickness (haste ignores it) and can't use `{T}` abilities or attack until your next turn.
- **The stack and priority**: spells and activated abilities go on the stack; both players get priority and may respond with instants, flash creatures, counterspells or instant-speed abilities. The game auto-passes whenever a player has no legal instant-speed action so turns stay snappy. Top of the stack resolves first.
- **Countermagic**: Counterspell, Cancel, Essence Scatter, Negate and Mana Leak (with the `{3}` payment choice) work on the stack.
- **Combat**: declare any number of legal attackers; the defender assigns any number of blockers (each blocker blocks one attacker, multiple blockers may gang-block). Flying can only be blocked by flying or reach; menace requires two or more blockers; unblockable creatures cannot be blocked; vigilance avoids tapping. First strike and double strike create an earlier damage round. Trample assigns lethal damage then excess to the player; deathtouch makes any damage lethal; lifelink gains life; indestructible survives destruction and lethal damage. Damage is marked and cleared at cleanup.
- **Card effects**: targeted and global damage, destroy, exile (including Swords to Plowshares life gain), bounce, pump with keywords until end of turn, tap/untap, +1/+1 counters, fight, draw, discard (chosen via a pending prompt), life gain/loss, mill, scry, token creation, basic-land search and shuffle, spell counters, Auras (Pacifism, Holy Strength, Flight, Unholy Strength, Unflinching Courage) and anthem effects (Glorious Anthem).
- **Triggers**: enter-the-battlefield (including targeted ETB abilities), dies, attack, spell-cast (Prowess and Thermo-Alchemist-style triggers), life-gain (Ajani's Pridemate) and landfall triggers.
- **Keywords**: flying, reach, vigilance, haste, trample, first strike, double strike, deathtouch, lifelink, hexproof, shroud, defender, menace, flash, indestructible, prowess, unblockable and "can't block".
- **State-based actions**: creatures with lethal damage, deathtouch damage, toughness 0 or a destroy effect go to the graveyard; Auras with illegal targets are put into their owner's graveyard; players at 0 or less life or who cannot draw lose; a 200-turn limit awards the healthier player.
- **Hidden information**: hands, libraries, face-down setup choices and pending candidates from hidden zones are never sent to the opponent. All events pass through `redactEvents`.

### Honest limits

- The playable pool is a verified subset of the 32,752-card catalogue; battles, cards for three or more players and many one-off effects are collector-only for now.
- The definitions are generated from the printed text. The 3,055 playable cards with the longest, most intertwined texts were also read against it one by one (about 45 misreadings, 1.5%, were found and fixed); the rest are covered by automatic checks and samples, so a few may still behave differently from their text.
- Automatic payment taps what the rest of your hand can do without: it keeps the mana for as many of your other cards as possible, then for your abilities, and prefers lands with one colour over those with several. It cannot know what you plan, so tap lands yourself first to choose, or turn off **Auto-pay** beside your life total: then nothing is tapped for you, and a card you pick waits until you have tapped for its mana. The choice is remembered on that device. Unspent mana stays in a pool, shown beside the life total, until the step ends.
- Combat damage assignment for multiple blockers is deterministic (weakest-toughness-first), not manually ordered.
- No sideboards, best-of-three sideboarding, or multiplayer formats beyond two-player duel.
- Rooms are held in server memory; restarting the server ends in-progress online games.

## Playing against the computer

1. Open the game, enter your name, choose a **Computer level** and click **Play vs Computer** (online room) or **Play offline on this device**.
   - **Easy** — relaxed: random plays, loose attacks and blocks, no combat tricks or counterspells.
   - **Normal** — balanced: plays lands and spells on curve, blocks profitably (including double-blocking menace creatures), counters key spells, uses combat tricks and pings.
   - **Hard** — tactical: plans land colours, holds back mana dorks, plays around tricks and uses instant-speed removal/card draw at the end of your turn.
2. Pick a starter deck or a saved deck and press **Ready!**
3. Keep or mulligan your opening hand; the Computer handles its own mulligans. The Computer plays its turns automatically, responds on the stack, declares attackers and blockers and answers choice prompts.

The computer is a heuristic opponent (`packages/cards/src/bot.ts`). It only picks from the engine's legal actions and answers pending choices through the same APIs as a human, so it always plays by the same rules. Its hand stays hidden from you, and when one of its cards makes you choose (for example Ravenous Rats or Mind Rot), the normal choice prompt appears for you to answer.

## Playing with a friend

1. Open the game, enter your name and click **Create a room**.
2. Click **Copy invite link** and send it to your friend — the link looks like `https://example.com/?room=K7QXM`. They can also type the 5-character room code on the home page.
3. Each of you picks a starter deck, a saved deck, or pastes a custom deck list (MTG Arena, MTGO, Moxfield and Archidekt exports work; sideboards are left out), then clicks **Ready!**. The game starts when both are ready.
4. After the game, your Planeswalker Card pays out win/loss money automatically. Click **Spend your winnings in the Shop**, open packs, then **Rematch** to play again.

If your connection drops, the page reconnects automatically and puts you back in your seat. A player who stays away longer than the grace period (2 minutes by default) forfeits.

## How the pieces fit

- The client sends `gameAction`, `resolveChoice` and `concede` messages. The server takes the player's seat from their session, never from the message, and runs every action through the engine's `applyAction`.
- After each change, every player receives the redacted event list for that change (`redactEvents`) and a fresh snapshot of their own view (`getPlayerView`), their legal actions and any pending choice.
- When a game ends, the server includes a stable `matchId` in `gameEnded`. The client's Planeswalker Card uses that id to award win/loss money exactly once per match, even if the page reconnects and the event is replayed.
- The client builds its buttons and highlights from `legalActions` and `pendingChoice`, so it can't offer a move the server would reject. Attackers and blockers are constructed by the board UI and validated by the engine.
- Progress rules (pack odds, single prices, deck-building checks) are pure functions in `packages/cards/src/progression.ts`; browser persistence is in `packages/client/src/profile.ts`.

Protocol details are in `packages/protocol/src/index.ts`. Rules and the engine API are in [`docs/ENGINE.md`](docs/ENGINE.md).

## Phones and tablets

The client is responsive and touch-friendly:

- **Phone portrait:** the board fits the viewport; the hand scrolls horizontally, battle controls stay visible, and **Log & chat** opens as a side drawer. Card details open as modals with internally scrolling bodies and pinned action buttons.
- **Phone landscape:** a compact board layout keeps both battlefields, the status bar, the End turn button and the hand on screen without scrolling.
- **Desktop:** in windows of at least 760 × 600 pixels (941 × 600 on touch screens) the battle screen uses the wide board. Creatures are nearest the middle, lands below them, artifacts and enchantments on the left, planeswalkers and cards waiting in exile on the right. A zone opens when it is first used. Cards that are equal in every way that matters share a pile, with the tapped ones sideways behind it; a click uses one of them, and a card leaves its pile while it attacks, blocks, is a target or has something on the stack. Cards exiled by a permanent, such as Banisher Priest, are tucked under it with a dashed gold edge until it leaves. While you pick attackers, each click on a pile sends one more, and **All** sends the rest. Arrows show attacks (red), blocks (blue) and targets (yellow); they are dashed until you confirm, and only you see them until then. When an ability that triggers by itself needs a target, such as the one of Banisher Priest, its targets glow and you click one; press the compass for the list instead, which opens by itself if a target is not on the board. If the opponent has a planeswalker, click it or their life total to choose what the creatures you just picked attack. Click a blocker again to change its block. The band between the players has the stack, a turn tracker, and a compass that points at whoever has priority; press it to pass, attack or confirm blocks. **Log** opens the log and chat, and the button beside it the layout settings: which zone each card type goes to, lines of your own for subtypes such as Goblin or for mana rocks, the order inside a zone, and a separate layout for the opponent's side. They are saved in the browser and only change what you see. Smaller windows, phones and the Android app keep the stacked board.
- **Tablet/desktop:** the Deck Builder shows the deck panel beside the card pool; on narrow screens the deck panel stacks above it. Collection grids reflow from 7 columns to 4–5.
- Long-press (or right-click) opens the full-size card inspector on touch devices, including inside Collection, Shop and Deck Builder.

## Offline play, web app and Android

### Play offline in any browser

On the home page, **Play offline on this device** starts a complete battle against the Computer with no WebSocket server involved: `packages/client/src/localGame.ts` runs the authoritative engine and bot locally and feeds the same messages to the UI. Planeswalker Card progress (money, collection, saved decks) still saves in `localStorage`.

### Installable PWA

The production build is a self-contained web app with a `manifest.webmanifest` and a generated service worker (`scripts/build-sw.mjs`):

- The service worker precaches the app shell, icons, manifest, card back and all 54 bundled card faces, so after one visit the game can be opened and played offline from the browser.
- Catalogue images fetched through the server proxy or CDN are cached on first view. If an image cannot load, a styled CSS card face is shown.
- On HTTPS (or `localhost`), Android Chrome offers **Install app** / Add to Home screen.

### Native Android app (offline)

`android/` is a lightweight Android app that bundles the web game (app shell + curated starter-deck art) and serves it from a virtual HTTPS origin, so it behaves identically to the web build with no server and no internet. It adds a **MTGCAndroid** bridge so the client opens in single-player mode automatically, plus native Android polish:

- **Branded splash screen** — launch theme for cold start and an in-app splash overlay that fades out once the game is ready (with a tap-to-retry error state).
- **Immersive full-screen mode** — status and navigation bars are hidden; swipe from an edge to reveal them temporarily.
- **Smart Back button** — closes the card inspector, Planeswalker Hub and Rules dialogs first; in a lobby, setup or battle it asks **"Leave current game?"** before returning Home (progress is kept); on Home, press Back twice to exit.
- **Launcher shortcuts / deep links** — long-press the app icon for **Play offline**, **Deck Builder**, **Collection** and **Shop & Packs** (`magictcg://play`, `builder`, `collection`, `shop`). **Play offline** fills in the default name "Planeswalker" if none is set and starts the offline lobby.
- **Signed release build** — `versionCode 1`, `versionName 1.0.0`, signed with a local release key (APK Signature Scheme v1 + v2), not the debug key.

Build requirements: Node 20+, JDK 11 (or newer supported by Gradle 7.1.2) and Android SDK Platform 30 + Build-Tools 30.0.3. Set `JAVA_HOME` to the JDK 11+ installation and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`).

```sh
npm install
npm run android:apk
```

This type-checks the client, runs the fast lightweight client build (`scripts/build-light.mjs`), generates `android/app/src/main/assets/www`, creates a release keystore once if missing, runs `gradlew assembleRelease`, and copies the signed APK to `artifacts/MagicTCG-Android.apk` (about 8.3 MB) and `packages/client/public/download/MagicTCG-Android.apk` (so the home page offers **Download the Android app (APK)**).

The release key is generated locally at `android/keystore/magic-tcg-release.jks` with its password in `android/keystore.properties` (both git-ignored; see `android/keystore.properties.example`). Back these up: future updates must be signed with the same key to install over the existing app.

For a static web deploy that doesn't need the image proxy, run `npm run build:light` and upload `packages/client/dist/`. Online rooms need the Node server running (for WebSocket and the image proxy); offline play works from a static file host alone.

## Verified

- **Tests:** 744 tests pass across 54 test files (`npm test`):
  - 42 engine rule tests covering deck validation, mulligans, land drops, mana payment (including Llanowar Elves and summoning sickness), stack/LIFO responses, Counterspell, Mana Leak and Runeboggle's pay-or-counter choices (including follow-up effects), every combat keyword, first strike, trample, deathtouch/lifelink, menace, Wrath/Swords/Pacifism/Disfigure/Giant Growth, Disenchant/Naturalize destroying Auras and enchantments, Vindicate destroying lands, multi-target spells (Agony Warp, including choosing the same creature twice), artifact and multi-colour token characteristics, Rampant Growth search, Opt's scry-then-draw continuation, Ajani's Pridemate + Revitalize, Ravenous Rats/Mind Rot discards, Cunning Sparkmage/Fanatical Firebrand, Terramorphic Expanse, Gravedigger, lethal burn, deck-out, hidden-information redaction and immutable actions.
  - 30 tests of the newer mechanics (`new-mechanics.test.ts`): triggers, kicker, X, modes, flashback, buyback, evoke, convoke, additional costs, Equipment, control changes, regeneration, Vehicles, protection, infect, extra turns and more.
  - More than 300 tests of the mechanics added since: amounts, triggers, continuous effects, zones and copying, multi-part cards, planeswalkers, alternative ways to cast, and wording (`amounts`, `triggers`, `statics`, `zones`, `multipart`, `walkers`, `castways`, `castways-mix` and `wording.test.ts`), and more than 200 of the latest ones (`r2-amounts`, `r2-rules`, `r2-tokens`, `r2-mana`).
  - A full-pool check in 24 parallel slices (`every-card.*.test.ts`) that uses **every one of the 24,682 playable cards** in every way it can be cast, plus its abilities, triggers and choices, and an older harness (`all-cards.test.ts`) that checks the simpler cards' results more strictly.
  - 1 client test that the card menu can reach every way to use each card from hand or graveyard.
  - 15 card/bot tests covering all 24,682 playable definitions, the catalogue, starter decks, collection/pack/single/deck rules and full Computer self-play on Easy, Normal and Hard.
  - 7 profile tests (persistence, once-per-match rewards, packs, singles, 12-deck cap, pruning unplayable saved decks).
  - 2 offline local-game tests (complete bot game through the local session, rematch, forfeit-on-leave, invalid decks).
  - 5 server integration tests using real WebSocket clients (health endpoint, bad handshakes, room creation/join/full, deck validation, redacted game views, priority enforcement, chat, concede, reconnect, single-player rooms against the Computer and rematches).
  - 2 protocol constant/type tests.
- **Typecheck:** `npm run typecheck` passes.
- **Build:** `npm run build` succeeds (client bundle ~24.7 MB, 5.9 MB gzipped; 62 precached PWA files).
- **Fuzz self-play:** 1,900+ full games with random playable decks drafted from the entire auto-converted pool across all three difficulties finish legally without errors.
- **Browser smoke tests:** Home → Shop & Packs (open booster, real card images via proxy, zero console errors) → Collection (search, card detail modal) → Deck Builder (remove/add card, validation errors, save toast, persisted saved deck) → offline game and online vs-Computer room → mulligan/keep → land, spells, targets, priority/stack, combat, AI turns, Victory summary with +$150 reward and saved record.
- **Android package:** Gradle builds the signed release `artifacts/MagicTCG-Android.apk` (8.3 MB, version 1.0.0, minSdk 23 / targetSdk 30) with 54 bundled card faces and the full offline client; `apksigner` verifies the release certificate and v1/v2 signatures.

## Deploying behind a reverse proxy

Run the app as one Node process, for example with systemd, pm2 or a container:

```sh
npm ci && npm run build
HOST=127.0.0.1 PORT=3000 ALLOWED_ORIGINS=https://example.com npm start
```

The client uses relative asset URLs and derives its WebSocket URL (`…/ws`) from where it was loaded, so it works at the root of a domain or under a sub-path such as `https://example.com/magic-tcg/`. The proxy must forward WebSocket upgrades.

```nginx
location = /magic-tcg { return 301 /magic-tcg/; }

location /magic-tcg/ {
    proxy_pass http://127.0.0.1:3000/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
}
```

Serve the site over HTTPS so the client uses `wss://` and the service worker can install.

## Fan project

This is a non-commercial fan-made project. Magic: The Gathering is a trademark of Wizards of the Coast. Card data and images belong to their respective owners and are sourced from the public Scryfall API and CDN. This project is not affiliated with or endorsed by Wizards of the Coast.
