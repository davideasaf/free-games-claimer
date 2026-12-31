// Detection helpers for Epic's security check ("One more step").
// Pure functions only: no browser launch, no side effects on import.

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
    ? `offer ends ${ends.toISOString()} UTC`
    : 'offer end date unknown';
  return `Epic security check: claim ${title} by hand: ${url} - ${endPart}`;
};
