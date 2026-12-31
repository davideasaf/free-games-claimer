// import { chromium } from 'playwright-chromium';
import { chromium } from 'patchright';
import { authenticator } from 'otplib';
import chalk from 'chalk';
import path from 'path';
import { existsSync, writeFileSync } from 'fs';
import { resolve, jsonDb, datetime, dateFromStr, filenamify, prompt, confirm, notify, html_game_list, handleSIGINT } from './src/util.js';
import { cfg } from './src/config.js';
import { getMobileGames } from './src/epic-games-mobile.js';
import { CHALLENGE_HEADING, challengeMessage, offerEndDate } from './src/epic-challenge.js';

// End date by URL for desktop games; mobile games come from getMobileGames, so theirs may be unknown.
const endDatesByUrl = new Map();

const getGameUrls = async () => {
  // const params = new URLSearchParams({ locale: 'en-US', country: 'US', allowCountries: 'US' });
  // const body = await (await fetch(`https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?${params}`)).json();
  const body = await (await fetch('https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions')).json();
  const now = new Date();
  const slug = ({ catalogNs, offerMappings, productSlug, urlSlug }) =>
    catalogNs?.mappings?.find(m => m.pageType === 'productHome')?.pageSlug ?? catalogNs?.mappings?.[0]?.pageSlug
    ?? offerMappings?.find(m => m.pageType === 'productHome')?.pageSlug ?? offerMappings?.[0]?.pageSlug
    ?? productSlug?.replace(/\/home$/, '')
    ?? urlSlug;
  for (const element of body.data?.Catalog?.searchStore?.elements ?? []) {
    const endDate = offerEndDate(element, now);
    if (endDate) {
      const s = slug(element);
      if (s) endDatesByUrl.set(`https://store.epicgames.com/en-US/p/${s}`, endDate);
    }
  }
  return (body.data?.Catalog?.searchStore?.elements ?? [])
    .filter(e => e.promotions?.promotionalOffers?.some(({ promotionalOffers }) =>
      promotionalOffers?.some(({ startDate, endDate, discountSetting }) =>
        discountSetting?.discountPercentage === 0 && new Date(startDate) <= now && now <= new Date(endDate)
      )
    ))
    .map(slug)
    .filter(Boolean)
    .map(s => `https://store.epicgames.com/en-US/p/${s}`);
};

const screenshot = (...a) => resolve(cfg.dir.screenshots, 'epic-games', ...a);

const STORE_ORIGIN = 'https://store.epicgames.com';
const URL_CLAIM = STORE_ORIGIN + '/en-US/free-games';
const URL_LOGIN = 'https://www.epicgames.com/id/login?lang=en-US&noHostRedirect=true&redirectUrl=' + URL_CLAIM;
const BUY_BUTTON_SELECTOR = 'button[data-testid="purchase-cta-button"], button[class*="_sidebarBuyButton"]';
const CHECKOUT_IFRAME_SELECTOR = '#webPurchaseContainer iframe, iframe[title="Checkout"], iframe[src^="https://store.epicgames.com/checkout"], iframe[src^="/checkout"]';

const isEpicLogin = url => url.origin === 'https://www.epicgames.com' && url.pathname === '/id/login';
const isEpicMfa = url => url.origin === 'https://www.epicgames.com' && url.pathname === '/id/login/mfa';
const isEpicContactReview = url => url.origin === 'https://www.epicgames.com' && url.pathname === '/id/login/review/security-settings';
const isEpicSignInFlow = url => isEpicLogin(url) || isEpicMfa(url) || isEpicContactReview(url);

console.log(datetime(), 'started checking epic-games');

const db = await jsonDb('epic-games.json', {});

if (cfg.time) console.time('startup');

