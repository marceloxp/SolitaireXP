import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PILE,
  applyMoveToFoundation,
  applyMoveToTableau,
  autoMoveToFoundation,
  canAutoComplete,
  canMoveToFoundation,
  canPlaceOnFoundation,
  canPlaceOnTableau,
  cloneState,
  createInitialState,
  dealNewGame,
  deserializeState,
  drawFromStock,
  getAutoCompleteMoves,
  getMovableRun,
  hasProductiveMoves,
  isGameWon,
  locateCard,
  serializeState,
} from '../js/game-state.js';

const RED = new Set(['hearts', 'diamonds']);
const card = (suit, rank, faceUp = true) => ({
  id: `${suit}-${rank}`,
  suit,
  rank,
  color: RED.has(suit) ? 'red' : 'black',
  faceUp,
});

test('deal: 7 columns of 1..7, only the top face-up, 24 in stock, 52 distinct cards', () => {
  const state = dealNewGame();
  assert.deepEqual(state.tableau.map((c) => c.length), [1, 2, 3, 4, 5, 6, 7]);
  state.tableau.forEach((column) => {
    column.forEach((c, i) => assert.equal(c.faceUp, i === column.length - 1));
  });
  assert.equal(state.stock.length, 24);
  assert.equal(state.waste.length, 0);
  const all = [...state.stock, ...state.tableau.flat()];
  assert.equal(new Set(all.map((c) => `${c.suit}-${c.rank}`)).size, 52);
  assert.equal(new Set(all.map((c) => c.id)).size, 52);
});

test('tableau placement: King on empty, descending alternating colors, never on face-down', () => {
  assert.ok(canPlaceOnTableau(card('spades', 13), []));
  assert.ok(!canPlaceOnTableau(card('spades', 12), []));
  assert.ok(canPlaceOnTableau(card('hearts', 12), [card('spades', 13)]));
  assert.ok(!canPlaceOnTableau(card('clubs', 12), [card('spades', 13)]), 'same color');
  assert.ok(!canPlaceOnTableau(card('hearts', 11), [card('spades', 13)]), 'skips a rank');
  assert.ok(!canPlaceOnTableau(card('hearts', 12), [card('spades', 13, false)]), 'face-down target');
});

test('foundation placement: Ace on empty, same suit ascending', () => {
  assert.ok(canPlaceOnFoundation(card('hearts', 1), []));
  assert.ok(!canPlaceOnFoundation(card('hearts', 2), []));
  assert.ok(canPlaceOnFoundation(card('hearts', 2), [card('hearts', 1)]));
  assert.ok(!canPlaceOnFoundation(card('diamonds', 2), [card('hearts', 1)]), 'other suit');
  assert.ok(!canPlaceOnFoundation(card('hearts', 3), [card('hearts', 1)]), 'skips a rank');
});

test('movable run: only face-up, descending, alternating', () => {
  const column = [card('clubs', 9, false), card('hearts', 8), card('spades', 7), card('diamonds', 6)];
  assert.equal(getMovableRun(column, 1).length, 3);
  assert.equal(getMovableRun(column, 3).length, 1);
  assert.equal(getMovableRun(column, 0), null, 'face-down start');
  const broken = [card('hearts', 8), card('diamonds', 7)];
  assert.equal(getMovableRun(broken, 0), null, 'same color in run');
});

test('move run between columns flips the new top and counts one move', () => {
  const state = createInitialState();
  state.tableau[0] = [card('clubs', 5, false), card('hearts', 8), card('spades', 7)];
  state.tableau[1] = [card('clubs', 9)];
  const source = locateCard(state, 'hearts-8');
  const result = applyMoveToTableau(state, source, 1);
  assert.deepEqual(result, { ok: true, flipped: true, moved: 2 });
  assert.deepEqual(state.tableau[1].map((c) => c.id), ['clubs-9', 'hearts-8', 'spades-7']);
  assert.equal(state.tableau[0].length, 1);
  assert.equal(state.tableau[0][0].faceUp, true);
  assert.equal(state.moves, 1);
});

