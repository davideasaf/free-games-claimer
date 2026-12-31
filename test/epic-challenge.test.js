import assert from 'node:assert/strict';
import test from 'node:test';

import { CHALLENGE_HEADING, challengeMessage, offerEndDate } from '../src/epic-challenge.js';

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
  assert.match(message, /2026-01-01T23:00:00\.000Z/);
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
