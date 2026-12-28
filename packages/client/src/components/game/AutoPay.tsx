// The switch for automatic payment, next to the player's mana.
import { setAutoPay } from '../../store';

export function AutoPay({ on }: { on: boolean }) {
  return (
    <button type="button" class="autopay" role="switch" aria-checked={on} aria-label="Automatic payment"
      title={on ? 'Lands are tapped for you when you pay for something. Click to tap them yourself.' : 'You tap your lands yourself: pick a card, then tap for its mana. Click to have it done for you.'}
      onClick={(e) => { e.stopPropagation(); setAutoPay(!on); }}>
      <i aria-hidden="true" /><span>Auto-pay<b>{on ? 'On' : 'Off'}</b></span>
    </button>
  );
}
