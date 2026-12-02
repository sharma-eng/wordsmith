// Exercise menu controls through the same visible entry point as a visitor.
async function clickCanvasMenu(page, selector) {
  const menu = page.locator('#view-menu');
  if (!(await menu.evaluate((element) => element.open)))
    await page.locator('#view-menu > summary').click();
  await page.locator(selector).click();
  if (await menu.evaluate((element) => element.open))
    await page.locator('#view-menu > summary').click();
}

module.exports = { clickCanvasMenu };
