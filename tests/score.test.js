import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCORE,
  createScoreState,
  formatTime,
  markActivity,
  registerMove,
  tickTimer,
} from '../js/score.js';

test('Win 3.1 points per move type, clamped at zero', () => {
  const s = createScoreState();
  registerMove(s, 'waste-to-tableau');
  registerMove(s, 'waste-to-foundation');
  registerMove(s, 'tableau-to-foundation');
  registerMove(s, 'reveal-tableau');
  assert.equal(s.score, SCORE.WASTE_TO_TABLEAU + SCORE.WASTE_TO_FOUNDATION
    + SCORE.TABLEAU_TO_FOUNDATION + SCORE.REVEAL_TABLEAU);

  registerMove(s, 'tableau-move');
  assert.equal(s.score, 30, 'tableau-to-tableau scores nothing');

  const low = createScoreState(5);
  registerMove(low, 'foundation-to-tableau');
  assert.equal(low.score, 0);
});

test('idle penalty: -2 after 10 idle seconds, reset by any activity', () => {
  const s = createScoreState(10);
  for (let i = 0; i < 9; i += 1) tickTimer(s);
  markActivity(s);
  for (let i = 0; i < 9; i += 1) tickTimer(s);
  assert.equal(s.score, 10, 'activity before 10s avoids the penalty');
  tickTimer(s);
  assert.equal(s.score, 8);
  assert.equal(s.elapsedSeconds, 19);

  const zero = createScoreState(0);
  for (let i = 0; i < 10; i += 1) tickTimer(zero);
  assert.equal(zero.score, 0, 'never negative');
});

test('formatTime', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(65), '01:05');
  assert.equal(formatTime(3600), '60:00');
});
