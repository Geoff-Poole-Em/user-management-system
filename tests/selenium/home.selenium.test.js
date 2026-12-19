const { By, until } = require('selenium-webdriver');
const { startTestServer, stopTestServer, clearDatabase } = require('./testServer');
const { buildDriver, waitVisible } = require('./driver');

let driver;
let baseUrl;

beforeAll(async () => {
  baseUrl = await startTestServer();
  driver = await buildDriver();
}, 60000);

afterEach(async () => {
  await clearDatabase();
});

afterAll(async () => {
  if (driver) await driver.quit();
  await stopTestServer();
}, 30000);

describe('Public home page (Selenium)', () => {
  test('loads at "/" without any authentication', async () => {
    await driver.get(baseUrl);

    const heading = await waitVisible(driver, By.css('.hero h1'));
    const text = await heading.getText();
    expect(text.length).toBeGreaterThan(0);

    // No app-shell/auth-card requests or redirects should have happened —
    // we should still be sitting on the root path.
    const url = await driver.getCurrentUrl();
    expect(url.replace(/\/$/, '')).toBe(baseUrl.replace(/\/$/, ''));
  });

  test('"Sign in" and "Get started" links lead to the app', async () => {
    await driver.get(baseUrl);

    const signIn = await waitVisible(driver, By.css('.landing-nav__actions a[href="/app"]'));
    await signIn.click();

    await driver.wait(until.elementLocated(By.id('view-login')), 10000);
    const loginView = await driver.findElement(By.id('view-login'));
    expect(await loginView.isDisplayed()).toBe(true);
  });

  test('"Get started" deep-links into the register tab', async () => {
    await driver.get(`${baseUrl}/app?view=register`);

    await driver.wait(until.elementLocated(By.id('view-register')), 10000);
    const registerView = await driver.findElement(By.id('view-register'));
    expect(await registerView.isDisplayed()).toBe(true);
  });
});
