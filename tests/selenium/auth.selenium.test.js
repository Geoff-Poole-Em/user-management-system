const { By, until } = require('selenium-webdriver');
const { startTestServer, stopTestServer, clearDatabase, getBaseUrl } = require('./testServer');
const { buildDriver, waitVisible, fillField } = require('./driver');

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

describe('Registration and login (Selenium)', () => {
  test('a visitor can register a new account and land on their profile', async () => {
    await driver.get(`${baseUrl}/app`);

    // Switch from the default "Sign in" tab to "Create account".
    await (await waitVisible(driver, By.css('[data-goto="register"]'))).click();

    await fillField(driver, 'name', 'Selenium Tester');
    await fillField(driver, 'email', 'selenium-register@example.com');
    await fillField(driver, 'password', 'Password123!');

    await driver.findElement(By.css('#form-register button[type="submit"]')).click();

    // A successful register lands on the app shell, showing the user's name.
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);
    const nameText = await driver.findElement(By.id('topbar-name')).getText();
    expect(nameText).toBe('Selenium Tester');

    const title = await driver.findElement(By.id('topbar-title')).getText();
    expect(title).toBe('My profile');
  });

  test('rejects registration with a mismatched/short password and stays on the form', async () => {
    await driver.get(`${baseUrl}/app`);
    await (await waitVisible(driver, By.css('[data-goto="register"]'))).click();

    await fillField(driver, 'name', 'Short Password');
    await fillField(driver, 'email', 'shortpass@example.com');
    await fillField(driver, 'password', '123');

    await driver.findElement(By.css('#form-register button[type="submit"]')).click();

    // Browser-native minlength validation should block submission entirely,
    // so we should still be looking at the register form.
    const registerView = await driver.findElement(By.id('view-register'));
    expect(await registerView.isDisplayed()).toBe(true);
  });

  test('a registered user can sign out and log back in', async () => {
    // Register first.
    await driver.get(`${baseUrl}/app`);
    await (await waitVisible(driver, By.css('[data-goto="register"]'))).click();
    await fillField(driver, 'name', 'Login Roundtrip');
    await fillField(driver, 'email', 'roundtrip@example.com');
    await fillField(driver, 'password', 'Password123!');
    await driver.findElement(By.css('#form-register button[type="submit"]')).click();
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);

    // Sign out.
    await driver.findElement(By.id('btn-logout-all')).click();
    await driver.wait(until.elementLocated(By.id('view-login')), 10000);

    // Log back in with the same credentials.
    await fillField(driver, 'email', 'roundtrip@example.com');
    await fillField(driver, 'password', 'Password123!');
    await driver.findElement(By.css('#form-login button[type="submit"]')).click();

    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);
    const nameText = await driver.findElement(By.id('topbar-name')).getText();
    expect(nameText).toBe('Login Roundtrip');
  });

  test('shows an error message for an incorrect password', async () => {
    // Register first so the account exists.
    await driver.get(`${baseUrl}/app`);
    await (await waitVisible(driver, By.css('[data-goto="register"]'))).click();
    await fillField(driver, 'name', 'Wrong Password');
    await fillField(driver, 'email', 'wrongpass@example.com');
    await fillField(driver, 'password', 'Password123!');
    await driver.findElement(By.css('#form-register button[type="submit"]')).click();
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);

    await driver.findElement(By.id('btn-logout-all')).click();
    await driver.wait(until.elementLocated(By.id('view-login')), 10000);

    await fillField(driver, 'email', 'wrongpass@example.com');
    await fillField(driver, 'password', 'definitely-wrong');
    await driver.findElement(By.css('#form-login button[type="submit"]')).click();

    const errorEl = await waitVisible(driver, By.id('login-error'));
    const errorText = await errorEl.getText();
    expect(errorText.length).toBeGreaterThan(0);
  });
});