// https://playwright.dev/docs/auth#multi-factor-authentication
const context = await chromium.launchPersistentContext(cfg.dir.browser, {
  // channel: 'chrome', // recommended, but `npx patchright install chrome` clashes with system Chrome - https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs#best-practice----use-chrome-without-fingerprint-injection
  headless: false, // don't use cfg.headless headless here since SHOW=0 will lead to captcha
  viewport: { width: cfg.width, height: cfg.height },
  locale: 'en-US', // ignore OS locale to be sure to have english text for locators
  recordVideo: cfg.record ? { dir: 'data/record/', size: { width: cfg.width, height: cfg.height } } : undefined, // will record a .webm video for each page navigated; without size, video would be scaled down to fit 800x800
  recordHar: cfg.record ? { path: `data/record/eg-${filenamify(datetime())}.har` } : undefined, // will record a HAR file with network requests and responses; can be imported in Chrome devtools
  handleSIGINT: false, // have to handle ourselves and call context.close(), otherwise recordings from above won't be saved
  // https://peter.sh/experiments/chromium-command-line-switches/
  args: [
    '--hide-crash-restore-bubble',
    '--ignore-gpu-blocklist', // required for OpenGL: Disabled -> Enabled & WebGL: Software only -> Hardware accelerated
    '--enable-unsafe-webgpu', // required for WebGPU: Disabled -> Hardware accelerated
  ],
  // The following makes the browser crash in docker with 'Chromium sandboxing failed!':
  // chromiumSandbox: true, // https://github.com/Kaliiiiiiiiii-Vinyzu/patchright/issues/52
});

// console.log(context.browser().browserType()); // browser is null...
if (cfg.debug) console.log(chromium.executablePath());

handleSIGINT(context);

if (!cfg.debug) context.setDefaultTimeout(cfg.timeout);

const page = context.pages().length ? context.pages()[0] : await context.newPage(); // should always exist
// await page.setViewportSize({ width: cfg.width, height: cfg.height }); // TODO workaround for https://github.com/vogler/free-games-claimer/issues/277 until Playwright fixes it

// some debug info about the page (screen dimensions, user agent, platform)
if (cfg.debug) console.debug(await page.evaluate(() => [(({ width, height, availWidth, availHeight }) => ({ width, height, availWidth, availHeight }))(window.screen), navigator.userAgent, navigator.platform, navigator.vendor])); // deconstruct screen needed since `window.screen` prints {}, `window.screen.toString()` '[object Screen]', and can't use some pick function without defining it on `page`
if (cfg.debug_network) {
  // const filter = _ => true;
  const filter = r => r.url().includes('store.epicgames.com');
  page.on('request', request => filter(request) && console.log('>>', request.method(), request.url()));
  page.on('response', response => filter(response) && console.log('<<', response.status(), response.url()));
}

