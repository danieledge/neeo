import { test } from 'node:test';
import assert from 'node:assert/strict';
import { learn, swapIds, _sonosIds, followSonosIds } from '../src/ma.js';
followSonosIds(true);

const R = 'RINCON_000000000000001400', PL = 'pl0000000000bb', PL2 = 'pl0000000000aa';
const lr = (id) => ({ player_id: id, provider: 'sonos', protocols: [{ protocol_id: R, domain: 'sonos' }, { protocol_id: 'ap542a1be8219a', domain: 'airplay' }] });

test('a Sonos room with a random MA id is reached by its Sonos id, both ways', () => {
  learn(lr(PL));
  assert.deepEqual(swapIds({ player_id: R, player_ids_to_add: [R, 'X'] }, _sonosIds.toMa), { player_id: PL, player_ids_to_add: [PL, 'X'] });
  assert.deepEqual(swapIds([{ player_id: PL, group_members: [PL] }], _sonosIds.fromMa), [{ player_id: R, group_members: [R] }]);
  assert.equal(swapIds('ap542a1be8219a', _sonosIds.toMa), 'ap542a1be8219a');
});
test('a new random id after a Movie switch replaces the old one', () => {
  _sonosIds.forget(PL);
  assert.equal(_sonosIds.toMa.has(R), false);
  learn(lr(PL2));
  assert.equal(_sonosIds.toMa.get(R), PL2);
  assert.equal(_sonosIds.fromMa.has(PL), false);
});
test('a player that is its own Sonos id needs no entry, and clears a stale one', () => {
  learn({ player_id: R, protocols: [{ protocol_id: R, domain: 'sonos' }] });
  assert.equal(_sonosIds.toMa.has(R), false);
  assert.equal(_sonosIds.fromMa.has(PL2), false);
});
test('off (the default): nothing is learnt or translated', () => {
  followSonosIds(false);
  learn(lr(PL));
  assert.equal(_sonosIds.toMa.size, 0);
  assert.equal(swapIds({ player_id: R }, _sonosIds.toMa).player_id, R);
});
