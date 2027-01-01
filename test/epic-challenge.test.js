import assert from 'node:assert/strict';
import test from 'node:test';

import { CHALLENGE_HEADING, challengeMessage, offerEndDate, waitForChallenge } from '../src/epic-challenge.js';

const offer = (startDate, endDate, discountPercentage) => ({
  promotions: {
    promotionalOffers: [
      {
        promotionalOffers: [
          { startDate, endDate, discountSetting: { discountPercentage } },
        ],
      },
    ],
  },
});

test('offerEndDate returns the end date of an active free offer', () => {
  const element = offer('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 0);
  assert.equal(offerEndDate(element, new Date('2026-01-01T12:00:00.000Z')), '2026-01-02T00:00:00.000Z');
});

test('offerEndDate returns null for an expired free offer', () => {
  const element = offer('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 0);
  assert.equal(offerEndDate(element, new Date('2026-01-03T00:00:00.000Z')), null);
});

test('offerEndDate returns null for an upcoming free offer', () => {
  const element = offer('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 0);
  assert.equal(offerEndDate(element, new Date('2025-12-31T00:00:00.000Z')), null);
});

test('offerEndDate returns null for a paid discount', () => {
  const element = offer('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 50);
  assert.equal(offerEndDate(element, new Date('2026-01-01T12:00:00.000Z')), null);
});

test('offerEndDate returns null when promotions is null', () => {
  assert.equal(offerEndDate({ promotions: null }, new Date('2026-01-01T12:00:00.000Z')), null);
});

test('challengeMessage includes the title, link and end date in UTC', () => {
  const message = challengeMessage({
    title: 'Example Game',
    url: 'https://store.epicgames.com/en-US/p/example',
    endDate: '2026-01-02T00:00:00.000+01:00',
  });
  assert.match(message, /Example Game/);
  assert.match(message, /https:\/\/store\.epicgames\.com\/en-US\/p\/example/);
  assert.match(message, /ends 2026-01-01 23:00 UTC$/);
});

test('challengeMessage says the end date is unknown without an end date', () => {
  const message = challengeMessage({ title: 'Example Game', url: 'https://store.epicgames.com/en-US/p/example' });
  assert.match(message, /Example Game/);
  assert.match(message, /https:\/\/store\.epicgames\.com\/en-US\/p\/example/);
  assert.match(message, /unknown/i);
});

test('CHALLENGE_HEADING matches the whole heading, case-insensitively and trimmed', () => {
  assert.match('One more step', CHALLENGE_HEADING);
  assert.match('  ONE MORE STEP  ', CHALLENGE_HEADING);
  assert.doesNotMatch('One more step please', CHALLENGE_HEADING);
  assert.doesNotMatch('One more step.', CHALLENGE_HEADING);
  assert.doesNotMatch('Please, one more step', CHALLENGE_HEADING);
});

const frame = visible => ({ getByText: () => ({ first: () => ({ isVisible: async () => visible }) }) });

test('waitForChallenge sees a frame that is added after it starts', async () => {
  const frames = [frame(false)];
  setTimeout(() => frames.push(frame(true)), 30);
  assert.equal(await waitForChallenge({ frames: () => frames }, { timeout: 2000, persist: 20, interval: 5 }), 'challenge');
});

test('waitForChallenge survives a detached frame', async () => {
  const detached = { getByText: () => ({ first: () => ({ isVisible: () => Promise.reject(new Error('detached')) }) }) };
  assert.equal(await waitForChallenge({ frames: () => [detached, frame(true)] }, { timeout: 200, persist: 20, interval: 5 }), 'challenge');
});

test('waitForChallenge rejects on timeout and when aborted', async () => {
  const page = { frames: () => [frame(false)] };
  await assert.rejects(waitForChallenge(page, { timeout: 20, persist: 0, interval: 5 }));
  await assert.rejects(waitForChallenge(page, { timeout: 60000, interval: 5, signal: AbortSignal.abort() }));
});

test('waitForChallenge ignores a check that clears by itself', async () => {
  let visible = true;
  setTimeout(() => visible = false, 30);
  await assert.rejects(waitForChallenge({ frames: () => [frame(visible)] }, { timeout: 300, persist: 150, interval: 5 }));
});