test('illegal move is rejected without changing the state', () => {
  const state = createInitialState();
  state.tableau[0] = [card('hearts', 8)];
  state.tableau[1] = [card('diamonds', 9)];
  const before = serializeState(state);
  const result = applyMoveToTableau(state, locateCard(state, 'hearts-8'), 1);
  assert.equal(result.ok, false);
  assert.equal(serializeState(state), before);
});

test('foundation accepts only single top cards, from waste or tableau', () => {
  const state = createInitialState();
  state.waste = [card('clubs', 4), card('hearts', 1)];
  state.tableau[0] = [card('spades', 1), card('hearts', 13)];
  assert.ok(canMoveToFoundation(state, locateCard(state, 'hearts-1'), 0));
  // spades-1 is covered by the King: locateCard returns null for a non-movable run
  assert.equal(locateCard(state, 'spades-1'), null);

  const result = applyMoveToFoundation(state, locateCard(state, 'hearts-1'), 0);
  assert.equal(result.ok, true);
  assert.deepEqual(state.foundations[0].map((c) => c.id), ['hearts-1']);
  assert.deepEqual(state.waste.map((c) => c.id), ['clubs-4']);
});

test('foundation cards can come back to the tableau, but not to another foundation', () => {
  const state = createInitialState();
  state.foundations[0] = [card('hearts', 1), card('hearts', 2)];
  state.tableau[0] = [card('spades', 3)];
  const source = locateCard(state, 'hearts-2');
  assert.equal(canMoveToFoundation(state, source, 1), false);
  assert.equal(applyMoveToTableau(state, source, 0).ok, true);
  assert.equal(state.foundations[0].length, 1);
});

test('stock: draw one face-up, recycle waste back face-down in order, none when both empty', () => {
  const state = createInitialState();
  state.stock = [card('clubs', 2, false), card('clubs', 3, false)];
  assert.equal(drawFromStock(state).action, 'draw');
  assert.equal(drawFromStock(state).action, 'draw');
  assert.deepEqual(state.waste.map((c) => [c.id, c.faceUp]), [['clubs-3', true], ['clubs-2', true]]);

  assert.equal(drawFromStock(state).action, 'recycle');
  assert.equal(state.waste.length, 0);
  assert.deepEqual(state.stock.map((c) => [c.id, c.faceUp]), [['clubs-2', false], ['clubs-3', false]]);
  assert.equal(state.moves, 3);

  const empty = createInitialState();
  assert.equal(drawFromStock(empty).action, 'none');
  assert.equal(empty.moves, 0);
});

test('autoMoveToFoundation picks the right pile', () => {
  const state = createInitialState();
  state.foundations[2] = [card('clubs', 1)];
  state.tableau[0] = [card('clubs', 2)];
  const result = autoMoveToFoundation(state, 'clubs-2');
  assert.equal(result.ok, true);
  assert.equal(result.foundationIndex, 2);
  assert.equal(result.from, PILE.TABLEAU);
});

test('auto-complete: offered only when all cards are face-up, finishes the game, plan does not mutate', () => {
  const state = createInitialState();
  const suits = ['hearts', 'diamonds', 'clubs', 'spades'];
  suits.forEach((suit, col) => {
    for (let rank = 13; rank >= 1; rank -= 1) {
      state.tableau[col].push(card(suit, rank));
    }
  });
  assert.ok(canAutoComplete(state));

  const before = serializeState(state);
  const moves = getAutoCompleteMoves(state);
  assert.equal(serializeState(state), before, 'planning must not mutate');
  assert.equal(moves.length, 52);

  moves.forEach((m) => applyMoveToFoundation(state, locateCard(state, m.cardId), m.foundationIndex));
  assert.ok(isGameWon(state));
  assert.ok(!canAutoComplete(state));

  const hidden = cloneState(state);
  hidden.tableau[0] = [card('spades', 5, false)];
  assert.ok(!canAutoComplete(hidden), 'face-down card blocks auto-complete');
});

