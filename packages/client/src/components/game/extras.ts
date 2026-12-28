// What a player has besides cards: poison, emblems, a dungeon and so on.
import type { PlayerSideView } from '@magic-tcg/engine';
import { cardName } from '../../cards';

export interface Extra { key: string; text: string; value?: string | number; title: string; emblem?: boolean; low?: boolean }

export function extrasOf(side: PlayerSideView): Extra[] {
  const out: Extra[] = [];
  if (side.poison) out.push({ key: 'poison', text: 'Poison', value: `${side.poison}/10`, title: 'Poison counters: ten lose the game', low: true });
  if (side.energy) out.push({ key: 'energy', text: 'Energy', value: side.energy, title: 'Energy counters' });
  if (side.experience) out.push({ key: 'experience', text: 'Experience', value: side.experience, title: 'Experience counters' });
  if (side.monarch) out.push({ key: 'monarch', text: '♛ Monarch', title: 'The monarch draws an extra card each turn' });
  for (const x of side.emblems ?? []) out.push({ key: x.id, text: '✦ Emblem', title: x.text, emblem: true });
  if (side.phased?.length) out.push({ key: 'phased', text: 'Phased out', value: side.phased.length, title: side.phased.map((c) => cardName(c.cardId)).join(', ') });
  if (side.initiative) out.push({ key: 'initiative', text: 'Initiative', title: 'Ventures into the Undercity each upkeep' });
  if (side.dungeon) out.push({ key: 'dungeon', text: `Dungeon: ${side.dungeon.room}`, title: side.dungeon.name });
  if (side.speed) out.push({ key: 'speed', text: 'Speed', value: side.speed, title: 'Speed: goes up once on each of your turns when an opponent loses life; 4 is max speed' });
  if (side.ring) out.push({ key: 'ring', text: 'Ring', value: side.ring, title: 'Times the Ring has tempted this player' });
  return out;
}
