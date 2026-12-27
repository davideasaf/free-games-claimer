import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test, { after, before } from 'node:test';

import { chromium } from 'patchright';
import { blockPasskeyWindow, openPasswordStep } from '../src/prime-login.js';

const EMAIL = 'Player.One+games@example.com';
const chooser = (accounts, next = '/password') => `<h1>Switch accounts</h1><a href="/signed-out">Sign out</a>
  ${accounts.map(a => `<a href="${a === EMAIL.toLowerCase() ? next : '/wrong'}"><div>Name</div><div> ${a} </div></a>`).join('')}
  <a href="/email"><div>Add account</div></a>`;
const pages = {
  '/email': '<form action="/password"><input id="ap_email"><input id="ap_password" type="password" style="display:none"><input id="continue" type="submit"></form>',
  '/password': '<input id="ap_password" type="password">',
  '/slow-password': '<script>setTimeout(() => { document.body.innerHTML = \'<input id="ap_password" type="password">\'; }, 300)</script>',
  '/chooser': chooser(['other@example.com', EMAIL.toLowerCase()]),
  '/chooser-lookalike': chooser([`x${EMAIL.toLowerCase()}`, EMAIL.toLowerCase()]),
  '/chooser-unknown': chooser(['other@example.com']),
  '/chooser-signed-in': chooser([EMAIL.toLowerCase()], '/home?signedIn=true'),
  '/chooser-mfa': chooser([EMAIL.toLowerCase()], '/ap/mfa?x=1'),
  '/home': 'home',
  '/ap/mfa': '<input name="otpCode">',
  '/wrong': 'wrong account',
  // Asks for a passkey by itself, like Amazon's password page.
  '/passkey': `<input id="ap_password" type="password"><button id="signInSubmit" onclick="document.title = 'clicked'">Sign in</button>
    <script>navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: 'localhost' } }).catch(() => {});</script>`,
};

let server, base, browser, unavailable;
before(async () => {
  server = createServer((req, res) => {
    const body = pages[new URL(req.url, 'http://x').pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? '');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  base = `http://localhost:${server.address().port}`; // passkeys need a host name
  // Use the browser patchright installed, else the system's Chrome.
  const headless = !process.env.DISPLAY; // Chrome only opens its passkey window when it is headed, e.g. in the Docker image
  browser = await chromium.launch({ headless }).catch(() => chromium.launch({ headless, channel: 'chrome' })).catch(e => {
    unavailable = `no browser: ${e.message.split('\n')[0]}`;
  });
});
after(async () => {
  await browser?.close();
  server.close();
});

const cases = [
  ['/email', 'password', '/password', 'fills in the email first'],
  ['/password', 'password', '/password', 'goes on when only the password is asked for'],
  ['/slow-password', 'password', '/slow-password', 'waits for a page that draws late'],
  ['/chooser', 'password', '/password', 'picks the configured account in the chooser, ignoring case'],
  ['/chooser-lookalike', 'password', '/password', 'does not pick an address that only contains the configured one'],
  ['/chooser-unknown', 'password', '/password', 'adds the account when the chooser does not list it'],
  ['/chooser-signed-in', 'signed-in', '/home', 'sees that picking the account was enough'],
  ['/chooser-mfa', 'mfa', '/ap/mfa', 'sees that Amazon only wants a code'],
];
for (const [start, step, end, name] of cases) {
  test(`Prime login ${name}`, async t => {
    if (unavailable) return t.skip(unavailable);
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(base + start);
    assert.equal(await openPasswordStep(page, EMAIL, `${base}/home?signedIn=true`), step);
    assert.equal(new URL(page.url()).pathname, end);
    await page.close();
  });
}

const clickBehindPasskey = async page => {
  await page.goto(`${base}/passkey`);
  await page.waitForTimeout(1500); // the window is not in the page, so there is nothing to wait for
  await page.click('#signInSubmit');
  await page.waitForTimeout(300);
  return await page.title() === 'clicked';
};
test('Prime login can click while Amazon asks for a passkey', async t => {
  if (unavailable) return t.skip(unavailable);
  const page = await browser.newPage();
  await blockPasskeyWindow(page);
  assert.equal(await clickBehindPasskey(page), true);
  await page.close();
});
test('Prime login still needs to block the passkey window', async t => {
  if (unavailable) return t.skip(unavailable);
  if (!process.env.DISPLAY) return t.skip('needs a display');
  const page = await browser.newPage();
  assert.equal(await clickBehindPasskey(page), false);
  await page.close();
});

test('Prime login fails when no known page shows up', async t => {
  if (unavailable) return t.skip(unavailable);
  const page = await browser.newPage();
  page.setDefaultTimeout(500);
  await page.goto(`${base}/wrong`);
  await assert.rejects(openPasswordStep(page, EMAIL, `${base}/home?signedIn=true`), /Amazon sign-in/);
  await page.close();
});
