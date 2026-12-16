// npm run demo:check: walks through a running demo in a real browser.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const root = process.env.DEMO_URL || 'http://localhost:3030';
const shots = process.argv.includes('--screenshots');
const browser = await chromium.launch(process.env.NOTA_TEST_CHROME ? { executablePath: process.env.NOTA_TEST_CHROME } : { channel: 'chrome' });
let page;
try {
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'bg-BG' })).newPage();
  page.setDefaultTimeout(30000);
  const expectLong = expect.configure({ timeout: 30000 });
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  page.on('response', r => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  const shot = name => shots ? page.screenshot({ path: `docs/screenshots/${name}.png` }) : undefined;
  const button = name => page.getByRole('button', { name, exact: true });
  const scan = async (code, name) => {
    await page.getByRole('textbox', { name: 'Баркод', exact: true }).fill(code); await page.keyboard.press('Enter');
    await expectLong(page.getByRole('table').getByText(name)).toBeVisible();
  };
  const pay = async (finish, previous = 'none') => {
    await page.getByRole('button', { name: /Плащане/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Плащане' });
    await expectLong(dialog.getByRole('button', { name: 'В брой' })).toBeEnabled();
    await finish(dialog);
    await dialog.getByRole('button', { name: 'Потвърди сумите' }).click();
    const done = page.getByRole('status').filter({ hasText: /SINV-/ }).filter({ hasNotText: previous });
    await expectLong(done).toBeVisible();
    return /SINV-\d{4}-\d{5}/.exec(await done.innerText())[0];
  };
  const signIn = async password => { await page.locator('#password').fill(password); await page.getByRole('dialog').getByRole('button', { name: 'Вход', exact: true }).click(); };

  await page.goto(root); await page.waitForLoadState('networkidle');
  await button('Друг потребител').click();
  await page.getByLabel('Потребителско име или имейл').fill('demo@example.com');
  await signIn('wrong'); await expectLong(page.getByText(/Невалидно потребителско име или парола/)).toBeVisible();
  await signIn('demo');
  await page.getByRole('button', { name: /Каса 1/ }).click();
  await page.getByRole('button', { name: /^100/ }).click(); await page.getByRole('checkbox').check(); await shot('open-shift');
  await button('Отвори смяна').click(); await page.waitForURL(/\/pos$/);

  await scan('2000000010014', 'Кафе на зърна'); await scan('2000000010014', 'Кафе на зърна');
  await scan('2000000020020', 'Зелен чай'); await scan('2000000040028', 'Шоколад');
  await shot('register');
  const cashSale = await pay(async dialog => { await dialog.getByRole('textbox').first().fill('60'); await shot('payment'); });
  await scan('2000000030012', 'Минерална вода');
  const cardSale = await pay(async dialog => {
    await dialog.getByRole('button', { name: 'С карта' }).or(dialog.getByRole('button', { name: 'Карта' })).first().click();
    await dialog.getByRole('textbox').last().fill(`${new Date().toISOString().slice(0, 10)}/100000000001`);
  }, cashSale);
  assert.notEqual(cashSale, cardSale);
  await button('История на продажбите').click();
  await expectLong(page.getByRole('dialog').getByText(cashSale)).toBeVisible(); await shot('history');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /Мария Демо/ }).first().click(); await page.getByRole('button', { name: 'Затвори смяната' }).first().click();
  const closing = page.getByRole('dialog');
  await expectLong(closing.locator('.sc-payment')).toHaveCount(2);
  await closing.locator('input[data-mode=Cash]').fill('100'); await closing.locator('input[data-mode=Card]').fill('0');
  await closing.getByRole('checkbox').last().check(); await shot('close-shift');
  await closing.locator('.sc-submit').click(); await page.waitForURL(root + '/'); await expectLong(page.getByText('Мария Демо')).toBeVisible();
  assert.deepEqual(problems, []);
  console.log(`PASS: login, opening a shift, barcode scans, cash (${cashSale}) and card (${cardSale}) sales, history and closing the shift.`);
} catch (error) { await page?.screenshot({ path: 'demo-check-failure.png' }); throw error; } finally { await browser.close(); }
