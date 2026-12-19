const { By, until } = require('selenium-webdriver');
const { startTestServer, stopTestServer, clearDatabase } = require('./testServer');
const { buildDriver, waitVisible, fillField } = require('./driver');
const User = require('../../models/User');

let driver;
let baseUrl;

const ADMIN_EMAIL = 'admin@example.com';
const ADMIN_PASSWORD = 'Password123!';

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

// Logs the admin in through the real UI, landing on the Users tab.
async function loginAsAdminAndOpenUsers() {
  await User.create({
    name: 'Site Admin',
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    role: 'admin',
    isEmailVerified: true
  });

  await driver.get(`${baseUrl}/app`);
  await fillField(driver, 'email', ADMIN_EMAIL);
  await fillField(driver, 'password', ADMIN_PASSWORD);
  await driver.findElement(By.css('#form-login button[type="submit"]')).click();
  await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);

  const usersNav = await waitVisible(driver, By.id('nav-users'));
  await usersNav.click();
  await driver.wait(until.elementLocated(By.id('users-table-body')), 10000);
}

describe('Admin user management (Selenium)', () => {
  test('the Users nav item is hidden for a regular user', async () => {
    await driver.get(`${baseUrl}/app`);
    await (await waitVisible(driver, By.css('[data-goto="register"]'))).click();
    await fillField(driver, 'name', 'Regular Person');
    await fillField(driver, 'email', 'regular@example.com');
    await fillField(driver, 'password', 'Password123!');
    await driver.findElement(By.css('#form-register button[type="submit"]')).click();
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);

    const usersNav = await driver.findElement(By.id('nav-users'));
    expect(await usersNav.isDisplayed()).toBe(false);
  });

  test('an admin can create a new user with a chosen role', async () => {
    await loginAsAdminAndOpenUsers();

    await driver.findElement(By.id('btn-open-create-user')).click();
    await waitVisible(driver, By.id('modal-create-user'));

    await fillField(driver, 'name', 'Created Via Selenium');
    await fillField(driver, 'email', 'created-selenium@example.com');
    await fillField(driver, 'password', 'Password123!');
    const roleSelect = await driver.findElement(By.css('#form-create-user select[name="role"]'));
    await roleSelect.findElement(By.css('option[value="admin"]')).click();

    await driver.findElement(By.css('#form-create-user button[type="submit"]')).click();

    // Modal closes and the new row appears in the table.
    await driver.wait(until.elementIsNotVisible(driver.findElement(By.id('modal-create-user'))), 10000);
    await driver.wait(
      until.elementLocated(By.xpath('//td[contains(., "created-selenium@example.com")]')),
      10000
    );

    const row = await driver.findElement(
      By.xpath('//tr[.//div[contains(@class,"table-user-email")][text()="created-selenium@example.com"]]')
    );
    const roleBadgeText = await row.findElement(By.css('.pill--admin')).getText();
    expect(roleBadgeText.toLowerCase()).toBe('admin');
  });

  test('an admin can edit a user\'s role and active status', async () => {
    await loginAsAdminAndOpenUsers();

    await User.create({
      name: 'Editable User',
      email: 'editable@example.com',
      password: 'Password123!',
      role: 'user',
      isEmailVerified: true
    });

    // Reload the Users table to pick up the freshly-seeded user.
    await driver.navigate().refresh();
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);
    await (await waitVisible(driver, By.id('nav-users'))).click();
    await driver.wait(
      until.elementLocated(By.xpath('//td[contains(., "editable@example.com")]')),
      10000
    );

    const row = await driver.findElement(
      By.xpath('//tr[.//div[contains(@class,"table-user-email")][text()="editable@example.com"]]')
    );
    await row.findElement(By.css('button[data-action="edit"]')).click();

    await waitVisible(driver, By.id('modal-edit-user'));
    const roleSelect = await driver.findElement(By.css('#form-edit-user select[name="role"]'));
    await roleSelect.findElement(By.css('option[value="admin"]')).click();

    const activeCheckbox = await driver.findElement(By.css('#form-edit-user input[name="isActive"]'));
    if (await activeCheckbox.isSelected()) {
      await activeCheckbox.click(); // uncheck: disable the account
    }

    await driver.findElement(By.css('#form-edit-user button[type="submit"]')).click();
    await driver.wait(until.elementIsNotVisible(driver.findElement(By.id('modal-edit-user'))), 10000);

    const updatedRow = await driver.wait(
      until.elementLocated(
        By.xpath('//tr[.//div[contains(@class,"table-user-email")][text()="editable@example.com"]]')
      ),
      10000
    );
    const statusPill = await updatedRow.findElement(By.css('.pill--inactive'));
    expect((await statusPill.getText()).toLowerCase()).toContain('disabled');
  });

  test('an admin can delete a user', async () => {
    await loginAsAdminAndOpenUsers();

    await User.create({
      name: 'Deletable User',
      email: 'deletable@example.com',
      password: 'Password123!',
      role: 'user',
      isEmailVerified: true
    });

    await driver.navigate().refresh();
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);
    await (await waitVisible(driver, By.id('nav-users'))).click();
    await driver.wait(
      until.elementLocated(By.xpath('//td[contains(., "deletable@example.com")]')),
      10000
    );

    const row = await driver.findElement(
      By.xpath('//tr[.//div[contains(@class,"table-user-email")][text()="deletable@example.com"]]')
    );
    await row.findElement(By.css('button[data-action="delete"]')).click();

    await waitVisible(driver, By.id('modal-delete-user'));
    await driver.findElement(By.id('btn-confirm-delete')).click();

    await driver.wait(until.elementIsNotVisible(driver.findElement(By.id('modal-delete-user'))), 10000);

    const remaining = await driver.findElements(
      By.xpath('//td[contains(., "deletable@example.com")]')
    );
    expect(remaining.length).toBe(0);
  });

  test('search filters the users table', async () => {
    await loginAsAdminAndOpenUsers();

    await User.create({
      name: 'Findable Fox',
      email: 'findablefox@example.com',
      password: 'Password123!',
      role: 'user',
      isEmailVerified: true
    });
    await User.create({
      name: 'Other Person',
      email: 'otherperson@example.com',
      password: 'Password123!',
      role: 'user',
      isEmailVerified: true
    });

    await driver.navigate().refresh();
    await driver.wait(until.elementLocated(By.id('topbar-name')), 10000);
    await (await waitVisible(driver, By.id('nav-users'))).click();
    await driver.wait(until.elementLocated(By.id('users-search')), 10000);

    const search = await driver.findElement(By.id('users-search'));
    await search.sendKeys('findablefox');

    await driver.wait(
      until.elementLocated(By.xpath('//td[contains(., "findablefox@example.com")]')),
      10000
    );
    const otherRows = await driver.findElements(By.xpath('//td[contains(., "otherperson@example.com")]'));
    expect(otherRows.length).toBe(0);
  });
});
