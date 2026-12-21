// Planeswalker Hub: shop (booster packs + singles), full collection browser and collection-aware deck builder.
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  CATALOGUE, CATALOGUE_BY_ID, CATALOGUE_SETS, CURATED_IDS, PACKS, TOTAL_CATALOGUE_CARDS, TOTAL_PLAYABLE_CARDS,
  canAddToDeck, catalogueKindLabel, collectionCardCount, entryIsBasicLand, rarityBucket, singlePrice,
  uniqueOwnedCount, validateCollectionDeck, type CatalogueEntry, type CatalogueKind, type PackDef,
} from '@magic-tcg/cards';
import {
  COLOR_NAMES, cardImageUrl, catalogueSetName, colorClass, deckSummary, getDef, rarityLabel,
} from '../cards';
import { MiniCard, FullCard, ManaCost, cardImageErrorHandler } from './CardView';
import { Modal } from './Modal';
import {
  closeProgress, persistDeck, purchasePack, purchaseSingle, removeSavedDeck, resetTrainer, saveTrainerNow,
  send, toast, type AppState, type ProgressTab,
} from '../store';
import type { PackOpenResult } from '../profile';

const COLLECTION_PAGE = 48;
const BUILDER_PAGE = 36;
const TAB_LABEL: Record<ProgressTab, string> = { shop: 'Shop & Packs', collection: 'Collection', builder: 'Deck Builder' };
const PACK_PREVIEW: Record<string, string[]> = {
  arcane: ['Lightning Bolt', 'Serra Angel', 'Vampire Nighthawk'].map((n) => CURATED_IDS[n] ?? '').filter(Boolean),
  planeswalker: ['Glorious Anthem', 'Counterspell', 'Giant Growth'].map((n) => CURATED_IDS[n] ?? '').filter(Boolean),
  spellbook: ['Murder', 'Divination', 'Evolving Wilds'].map((n) => CURATED_IDS[n] ?? '').filter(Boolean),
};
const KIND_FILTERS: { id: 'all' | CatalogueKind; label: string }[] = [
  { id: 'all', label: 'All cards' },
  { id: 'creature', label: 'Creatures' },
  { id: 'spells', label: 'Instants & Sorceries' },
  { id: 'artifacts', label: 'Artifacts & Enchantments' },
  { id: 'land', label: 'Lands' },
  { id: 'planeswalker', label: 'Planeswalkers' },
  { id: 'other', label: 'Other' },
];

function rarityName(entry: CatalogueEntry): string {
  return rarityLabel(entry);
}

function priceTag(entry: CatalogueEntry): string {
  return `$${singlePrice(entry)}`;
}

