// Detection helpers for Epic's security check ("One more step").
// No browser launch and no side effects on import.

export const CHALLENGE_HEADING = /^\s*One more step\s*$/i;

export const offerEndDate = (element, now = new Date()) => {
  const nowDate = now instanceof Date ? now : new Date(now);
  for (const group of element?.promotions?.promotionalOffers ?? []) {
    for (const offer of group?.promotionalOffers ?? []) {
      if (offer?.discountSetting?.discountPercentage !== 0) continue;
      const start = new Date(offer.startDate);
      const end = new Date(offer.endDate);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
      if (start <= nowDate && nowDate <= end) return offer.endDate;
    }
  }
  return null;
};

export const challengeMessage = ({ title, url, endDate }) => {
  const ends = endDate ? new Date(endDate) : null;
  const endPart = ends && !Number.isNaN(ends.getTime())
    ? `offer ends ${ends.toISOString().slice(0, 16).replace('T', ' ')} UTC`
    : 'offer end date unknown';
  return `Epic security check: claim ${title} by hand: ${url} - ${endPart}`;
};

const showsChallenge = async page => {
  for (const frame of page.frames()) {
    // a frame can detach while we look at it
    if (await frame.getByText(CHALLENGE_HEADING).first().isVisible().catch(() => false)) return true;
  }
  return false;
};

// Resolves once the check has stayed visible for `persist` ms, so one that clears by itself does not end the claim.
// Reads the live frame list on every round, since Epic can add the check in an iframe seconds after "Get".
// Only detects the check. Rejects on timeout or when the signal is aborted.
export const waitForChallenge = async (page, { timeout, persist = 30000, interval = 500, signal }) => {
  const deadline = Date.now() + timeout;
  let since = null;
  while (!signal?.aborted && Date.now() < deadline) {
    since = await showsChallenge(page) ? since ?? Date.now() : null;
    if (since !== null && Date.now() - since >= persist) return 'challenge';
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error('No lasting security check shown');
};
