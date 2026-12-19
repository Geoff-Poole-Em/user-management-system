const { Builder, By, until } = require('selenium-webdriver');
const chrome = require('selenium-webdriver/chrome');
require('chromedriver'); // registers the chromedriver binary path with selenium-webdriver

const DEFAULT_TIMEOUT = 10000;

// Builds a headless Chrome driver. Set HEADLESS=false in your environment to
// watch the browser while debugging locally.
async function buildDriver() {
  const options = new chrome.Options();
  if (process.env.HEADLESS !== 'false') {
    options.addArguments('--headless=new');
  }
  options.addArguments('--no-sandbox', '--disable-dev-shm-usage', '--window-size=1280,900');

  const driver = await new Builder().forBrowser('chrome').setChromeOptions(options).build();
  await driver.manage().setTimeouts({ implicit: 0 });
  return driver;
}

// Small convenience wrappers kept close to plain selenium-webdriver calls, so
// anyone used to the standard API can extend these tests without extra layers.
async function waitVisible(driver, locator, timeout = DEFAULT_TIMEOUT) {
  const el = await driver.wait(until.elementLocated(locator), timeout);
  await driver.wait(until.elementIsVisible(el), timeout);
  return el;
}

async function fillField(driver, name, value) {
  const el = await waitVisible(driver, By.css(`input[name="${name}"]`));
  await el.clear();
  await el.sendKeys(value);
  return el;
}

module.exports = { buildDriver, waitVisible, fillField, By, until };
