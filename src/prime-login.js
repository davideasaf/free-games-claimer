import { PRIME_LOGIN_SELECTORS } from './storefront-selectors.js';

const visible = (page, selector) => page.locator(selector).waitFor({ state: 'visible' });

// Resolves to the name of the first step that shows up.
const firstOf = steps => Promise.any(Object.entries(steps).map(([name, shown]) => shown.then(() => name)))
  .catch(() => {
    throw new Error('Amazon sign-in: none of the known pages showed up.');
  });

const afterAccount = (page, signedInUrl) => ({
  password: visible(page, PRIME_LOGIN_SELECTORS.password),
  mfa: page.waitForURL('**/ap/mfa**'),
  'signed-in': page.waitForURL(signedInUrl),
});

/**
 * Keeps Chrome's own passkey window closed. Amazon asks for a passkey by itself, and the "No passkeys available" window
 * then swallows every click on the page. It is not part of the page, so locators neither see it nor fail.
 * Call this before opening the sign-in page. It lasts as long as the page.
 */
export const blockPasskeyWindow = async page => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false }); // answers from an empty virtual authenticator list instead
};

/**
 * Gets from whatever Amazon shows first (email, remembered accounts or password) to the step after choosing the account.
 * @returns {Promise<'password' | 'mfa' | 'signed-in'>} what Amazon wants next
 */
export const openPasswordStep = async (page, email, signedInUrl) => {
  const chooser = page.getByText(PRIME_LOGIN_SELECTORS.chooserTitle);
  let step = await firstOf({
    email: visible(page, PRIME_LOGIN_SELECTORS.email),
    chooser: chooser.waitFor({ state: 'visible' }),
    ...afterAccount(page, signedInUrl),
  });
  if (step === 'chooser') {
    // Match the whole address, so that a longer one containing it is not picked.
    const address = new RegExp(`^\\s*${email.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
    const account = page.getByText(address);
    if (await account.count()) { // not first().isVisible(), which throws in patchright when nothing matches
      await account.first().click();
      return firstOf(afterAccount(page, signedInUrl));
    }
    await page.getByText(PRIME_LOGIN_SELECTORS.addAccount).click();
    step = await firstOf({ email: visible(page, PRIME_LOGIN_SELECTORS.email) });
  }
  if (step === 'email') {
    await page.locator(PRIME_LOGIN_SELECTORS.email).fill(email);
    await page.locator(PRIME_LOGIN_SELECTORS.emailSubmit).click();
    return firstOf(afterAccount(page, signedInUrl));
  }
  return step;
};