export function Progression({ s }: { s: AppState }) {
  const p = s.profile;
  const [tab, setTab] = useState<ProgressTab>(s.progressTab ?? 'shop');
  useEffect(() => { if (s.progressTab) setTab(s.progressTab); }, [s.progressTab]);

  // ----- deck builder draft state (shared with the collection tab's "Add to deck") -----
  const initialDeck = p.decks.find((d) => d.id === p.activeDeckId) ?? p.decks[0];
  const [draftId, setDraftId] = useState<string | null>(initialDeck?.id ?? null);
  const [draftName, setDraftName] = useState(initialDeck?.name ?? 'My Deck');
  const [draftCards, setDraftCards] = useState<string[]>(initialDeck ? [...initialDeck.cards] : []);

  // ----- shop -----
  const [packResult, setPackResult] = useState<PackOpenResult | null>(null);
  const [singleQuery, setSingleQuery] = useState('');
  const singleResults = useMemo(() => {
    const q = singleQuery.trim().toLowerCase();
    const pool = CATALOGUE.filter((e) => e[5] === 1 && (e[4] === 3 ? false : true));
    if (q) return pool.filter((e) => e[1].toLowerCase().includes(q) || e[6].toLowerCase().includes(q)).slice(0, 24);
    // Featured singles: one card from each colour and rarity.
    return pool.filter((e) => e[3] >= 2 && ['Lightning Bolt', 'Serra Angel', 'Vampire Nighthawk', 'Llanowar Elves', 'Counterspell', 'Glorious Anthem', 'Wrath of God', 'Mana Leak'].some((n) => getDef(e[0])?.name === n)).slice(0, 12);
  }, [singleQuery]);

  const openPack = (pack: PackDef) => {
    const res = purchasePack(pack.id);
    if (res.ok) setPackResult(res);
  };

  // ----- collection browser -----
  const [colQuery, setColQuery] = useState('');
  const [colKind, setColKind] = useState<'all' | CatalogueKind>('all');
  const [colSet, setColSet] = useState<number | 'all'>('all');
  const [colOwnedOnly, setColOwnedOnly] = useState(false);
  const [colPlayableOnly, setColPlayableOnly] = useState(false);
  const [colSort, setColSort] = useState<'owned' | 'name' | 'set' | 'rarity'>('owned');
  const [colPage, setColPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const selected = selectedId ? CATALOGUE_BY_ID[selectedId] ?? null : null;
  const ownedUnique = uniqueOwnedCount(p.collection);
  const ownedTotal = collectionCardCount(p.collection);

  const filteredCollection = useMemo(() => {
    const q = colQuery.trim().toLowerCase();
    const out = CATALOGUE.filter((e) => {
      if (colKind !== 'all' && e[4] !== kindIndexFor(colKind)) return false;
      if (colSet !== 'all' && e[2] !== colSet) return false;
      if (colOwnedOnly && !(p.collection[e[0]] > 0)) return false;
      if (colPlayableOnly && e[5] !== 1) return false;
      if (q) {
        const setName = CATALOGUE_SETS[e[2]]?.name.toLowerCase() ?? '';
        if (!e[1].toLowerCase().includes(q) && !setName.toLowerCase().includes(q) && !e[0].toLowerCase().includes(q) && !e[6].toLowerCase().includes(q)) return false;
      }
      return true;
    });
    const owned = (e: CatalogueEntry) => p.collection[e[0]] ?? 0;
    if (colSort === 'name') out.sort((a, b) => a[1].localeCompare(b[1]));
    else if (colSort === 'set') out.sort((a, b) => a[2] - b[2] || a[1].localeCompare(b[1]));
    else if (colSort === 'rarity') out.sort((a, b) => b[3] - a[3] || a[1].localeCompare(b[1]));
    else out.sort((a, b) => owned(b) - owned(a) || a[1].localeCompare(b[1]));
    return out;
  }, [colQuery, colKind, colSet, colOwnedOnly, colPlayableOnly, colSort, p.collection]);
  const colPages = Math.max(1, Math.ceil(filteredCollection.length / COLLECTION_PAGE));
  useEffect(() => { setColPage(0); }, [colQuery, colKind, colSet, colOwnedOnly, colPlayableOnly, colSort]);
  useEffect(() => { if (colPage > colPages - 1) setColPage(colPages - 1); }, [colPage, colPages]);
  const colSlice = filteredCollection.slice(colPage * COLLECTION_PAGE, (colPage + 1) * COLLECTION_PAGE);

  // ----- deck builder -----
  const [bQuery, setBQuery] = useState('');
  const [bKind, setBKind] = useState<'all' | CatalogueKind>('all');
  const [bOwnedOnly, setBOwnedOnly] = useState(true);
  const [bSort, setBSort] = useState<'owned' | 'name' | 'mv'>('owned');
  const [bPage, setBPage] = useState(0);

  const filteredBuilder = useMemo(() => {
    const q = bQuery.trim().toLowerCase();
    const out = CATALOGUE.filter((e) => {
      if (e[5] !== 1) return false;
      if (bKind !== 'all' && e[4] !== kindIndexFor(bKind)) return false;
      if (bOwnedOnly && !(p.collection[e[0]] > 0)) return false;
      if (q) {
        const setName = CATALOGUE_SETS[e[2]]?.name.toLowerCase() ?? '';
        if (!e[1].toLowerCase().includes(q) && !setName.toLowerCase().includes(q) && !e[6].toLowerCase().includes(q)) return false;
      }
      return true;
    });
    const owned = (e: CatalogueEntry) => (p.collection[e[0]] ?? 0) > 0 ? 0 : 1;
    if (bSort === 'name') out.sort((a, b) => a[1].localeCompare(b[1]));
    else if (bSort === 'mv') out.sort((a, b) => (getDef(a[0])?.manaValue ?? 99) - (getDef(b[0])?.manaValue ?? 99) || a[1].localeCompare(b[1]));
    else out.sort((a, b) => owned(a) - owned(b) || a[1].localeCompare(b[1]));
    return out;
  }, [bQuery, bKind, bOwnedOnly, bSort, p.collection]);
  const bPages = Math.max(1, Math.ceil(filteredBuilder.length / BUILDER_PAGE));
  useEffect(() => { setBPage(0); }, [bQuery, bKind, bOwnedOnly, bSort]);
  useEffect(() => { if (bPage > bPages - 1) setBPage(bPages - 1); }, [bPage, bPages]);
  const bSlice = filteredBuilder.slice(bPage * BUILDER_PAGE, (bPage + 1) * BUILDER_PAGE);

  const groupedDeck = useMemo(() => deckSummary(draftCards), [draftCards]);
  const deckValidation = useMemo(() => validateCollectionDeck(p.collection, draftCards), [p.collection, draftCards]);
  const deckTypeCounts = useMemo(() => {
    const out = { creatures: 0, spells: 0, other: 0, lands: 0 };
    for (const id of draftCards) {
      const e = CATALOGUE_BY_ID[id];
      if (!e) continue;
      if (e[4] === 3) out.lands++;
      else if (e[4] === 0) out.creatures++;
      else if (e[4] === 1) out.spells++;
      else out.other++;
    }
    return out;
  }, [draftCards]);

  const tryAdd = (cardId: string, silent = false): boolean => {
    const err = canAddToDeck(p.collection, draftCards, cardId);
    if (err) { if (!silent) toast(err, 'error', 2400); return false; }
    setDraftCards((cards) => [...cards, cardId]);
    return true;
  };
  const removeOne = (cardId: string) => {
    setDraftCards((cards) => {
      const i = cards.lastIndexOf(cardId);
      return i < 0 ? cards : [...cards.slice(0, i), ...cards.slice(i + 1)];
    });
  };
  const addLandPlayset = (name: string) => {
    const id = CURATED_IDS[name];
    if (!id) return;
    let added = 0;
    let cards = draftCards;
    for (let i = 0; i < 4; i++) {
      const err = canAddToDeck(p.collection, cards, id);
      if (err) break;
      cards = [...cards, id];
      added++;
    }
    if (added > 0) { setDraftCards(cards); toast(`Added ${added}× ${name}`, 'good', 1600); }
    else toast(canAddToDeck(p.collection, draftCards, id) ?? 'Could not add land', 'error', 2200);
  };
  const chooseSavedDeck = (id: string) => {
    const d = p.decks.find((x) => x.id === id);
    if (!d) return;
    setDraftId(d.id);
    setDraftName(d.name);
    setDraftCards([...d.cards]);
  };
  const newDeck = () => {
    setDraftId(null);
    setDraftName('New Deck');
    const starter = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
    // Start an empty deck; basic lands can be added with one click in the builder.
    void starter;
    setDraftCards([]);
  };
  const saveCurrentDeck = (announce = true) => {
    const saved = persistDeck({ id: draftId ?? undefined, name: draftName, cards: draftCards }, announce);
    setDraftId(saved.id);
    setDraftName(saved.name);
    return saved;
  };
  const useInLobby = () => {
    if (!deckValidation.ok) { toast(deckValidation.errors[0] ?? 'Finish the deck first', 'error', 2800); return; }
    if (!s.room || s.room.status === 'playing') { toast('Open a room in the lobby to select this deck', 'error', 2800); return; }
    const saved = saveCurrentDeck(false);
    send({ type: 'selectDeck', deck: { kind: 'custom', cards: saved.cards } });
    toast(`Selected “${saved.name}” in the lobby`, 'good', 2600);
  };
  const removeCurrentDeck = () => {
    if (!draftId) return;
    removeSavedDeck(draftId);
    const rest = p.decks.filter((d) => d.id !== draftId);
    if (rest[0]) { setDraftId(rest[0].id); setDraftName(rest[0].name); setDraftCards([...rest[0].cards]); }
    else { setDraftId(null); setDraftName('New Deck'); setDraftCards([]); }
  };

  const inDraft = (id: string) => draftCards.filter((c) => c === id).length;
  const tabCount = `${ownedUnique.toLocaleString()} / ${TOTAL_CATALOGUE_CARDS.toLocaleString()} owned`;

  return (
    <div class="hub-overlay" role="dialog" aria-modal="true" aria-label="Planeswalker Hub">
      <div class="hub">
        <header class="hub-head">
          <div>
            <div class="tc-kicker">Planeswalker Hub</div>
            <h1>{TAB_LABEL[tab]}</h1>
          </div>
          <div class="hub-tabs" role="tablist">
            {(['shop', 'collection', 'builder'] as ProgressTab[]).map((t) => (
              <button type="button" key={t} role="tab" aria-selected={tab === t} class={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{TAB_LABEL[t]}</button>
            ))}
          </div>
          <div class="hub-money">
            <span class="muted small">Money</span>
            <b>$ {p.money}</b>
            <span class="muted small">{tabCount}</span>
          </div>
          <div class="row">
            <button type="button" class="ghost" onClick={saveTrainerNow} title="Progress saves automatically">Save</button>
            <button type="button" class="icon-btn" onClick={closeProgress} aria-label="Close Planeswalker Hub">✕</button>
          </div>
        </header>

        {tab === 'shop' && (
          <div class="hub-body shop-body">
            <section class="panel">
              <h2>Booster packs</h2>
              <p class="muted small">Every pack contains real, playable Magic cards. New cards are added to your collection immediately.</p>
              <div class="pack-grid">
                {PACKS.map((pack) => (
                  <div class="pack-card" key={pack.id} style={{ '--pack-accent': pack.accent }}>
                    <div class="pack-art">
                      {(PACK_PREVIEW[pack.id] ?? []).map((id, i) => (
                        <div class={`pack-art-card p${i}`} key={id + i}><img src={cardImageUrl(id)} alt="" draggable={false} onError={cardImageErrorHandler(id)} /></div>
                      ))}
                      <div class="pack-fan-label">{pack.name}</div>
                    </div>
                    <div class="pack-info">
                      <div class="pack-title">{pack.name} <span class="pack-price">${pack.price}</span></div>
                      <div class="muted small">{pack.cards} cards</div>
                      <p class="pack-blurb">{pack.blurb}</p>
                      <button type="button" class="primary" disabled={p.money < pack.price} onClick={() => openPack(pack)}>
                        {p.money < pack.price ? `Need $${pack.price - p.money} more` : `Open pack · $${pack.price}`}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
            <section class="panel">
              <div class="row between">
                <h2>Buy single cards</h2>
                <input type="search" placeholder="Search playable cards by name…" value={singleQuery} onInput={(e) => setSingleQuery((e.target as HTMLInputElement).value)} aria-label="Search single cards" />
              </div>
              <p class="muted small">Common $25 · Uncommon $45 · Rare $90 · Mythic $220. Basic lands are cheap and plentiful — every new Planeswalker starts with a free land station.</p>
              {singleResults.length === 0 && <p class="muted">No playable cards match that search.</p>}
              <div class="single-grid">
                {singleResults.map((e) => {
                  const owned = p.collection[e[0]] ?? 0;
                  return (
                    <div class="single-card" key={e[0]}>
                      <MiniCard cardId={e[0]} onClick={() => setSelectedId(e[0])} />
                      <div class="single-meta">
                        <b>{e[1]}</b>
                        <span class="muted small">{rarityName(e)} · {priceTag(e)} · owned {owned}</span>
                        <button type="button" disabled={p.money < singlePrice(e)} onClick={() => purchaseSingle(e[0])}>Buy {priceTag(e)}</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            <section class="panel danger-zone">
              <h2>Planeswalker Card</h2>
              <p class="muted small">Record {p.wins}–{p.losses} · best streak {p.bestStreak} · {p.packsOpened} packs opened · {ownedTotal} cards owned ({TOTAL_PLAYABLE_CARDS.toLocaleString()} playable in the catalogue).</p>
              <button type="button" class="ghost danger-link" onClick={() => { if (confirm('Reset your Planeswalker Card? Money, collection and saved decks will be reset.')) resetTrainer(); }}>Reset progress</button>
            </section>
          </div>
        )}

        {tab === 'collection' && (
          <div class="hub-body collection-body">
            <section class="panel">
              <div class="filters">
                <input type="search" placeholder="Search name, set, type or text…" value={colQuery} onInput={(e) => setColQuery((e.target as HTMLInputElement).value)} aria-label="Search collection" />
                <select value={colKind} onChange={(e) => setColKind((e.target as HTMLSelectElement).value as 'all' | CatalogueKind)} aria-label="Filter by card type">
                  {KIND_FILTERS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
                </select>
                <select value={String(colSet)} onChange={(e) => setColSet((e.target as HTMLSelectElement).value === 'all' ? 'all' : Number((e.target as HTMLSelectElement).value))} aria-label="Filter by set">
                  <option value="all">All sets ({CATALOGUE_SETS.length})</option>
                  {CATALOGUE_SETS.map((set, i) => <option key={set.id} value={i}>{set.name}</option>)}
                </select>
                <select value={colSort} onChange={(e) => setColSort((e.target as HTMLSelectElement).value as 'owned' | 'name' | 'set' | 'rarity')} aria-label="Sort collection">
                  <option value="owned">Owned first</option>
                  <option value="name">Name A–Z</option>
                  <option value="set">Set</option>
                  <option value="rarity">Rarity</option>
                </select>
                <label class="check"><input type="checkbox" checked={colOwnedOnly} onChange={(e) => setColOwnedOnly((e.target as HTMLInputElement).checked)} /> Owned only</label>
                <label class="check"><input type="checkbox" checked={colPlayableOnly} onChange={(e) => setColPlayableOnly((e.target as HTMLInputElement).checked)} /> Playable only</label>
              </div>
              <div class="muted small result-count">
                {filteredCollection.length.toLocaleString()} cards · owned {ownedUnique.toLocaleString()} unique ({ownedTotal.toLocaleString()} total copies) · {TOTAL_CATALOGUE_CARDS.toLocaleString()} in the catalogue
              </div>
              <div class="card-grid">
                {colSlice.map((e) => {
                  const owned = p.collection[e[0]] ?? 0;
                  return (
                    <div class="grid-card" key={e[0]}>
                      <MiniCard cardId={e[0]} onClick={() => setSelectedId(e[0])} dim={owned === 0} playable={owned > 0} title={`${e[1]} — ${e[6]}`}>
                        {owned > 0 && <span class="owned-badge" title={`Owned: ${owned}`}>×{owned}</span>}
                        {e[5] !== 1 && <span class="collector-badge" title="Collector card — not playable in decks yet">C</span>}
                      </MiniCard>
                    </div>
                  );
                })}
              </div>
              {filteredCollection.length === 0 && <p class="muted">No cards match those filters.</p>}
              <Pager page={colPage} pages={colPages} setPage={setColPage} />
            </section>
          </div>
        )}

        {tab === 'builder' && (
          <div class="hub-body builder-body">
            <section class="panel builder-deck">
              <div class="row between">
                <input class="deck-name-input" type="text" value={draftName} maxLength={40} onInput={(e) => setDraftName((e.target as HTMLInputElement).value)} aria-label="Deck name" />
                <button type="button" class="ghost" onClick={newDeck}>New deck</button>
              </div>
              <div class="row builder-deck-meta">
                <span class={`deck-count ${draftCards.length === 60 ? 'ok' : 'bad'}`}>{draftCards.length} / 60 cards</span>
                <span class="muted small">{deckTypeCounts.creatures} creatures · {deckTypeCounts.spells} spells · {deckTypeCounts.other} other · {deckTypeCounts.lands} lands</span>
              </div>
              <div class="row quick-lands" aria-label="Quick add basic lands">
                {['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].map((n) => (
                  <button type="button" key={n} class="ghost small-btn" onClick={() => addLandPlayset(n)} title={`Add up to 4 ${n}`}>+4 {n}</button>
                ))}
              </div>
              <div class="deck-builder-list">
                {groupedDeck.length === 0 && <p class="muted small">Your deck is empty. Add basic lands with the buttons above, then pick creatures and spells from the card pool.</p>}
                {groupedDeck.map((c) => (
                  <div class="db-row" key={c.id}>
                    <span class="db-qty">{c.count}×</span>
                    <MiniCard cardId={c.id} class="tiny-card" onClick={() => setSelectedId(c.id)} />
                    <span class="db-name">{c.name}</span>
                    <span class="db-controls">
                      <button type="button" class="icon-btn" onClick={() => removeOne(c.id)} aria-label={`Remove one ${c.name}`}>−</button>
                      <button type="button" class="icon-btn" onClick={() => tryAdd(c.id)} aria-label={`Add one ${c.name}`}>+</button>
                    </span>
                  </div>
                ))}
              </div>
              {!deckValidation.ok && (
                <div class="deck-errors" role="status">
                  {deckValidation.errors.slice(0, 5).map((e, i) => <div key={i}>• {e}</div>)}
                </div>
              )}
              {deckValidation.ok && <div class="deck-valid">✓ Ready to battle — saved decks use only cards you own.</div>}
              <div class="row deck-actions">
                <button type="button" class="primary" onClick={() => saveCurrentDeck(true)}>Save deck</button>
                <button type="button" disabled={!deckValidation.ok} onClick={useInLobby} title={s.room && s.room.status !== 'playing' ? 'Select this deck in the lobby' : 'Open a room first'}>Use in lobby</button>
                {draftId && <button type="button" class="ghost danger-link" onClick={removeCurrentDeck}>Delete</button>}
              </div>
              <div class="saved-deck-list">
                <h3>Saved decks ({p.decks.length})</h3>
                {p.decks.length === 0 && <p class="muted small">No saved decks yet.</p>}
                {p.decks.map((d) => (
                  <button type="button" key={d.id} class={`saved-deck-chip ${d.id === draftId ? 'on' : ''}`} onClick={() => chooseSavedDeck(d.id)}>
                    <b>{d.name}</b> <span class="muted small">{d.cards.length} cards</span>
                  </button>
                ))}
              </div>
            </section>

            <section class="panel builder-pool">
              <div class="filters">
                <input type="search" placeholder="Search playable cards you can add…" value={bQuery} onInput={(e) => setBQuery((e.target as HTMLInputElement).value)} aria-label="Search deck builder cards" />
                <select value={bKind} onChange={(e) => setBKind((e.target as HTMLSelectElement).value as 'all' | CatalogueKind)} aria-label="Filter deck builder by type">
                  {KIND_FILTERS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
                </select>
                <select value={bSort} onChange={(e) => setBSort((e.target as HTMLSelectElement).value as 'owned' | 'name' | 'mv')} aria-label="Sort deck builder cards">
                  <option value="owned">Owned first</option>
                  <option value="name">Name A–Z</option>
                  <option value="mv">Mana value</option>
                </select>
                <label class="check"><input type="checkbox" checked={bOwnedOnly} onChange={(e) => setBOwnedOnly((e.target as HTMLInputElement).checked)} /> Owned only</label>
              </div>
              <div class="muted small result-count">{filteredBuilder.length.toLocaleString()} playable cards match · click + to add a copy</div>
              <div class="card-grid builder-grid">
                {bSlice.map((e) => {
                  const owned = p.collection[e[0]] ?? 0;
                  const inDeck = inDraft(e[0]);
                  const reason = canAddToDeck(p.collection, draftCards, e[0]);
                  return (
                    <div class="grid-card builder-card" key={e[0]}>
                      <MiniCard cardId={e[0]} onClick={() => setSelectedId(e[0])} dim={owned === 0} title={reason ?? `Add ${e[1]}`}>
                        <span class="owned-badge">{inDeck > 0 ? `${inDeck}/${owned}` : `0/${owned}`}</span>
                      </MiniCard>
                      <button type="button" class="add-btn" disabled={!!reason} title={reason ?? `Add ${e[1]}`} onClick={() => tryAdd(e[0])}>+ Add</button>
                    </div>
                  );
                })}
              </div>
              <Pager page={bPage} pages={bPages} setPage={setBPage} />
            </section>
          </div>
        )}
      </div>

      {packResult && <PackOpening result={packResult} onClose={() => setPackResult(null)} />}
      {selected && (
        <CardDetail
          entry={selected} profile={p} onClose={() => setSelectedId(null)} deckName={draftName}
          inDeck={inDraft(selected[0])}
          onAdd={selected[5] === 1 ? () => { if (tryAdd(selected[0])) toast(`Added ${selected[1]} to ${draftName}`, 'good', 1800); } : undefined}
          onSwitchToBuilder={() => { setSelectedId(null); setTab('builder'); }}
        />
      )}
    </div>
  );
}

function kindIndexFor(kind: CatalogueKind): number {
  return ({ creature: 0, spells: 1, artifacts: 2, land: 3, planeswalker: 4, other: 5 } as Record<CatalogueKind, number>)[kind];
}

function Pager({ page, pages, setPage }: { page: number; pages: number; setPage: (n: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div class="pager">
      <button type="button" disabled={page <= 0} onClick={() => setPage(Math.max(0, page - 1))}>← Previous</button>
      <span class="muted small">Page {page + 1} of {pages}</span>
      <button type="button" disabled={page >= pages - 1} onClick={() => setPage(Math.min(pages - 1, page + 1))}>Next →</button>
    </div>
  );
}

function PackOpening({ result, onClose }: { result: PackOpenResult; onClose: () => void }) {
  const pack = PACKS.find((p) => p.id === result.packId);
  return (
    <Modal title={`${pack?.name ?? 'Booster pack'} opened!`} onClose={onClose} wide class="pack-modal"
      footer={<><span class="muted">Added {result.pulls.length} cards to your collection.</span><button type="button" class="primary" onClick={onClose}>Awesome!</button></>}>
      <div class="pack-pulls">
        {result.pulls.map((pull, i) => (
          <div class={`pack-pull rarity-${rarityBucket(pull.entry[3])}`} key={`${pull.entry[0]}-${i}`}>
            <MiniCard cardId={pull.entry[0]} playable />
            <div class="pull-name">{pull.entry[1]}</div>
            <div class="pull-rarity">{rarityName(pull.entry)}</div>
            <div class="pull-owned muted small">{pull.ownedAfter > pull.ownedBefore ? `New copy · owned ${pull.ownedAfter}` : `Owned ${pull.ownedAfter}`}</div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

function CardDetail({ entry, profile, onClose, onAdd, onSwitchToBuilder, inDeck, deckName }: {
  entry: CatalogueEntry; profile: AppState['profile']; onClose: () => void; onAdd?: () => void; onSwitchToBuilder: () => void; inDeck: number; deckName: string;
}) {
  const owned = profile.collection[entry[0]] ?? 0;
  const playable = entry[5] === 1;
  const def = getDef(entry[0]);
  const colors = def?.colors ?? [];
  return (
    <Modal title={entry[1]} onClose={onClose} wide class="card-detail-modal"
      footer={
        <>
          <span class="muted">{rarityName(entry)} · {catalogueSetName(entry)} · owned {owned}</span>
          {playable ? (
            <>
              <button type="button" onClick={() => purchaseSingle(entry[0])} disabled={profile.money < singlePrice(entry)}>Buy single · {priceTag(entry)}</button>
              {onAdd && <button type="button" class="primary" onClick={onAdd}>Add to “{deckName}” ({inDeck} in deck)</button>}
              <button type="button" class="ghost" onClick={onSwitchToBuilder}>Open Deck Builder</button>
            </>
          ) : (
            <span class="muted">Collector card — its effect is not playable yet.</span>
          )}
        </>
      }>
      <div class="card-detail">
        <div class="card-detail-art"><FullCard cardId={entry[0]} /></div>
        <div class="card-detail-info">
          <div class="detail-name">{entry[1]} <ManaCost cost={entry[7]} size={18} /></div>
          <div class="detail-type">{entry[6]}</div>
          <div class="detail-text">{entry[8] || '—'}</div>
          {entry[9] !== '' && <div class="detail-pt"><b>{entry[9]}</b> / {entry[10]}</div>}
          <div class="detail-facts">
            <div><span class="muted">Set:</span> {catalogueSetName(entry)}</div>
            <div><span class="muted">Rarity:</span> {rarityName(entry)}</div>
            <div><span class="muted">Colours:</span> {colors.length ? colors.map((c) => COLOR_NAMES[c]).join(', ') : 'Colourless'}</div>
            <div><span class="muted">Single price:</span> {playable ? priceTag(entry) : '—'}</div>
            <div><span class="muted">Owned:</span> <b>{owned}</b></div>
            <div><span class="muted">In current deck:</span> <b>{inDeck}</b></div>
            <div class={playable ? 'good' : 'muted'}>{playable ? '✓ Playable in decks' : 'Collector card — browsable and collectible, not yet playable'}</div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