const signIn = async returnUrl => {
  if (cfg.nowait) throw new Error('Epic sign-in is required.');
  if (cfg.novnc_port) console.info(`Open http://localhost:${cfg.novnc_port} to sign in inside the container.`);
  if (!cfg.debug) context.setDefaultTimeout(cfg.login_timeout);
  try {
    const emailField = page.locator('input#email');
    const state = await Promise.any([
      page.waitForURL(returnUrl, { waitUntil: 'domcontentloaded' }).then(() => 'store'),
      page.waitForURL(url => isEpicMfa(url) || isEpicContactReview(url), { waitUntil: 'domcontentloaded' }).then(() => 'account-check'),
      emailField.waitFor({ state: 'visible' }).then(() => 'email'),
    ]);
    if (state === 'store') return;

    if (state === 'email') {
      const email = cfg.eg_email || process.stdin.isTTY && await prompt({ message: 'Enter email' });
      const password = email && (cfg.eg_password || process.stdin.isTTY && await prompt({ type: 'password', message: 'Enter password' }));
      if (!email || !password) {
        console.log('Waiting for Epic sign-in in the browser.');
        await page.waitForURL(returnUrl, { waitUntil: 'domcontentloaded' });
        return;
      }

      if (!isEpicLogin(new URL(page.url()))) throw new Error('Epic sign-in moved away from the credential form.');
      await emailField.fill(email);
      await page.locator('button#continue').click();
      const passwordSubmit = page.locator('button#sign-in');
      await passwordSubmit.waitFor({ state: 'visible' });
      if (!isEpicLogin(new URL(page.url()))) throw new Error('Epic sign-in moved away from the credential form.');
      await page.locator('input#password').fill(password);
      await passwordSubmit.click();
      await page.waitForURL(url => returnUrl(url) || isEpicMfa(url) || isEpicContactReview(url), { waitUntil: 'domcontentloaded' });
    }

    if (isEpicMfa(new URL(page.url()))) {
      const codeInput = page.locator('input[name="code-input-0"]');
      await codeInput.waitFor({ state: 'visible' });
      const emailCode = (/sent to your email|check your email|via email/i).test(await page.locator('body').innerText());
      const otp = !emailCode && cfg.eg_otpkey && authenticator.generate(cfg.eg_otpkey)
        || process.stdin.isTTY && await prompt({ type: 'text', message: 'Enter Epic security code', validate: n => n.toString().length == 6 || 'The code must be 6 digits!' });
      if (otp) {
        await codeInput.pressSequentially(otp.toString());
        await Promise.any([
          page.waitForURL(url => returnUrl(url) || isEpicContactReview(url), { waitUntil: 'domcontentloaded' }),
          page.locator('button#continue').click(),
        ]);
      } else {
        console.log('Waiting for an Epic security code in the browser.');
      }
    }

    if (isEpicContactReview(new URL(page.url()))) {
      console.log('Epic is asking you to review your contact information in the browser.');
    }
    await page.waitForURL(returnUrl, { waitUntil: 'domcontentloaded' });
  } catch (cause) {
    throw new Error('Epic sign-in did not finish. Open the claimer browser to complete any security prompt.', { cause });
  } finally {
    if (!cfg.debug) context.setDefaultTimeout(cfg.timeout);
  }
};


const notify_games = [];
let user;

