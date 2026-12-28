import { update } from '../store';
import { ManaSymbol } from './CardView';
import { Modal } from './Modal';

export function Rules() {
  return (
    <Modal title="How to play Magic TCG" onClose={() => update({ showRules: false })} wide class="rules">
      <p class="rules-intro">A two-player duel using real Magic: The Gathering cards. Each player starts at <b>20 life</b> with a 60-card deck. Reduce your opponent to 0 life to win.</p>
      <section>
        <h3>Goal</h3>
        <p>Get your opponent from <b>20 life to 0</b>. You also win if your opponent cannot draw from an empty library, or if they concede. A player who stays disconnected for 2 minutes forfeits.</p>
      </section>
      <section>
        <h3>Your side of the table</h3>
        <ul>
          <li><b>Library</b> (your deck), <b>hand</b>, <b>graveyard</b> and <b>exile</b>. Cards in your library and hand are hidden from your opponent.</li>
          <li><b>Battlefield</b>: lands, creatures, artifacts, enchantments and Auras you control.</li>
          <li><b>The stack</b>: spells and abilities waiting to resolve. The most recently added item resolves first.</li>
        </ul>
      </section>
      <section>
        <h3>Opening hands and mulligans</h3>
        <p>Draw 7 cards. Keep, or take a <b>London mulligan</b>: shuffle your hand back, draw 7 again, and when you finally keep after N mulligans, put N cards from your hand on the bottom of your library. The first player skips their draw on turn 1.</p>
      </section>
      <section>
        <h3>Your turn</h3>
        <ol>
          <li><b>Untap</b> all your permanents and remove summoning sickness.</li>
          <li><b>Draw</b> a card (skip this on turn 1 as the first player).</li>
          <li><b>First main phase</b>: play one land (tapped immediately if it enters tapped), cast creatures, sorceries, enchantments and artifacts, and activate abilities. Playing a land does not use the stack.</li>
          <li><b>Combat</b>: declare attackers, then the defender declares blockers, then combat damage is dealt simultaneously.</li>
          <li><b>Second main phase</b>: cast more spells, then end the turn and discard down to 7 cards.</li>
        </ol>
      </section>
      <section>
        <h3>Mana</h3>
        <p>
          Lands and mana creatures tap for mana. <b>Click one to tap it</b>; if it can give different mana you choose which. The mana waits beside your life total, is spent first, and is lost when the step ends. Click the permanent again to take it back while you have done nothing else. The game <b>pays the rest automatically</b> when you cast a spell or activate an ability, and keeps what your other cards need where it can. To do all of it yourself, turn off <b>Auto-pay</b> beside your life total: pick a card, then tap for its mana, and it is cast once the mana is there.
          {' '}
          <span class="aspect-legend inline">
            {['W', 'U', 'B', 'R', 'G', 'C'].map((s) => <span key={s}><ManaSymbol sym={s} size={17} /> {({ W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colourless' } as Record<string, string>)[s]}</span>)}
            <span><ManaSymbol sym="2" size={17} /> Generic (any colour)</span>
          </span>
        </p>
        <p class="muted small">Creatures have <b>summoning sickness</b>: they cannot attack or use tap abilities until your next turn (unless they have haste).</p>
      </section>
      <section>
        <h3>Priority and the stack</h3>
        <p>After you cast a spell or activate a non-mana ability it goes on the stack and your opponent gets priority. If they have an instant, a creature with flash or an instant-speed ability, they can respond before it resolves. When both players pass, the top of the stack resolves. Use <b>Pass priority</b> (or <b>To combat</b> / <b>End turn</b> in your main phases) to move things along.</p>
      </section>
      <section>
        <h3>Combat</h3>
        <ul>
          <li><b>Attackers</b>: on your turn, click your creatures to select them, then press <b>Attack</b>. A creature with abilities opens a menu where you choose between attacking and using them; the same goes for blocking. Tapped creatures, creatures with summoning sickness and creatures with defender cannot attack.</li>
          <li><b>Planeswalkers</b>: use one loyalty ability of each of your planeswalkers per turn, in your main phase. When your opponent has a planeswalker, choose for each attacker whether it attacks them or the planeswalker. Damage removes loyalty, and at 0 loyalty the planeswalker is gone.</li>
          <li><b>Blockers</b>: the defending player clicks one of their creatures and then the attacking creature it blocks. A creature can block only one attacker; several creatures may gang-block one attacker.</li>
          <li><b>Flying</b> attackers can only be blocked by creatures with flying or reach. <b>Menace</b> attackers need two or more blockers. <b>Unblockable</b> attackers cannot be blocked at all.</li>
          <li><b>Damage</b>: an unblocked attacker hits the defending player. Blocked attackers and their blockers deal damage to each other equal to their power. <b>Trample</b> lets excess damage go to the player. <b>First strike</b> and <b>double strike</b> deal damage in a separate earlier round.</li>
          <li>A creature with damage marked equal to or greater than its toughness is destroyed. <b>Deathtouch</b> makes any damage lethal; <b>lifelink</b> gains life equal to the damage dealt; <b>indestructible</b> survives destruction and lethal damage.</li>
        </ul>
      </section>
      <section>
        <h3>Using this table</h3>
        <ul>
          <li>Click a glowing card in your hand to cast it or play it as a land. Targeted spells highlight valid cards and players — click one of them, or pick a target from the card popup.</li>
          <li>Click your own permanent to see its abilities and activate them. Hover a card (or long-press / right-click on touch) to read its full official card, and click graveyard or exile counts to browse those piles.</li>
          <li>Winning battles earns money for booster packs and single cards. Build a 60-card deck in the Deck Builder with at most 4 copies of any card by name (basic lands unlimited).</li>
        </ul>
        <p class="fan-note">Fan-made project. Card data and images come from Scryfall. Magic: The Gathering is a trademark of Wizards of the Coast; this project is not affiliated with or endorsed by Wizards of the Coast.</p>
      </section>
    </Modal>
  );
}