test('save format round-trips and rejects garbage', () => {
  const state = dealNewGame();
  assert.deepEqual(deserializeState(serializeState(state)), state);
  assert.equal(deserializeState('not json'), null);
  assert.equal(deserializeState('{"foo":1}'), null);
  assert.equal(deserializeState('null'), null);
});

// Empty board: each stuck test sets up only the cards it is about.
const board = () => createInitialState();

test('no more moves: stuck when nothing useful is left', () => {
  const s = board();
  s.tableau[0] = [card('hearts', 5, false), card('spades', 9)];
  s.tableau[1] = [card('clubs', 4, false), card('diamonds', 9)];
  s.stock = [card('clubs', 3), card('hearts', 3)];
  assert.ok(!hasProductiveMoves(s));
});

test('no more moves: any stock or waste card that fits counts (Draw-1 recycles forever)', () => {
  const s = board();
  s.tableau[0] = [card('hearts', 5, false), card('spades', 9)];
  s.stock = [card('hearts', 8), card('clubs', 3)];
  assert.ok(hasProductiveMoves(s), 'buried stock card onto tableau');
  s.stock = [card('clubs', 3)];
  s.waste = [card('diamonds', 1)];
  assert.ok(hasProductiveMoves(s), 'Ace to foundation');
});

test('no more moves: tableau to foundation and revealing a face-down card count', () => {
  const s = board();
  s.tableau[0] = [card('hearts', 5, false), card('spades', 1)];
  assert.ok(hasProductiveMoves(s), 'Ace up');

  const t = board();
  t.tableau[0] = [card('hearts', 5, false), card('hearts', 8)];
  t.tableau[1] = [card('clubs', 4, false), card('spades', 9)];
  assert.ok(hasProductiveMoves(t), 'moving 8 reveals a card');
});

test('no more moves: shuffles that go nowhere do not count', () => {
  const s = board();
  // Lone King to an empty column, and 8♥ hopping between two equal 9s.
  s.tableau[0] = [card('spades', 13)];
  s.tableau[1] = [card('clubs', 4, false), card('spades', 9), card('hearts', 8)];
  s.tableau[2] = [card('diamonds', 4, false), card('clubs', 9)];
  assert.ok(!hasProductiveMoves(s));
});

test('no more moves: emptying a column counts only if a King can use it', () => {
  const s = board();
  s.tableau[0] = [card('hearts', 8)];
  s.tableau[1] = [card('clubs', 4, false), card('spades', 9)];
  assert.ok(!hasProductiveMoves(s));
  s.stock = [card('diamonds', 13)];
  assert.ok(hasProductiveMoves(s));
});

test('no more moves: splitting a run counts if the exposed card can go somewhere', () => {
  const s = board();
  s.foundations[0] = [card('clubs', 1), card('clubs', 2), card('clubs', 3), card('clubs', 4), card('clubs', 5), card('clubs', 6)];
  // 7♣ under 6♥ (not a sequence); 6♥ can go onto 7♠, exposing 7♣ for the foundation.
  s.tableau[0] = [card('diamonds', 2, false), card('clubs', 7), card('hearts', 6)];
  s.tableau[1] = [card('diamonds', 3, false), card('spades', 7)];
  assert.ok(hasProductiveMoves(s));
});

test('no more moves: borrowing a foundation card counts only if it opens a real move', () => {
  const spades = Array.from({ length: 10 }, (_, i) => card('spades', i + 1));
  const s = board();
  s.foundations[0] = spades;
  // ♠10 comes down onto ♦J, then ♦9 goes onto it and reveals a card.
  s.tableau[0] = [card('hearts', 13), card('clubs', 12), card('diamonds', 11)];
  s.tableau[1] = [card('clubs', 4, false), card('diamonds', 9)];
  assert.ok(hasProductiveMoves(s));
  // Without the ♦9 there, bringing ♠10 down leads nowhere.
  s.tableau[1] = [card('clubs', 4, false), card('diamonds', 5)];
  assert.ok(!hasProductiveMoves(s));
});