try {
  await context.addCookies([
    { name: 'OptanonAlertBoxClosed', value: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(), domain: '.epicgames.com', path: '/' }, // Accept cookies to get rid of banner to save space on screen. Set accept time to 5 days ago.
    { name: 'HasAcceptedAgeGates', value: 'USK:9007199254740991,general:18,EPIC SUGGESTED RATING:18', domain: 'store.epicgames.com', path: '/' }, // gets rid of 'To continue, please provide your date of birth', https://github.com/vogler/free-games-claimer/issues/275, USK number doesn't seem to matter, cookie from 'Fallout 3: Game of the Year Edition'
  ]);

  await page.goto(URL_CLAIM, { waitUntil: 'domcontentloaded' }); // 'domcontentloaded' faster than default 'load' https://playwright.dev/docs/api/class-page#page-goto

  if (cfg.time) console.timeEnd('startup');
  if (cfg.time) console.time('login');

  // page.click('button:has-text("Accept All Cookies")').catch(_ => { }); // Not needed anymore since we set the cookie above. Clicking this did not always work since the message was animated in too slowly.
  page.locator('button:has-text("Continue")').click().catch(_ => { }); // already logged in, but need to accept updated "Epic Games Privacy Policy"

  while (await page.locator('egs-navigation').getAttribute('isloggedin') != 'true') {
    console.error('Not signed in anymore. Please login in the browser or here in the terminal.');
    await page.goto(URL_LOGIN, { waitUntil: 'domcontentloaded' });
    await signIn(url => url.origin + url.pathname === URL_CLAIM);
  }
  user = await page.locator('egs-navigation').getAttribute('displayname'); // 'null' if !isloggedin
  console.log(`Signed in as ${user}`);
  db.data[user] ||= {};
  if (cfg.time) console.timeEnd('login');
  if (cfg.time) console.time('claim all games');

  const urls = await getGameUrls();
  if (!urls.length) console.error('Seems like currently there are no free games available in your region...'); // see https://github.com/vogler/free-games-claimer/issues/210#issuecomment-1727420943

  // Free mobile games - https://github.com/vogler/free-games-claimer/issues/474
  // https://egs-platform-service.store.epicgames.com/api/v2/public/discover/home?count=10&country=DE&locale=en&platform=android&start=0&store=EGS
  if (cfg.eg_mobile) {
    console.log('Including mobile games...');
    const mobileGames = await getMobileGames(context);
    urls.push(...mobileGames.map(x => x.url));
  }

  console.log('Free games:', urls);

  for (const url of urls) {
    if (cfg.time) console.time('claim game');
    const game_id = url.split('/').pop();
    let game = db.data[user][game_id]; // undefined for new game, updated below

    // If game already existed in db and the date is more than a week in the past, add current datetime to existed list
    if (game?.time) {
      // Use the last entry in existed array if it exists, otherwise fall back to game.time
      const timeToCheck = game.existed?.slice(-1)[0] ?? game.time;
      const storedDate = dateFromStr(timeToCheck);
      const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      if (storedDate < oneWeekAgo) {
        game.existed ??= [];
        game.existed.push(datetime());
      }
    }
    if (game?.status == 'claimed') {
      console.log('Already claimed, skipping:', url);
      if (cfg.time) console.timeEnd('claim game');
      continue;
    }
    await page.goto(url); // , { waitUntil: 'domcontentloaded' });
    const purchaseBtn = page.locator('button:is([data-testid="purchase-cta-button"], [class*="_sidebarBuyButton_"]):visible')
      .filter({ hasText: /^(Get|In Library|Requires Base Game|Buy Now|Add to Cart|Unavailable)$/i });
    try {
      await purchaseBtn.waitFor({ state: 'visible' });
    } catch (error) {
      throw new Error(`Could not find the Epic purchase button for ${url}: ${error.message.split('\n')[0]}`, { cause: error });
    }
    const btnText = (await purchaseBtn.innerText()).trim().toLowerCase();

    // click Continue if 'This game contains mature content recommended only for ages 18+'
    if (await page.locator('button:has-text("Continue")').count() > 0) {
      console.log('  This game contains mature content recommended only for ages 18+');
      if (await page.locator('[data-testid="AgeSelect"]').count()) {
        console.error('  Got "To continue, please provide your date of birth" - This shouldn\'t happen due to cookie set above. Please report to https://github.com/vogler/free-games-claimer/issues/275');
        await page.locator('#month_toggle').click();
        await page.locator('#month_menu li:has-text("01")').click();
        await page.locator('#day_toggle').click();
        await page.locator('#day_menu li:has-text("01")').click();
        await page.locator('#year_toggle').click();
        await page.locator('#year_menu li:has-text("1987")').click();
      }
      await page.click('button:has-text("Continue")', { delay: 111 });
      await page.waitForTimeout(2000);
    }

    let title;
    let bundle_includes;
    if (await page.locator('span:text-is("About Bundle")').count()) {
      title = (await page.locator(`span:has-text("Buy"):left-of(${BUY_BUTTON_SELECTOR})`).first().innerText()).replace('Buy ', '');
      // h1 first didn't exist for bundles but now it does... However h1 would e.g. be 'Fallout® Classic Collection' instead of 'Fallout Classic Collection'
      try {
        bundle_includes = await Promise.all((await page.locator('.product-card-top-row h5').all()).map(b => b.innerText()));
      } catch (e) {
        console.error('Failed to get "Bundle Includes":', e);
      }
    } else {
      title = await page.locator('h1').first().innerText();
    }
    game = db.data[user][game_id] ??= { title, time: datetime(), url: page.url() }; // this will be set on the initial run only!

    console.log('Current free game:', chalk.blue(title));
    if (bundle_includes) console.log('  This bundle includes:', bundle_includes);
    const notify_game = { title, url, status: 'failed' };
    notify_games.push(notify_game); // status is updated below

    if (btnText == 'in library') {
      console.log('  Already in library! Nothing to claim.');
      if (!game) await notify(`Game already in library: ${url}`);
      notify_game.status = 'existed';
      game.status ??= 'existed'; // does not overwrite claimed or failed
      if (game.status.startsWith('failed')) game.status = 'manual'; // was failed but now it's claimed
    } else if (btnText == 'requires base game') {
      console.log('  Requires base game! Nothing to claim.');
      notify_game.status = 'requires base game';
      game.status ??= 'failed:requires-base-game';
      // TODO claim base game if it is free
      const baseUrl = 'https://store.epicgames.com' + await page.locator('a:has-text("Overview")').getAttribute('href');
      console.log('  Base game:', baseUrl);
      // await page.click('a:has-text("Overview")');
      // TODO handle this via function call for base game above since this will never terminate if DRYRUN=1
      urls.push(baseUrl); // add base game to the list of games to claim
      urls.push(url); // add add-on itself again
    } else if (btnText == 'get') {
      console.log('  Not in library yet! Click', btnText);
      const modernProductPage = await purchaseBtn.getAttribute('data-testid') !== 'purchase-cta-button';
      const checkout = page.locator(CHECKOUT_IFRAME_SELECTOR);
      const productPath = new URL(page.url()).pathname;
      await purchaseBtn.click({ delay: 11 }); // Epic sometimes ignores an immediate click (upstream #75).

      if (modernProductPage) {
        const state = await Promise.any([
          checkout.waitFor({ state: 'visible' }).then(() => 'checkout'),
          page.waitForURL(isEpicSignInFlow, { waitUntil: 'domcontentloaded' }).then(() => 'sign-in'),
          // Some free games (seen with the mobile offer Horn, 2026-12) are added to the library directly by "Get", without a checkout iframe.
          purchaseBtn.filter({ hasText: /^In Library$/i }).waitFor({ state: 'visible' }).then(() => 'claimed'),
          // Security check ("One more step"): detect only, never solve, click, bypass or avoid it.
          Promise.any([
            page.getByText(CHALLENGE_HEADING).first().waitFor({ state: 'visible' }).then(() => 'challenge'),
            ...page.frames().map(frame => frame.getByText(CHALLENGE_HEADING).first().waitFor({ state: 'visible' }).then(() => 'challenge')),
          ]),
        ]);
        if (state === 'claimed') {
          game.status = notify_game.status = 'claimed';
          game.time = datetime(); // claimed time overwrites failed/dryrun time
          console.log('  Claimed successfully! (added to library without checkout)');
          const p = screenshot(`${game_id}.png`);
          if (!existsSync(p)) await page.screenshot({ path: p, fullPage: false });
          if (cfg.time) console.timeEnd('claim game');
          continue;
        }
        if (state === 'challenge') {
          game.status = notify_game.status = 'failed:challenge';
          const message = challengeMessage({ title, url, endDate: endDatesByUrl.get(url) });
          console.error(message);
          await notify(message);
          process.exitCode ||= 1;
          if (cfg.time) console.timeEnd('claim game');
          continue;
        }
        if (state === 'sign-in') {
          console.log('  Epic requires sign-in on the new storefront.');
          await signIn(url => url.origin === STORE_ORIGIN && url.pathname === productPath);
          if (!await checkout.isVisible()) {
            await purchaseBtn.click({ delay: 11 });
          }
        }
      }

      // click Continue if 'Device not supported. This product is not compatible with your current device.' - avoided by Windows userAgent?
      page.click('button:has-text("Continue")').catch(_ => { }); // needed since change from Chromium to Firefox?

      // click 'Yes, buy now' if 'This edition contains something you already have. Still interested?'
      page.click('button:has-text("Yes, buy now")').catch(_ => { });

      // Accept End User License Agreement (only needed once)
      page.locator(':has-text("end user license agreement")').waitFor().then(async () => {
        console.log('  Accept End User License Agreement (only needed once)');
        console.log(page.innerHTML);
        console.log('Please report the HTML above here: https://github.com/vogler/free-games-claimer/issues/371');
        await page.locator('input#agree').check(); // TODO Bundle: got stuck here; likely unrelated to bundle and locator just changed: https://github.com/vogler/free-games-claimer/issues/371
        await page.locator('button:has-text("Accept")').click();
      }).catch(_ => { });

      // it then creates an iframe for the purchase
      await checkout.waitFor({ state: 'visible' });
      const iframe = checkout.contentFrame();
      // skip game if unavailable in region, https://github.com/vogler/free-games-claimer/issues/46 TODO check games for account's region
      if (await iframe.locator(':has-text("unavailable in your region")').count() > 0) {
        console.error('  This product is unavailable in your region!');
        game.status = notify_game.status = 'unavailable-in-region';
        if (cfg.time) console.timeEnd('claim game');
        continue;
      }

      iframe.locator('.payment-pin-code').waitFor().then(async () => {
        if (!cfg.eg_parentalpin) {
          console.error('  EG_PARENTALPIN not set. Need to enter Parental Control PIN manually.');
          notify('epic-games: EG_PARENTALPIN not set. Need to enter Parental Control PIN manually.');
        }
        await iframe.locator('input.payment-pin-code__input').first().pressSequentially(cfg.eg_parentalpin);
        await iframe.locator('button:has-text("Continue")').click({ delay: 11 });
      }).catch(_ => { });

      if (cfg.debug) await page.pause();
      if (cfg.dryrun) {
        console.log('  DRYRUN=1 -> Skip order!');
        notify_game.status = 'skipped';
        if (cfg.time) console.timeEnd('claim game');
        continue;
      }
      if (cfg.interactive && !await confirm()) {
        if (cfg.time) console.timeEnd('claim game');
        continue;
      }

      // Playwright clicked before button was ready to handle event, https://github.com/vogler/free-games-claimer/issues/84#issuecomment-1474346591
      const addToLibrary = iframe.getByRole('button', { name: 'Add to library', exact: true });
      if (modernProductPage) {
        const zeroPrice = iframe.getByText(/^(?:Free|\p{Sc}\s*0(?:[.,]0+)?|0(?:[.,]0+)?\s*\p{Sc})$/iu).first();
        await zeroPrice.waitFor({ state: 'visible' });
      }
      await addToLibrary.click({ delay: 11 });

      // I Agree button is only shown for EU accounts! https://github.com/vogler/free-games-claimer/pull/7#issuecomment-1038964872
      const btnAgree = iframe.locator('button:has-text("I Accept")');
      btnAgree.waitFor().then(() => btnAgree.click()).catch(_ => { }); // EU: wait for and click 'I Agree'
      try {
        // context.setDefaultTimeout(100 * 1000); // give time to solve captcha, iframe goes blank after 60s?
        const captcha = iframe.locator('#h_captcha_challenge_checkout_free_prod iframe');
        captcha.waitFor().then(async () => { // don't await, since element may not be shown
          // console.info('  Got hcaptcha challenge! NopeCHA extension will likely solve it.')
          console.error('  Got hcaptcha challenge! Lost trust due to too many login attempts? You can solve the captcha in the browser or get a new IP address.');
          // await notify(`epic-games: got captcha challenge right before claim of <a href="${url}">${title}</a>. Use VNC to solve it manually.`); // TODO not all apprise services understand HTML: https://github.com/vogler/free-games-claimer/pull/417
          await notify(`epic-games: got captcha challenge for.\nGame link: ${url}`);
          // TODO could even create purchase URL, see https://github.com/vogler/free-games-claimer/pull/130
          // await page.waitForTimeout(2000);
          // const p = path.resolve(cfg.dir.screenshots, 'epic-games', 'captcha', `${filenamify(datetime())}.png`);
          // await captcha.screenshot({ path: p });
          // console.info('  Saved a screenshot of hcaptcha challenge to', p);
          // console.error('  Got hcaptcha challenge. To avoid it, get a link from https://www.hcaptcha.com/accessibility'); // TODO save this link in config and visit it daily to set accessibility cookie to avoid captcha challenge?
        }).catch(_ => { }); // may time out if not shown
        iframe.locator('.payment__errors:has-text("Failed to challenge captcha, please try again later.")').waitFor().then(async () => {
          console.error('  Failed to challenge captcha, please try again later.');
          await notify('epic-games: failed to challenge captcha. Please check.');
        }).catch(_ => { });
        const confirmationLabels = [/^It's all yours$/, /^Download the Epic Games Launcher to play$/, /^Is Epic Games Launcher installed[?]$/, /^Thank you/];
        const confirmed = confirmationLabels.flatMap(label => [
          page.getByText(label).first().waitFor({ state: 'visible' }),
          iframe.getByText(label).first().waitFor({ state: 'visible' }),
        ]);
        confirmed.push(page.locator('#launcher-onboard-install-prompt-title').waitFor({ state: 'attached' }));
        confirmed.push(page.getByRole('button', { name: 'Yes, it\'s installed' }).waitFor({ state: 'attached' }));
        confirmed.push(purchaseBtn.filter({ hasText: /^In Library$/i }).waitFor({ state: 'visible' }));
        await Promise.any(confirmed);
        game.status = 'claimed';
        game.time = datetime(); // claimed time overwrites failed/dryrun time
        console.log('  Claimed successfully!');
        // context.setDefaultTimeout(cfg.timeout);
      } catch (e) {
        console.log(e);
        // console.error('  Failed to claim! Try again if NopeCHA timed out. Click the extension to see if you ran out of credits (refill after 24h). To avoid captchas try to get a new IP or set a cookie from https://www.hcaptcha.com/accessibility');
        console.error('  Epic did not confirm the claim.');
        process.exitCode ||= 1;
        const p = screenshot('failed', `${game_id}_${filenamify(datetime())}.png`);
        await page.screenshot({ path: p, fullPage: true });
        game.status = 'failed';
      }
      notify_game.status = game.status; // claimed or failed

      const p = screenshot(`${game_id}.png`);
      if (!existsSync(p)) await page.screenshot({ path: p, fullPage: false }); // fullPage is quite long...
    } else {
      console.error(`  Expected a free claim for ${url}, but Epic showed "${btnText}".`);
      process.exitCode = 1;
    }
    if (cfg.time) console.timeEnd('claim game');
  }
} catch (error) {
  process.exitCode ||= 1;
  console.error('--- Exception:');
  console.error(error); // .toString()?
  if (process.exitCode != 130) { // keep evidence of where the page was when the run failed
    const p = screenshot('failed', `exception_${filenamify(datetime())}.png`);
    await page.screenshot({ path: p, fullPage: true }).then(() => console.error('Screenshot:', p)).catch(_ => { });
  }
  if (error.message && process.exitCode != 130) notify(`epic-games failed: ${error.message.split('\n')[0]}`);
} finally {
  if (cfg.time) console.timeEnd('claim all games');
  await db.write(); // write out json db
  if (notify_games.filter(g => g.status == 'claimed' || g.status == 'failed').length) { // don't notify if all have status 'existed', 'manual', 'requires base game', 'unavailable-in-region', 'skipped', or 'failed:challenge' (already notified individually above)
    notify(`epic-games (${user}):<br>${html_game_list(notify_games)}`);
  }
}
if (cfg.debug) writeFileSync(path.resolve(cfg.dir.browser, 'cookies.json'), JSON.stringify(await context.cookies()));
if (page.video()) console.log('Recorded video:', await page.video().path());
await context.close();
