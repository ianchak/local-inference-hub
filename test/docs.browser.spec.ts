import { test, expect } from '@playwright/test';

const base = 'http://localhost:3030';

test('Stati home, navigation, search and docs article render', async ({page}) => {
  const pageErrors:string[]=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.setViewportSize({width:1440,height:960});
  await page.goto(base);
  await expect(page.getByRole('heading',{name:/One gateway/})).toBeVisible();
  await expect(page.getByRole('link',{name:/Get started/})).toBeVisible();
  await page.screenshot({path:'test-results/docs-home-desktop.png',fullPage:true});
  await page.getByRole('link',{name:/Get started/}).click();
  await expect(page).toHaveURL(/\/docs\/installation/);
  await expect(page.getByRole('heading',{name:'npm distribution and releases'})).toBeVisible();
  await expect(page.getByRole('complementary',{name:'On this page'})).toBeVisible();
  await page.screenshot({path:'test-results/docs-article-desktop.png',fullPage:false});
  await page.getByRole('button',{name:/Search docs/}).click();
  await page.getByRole('searchbox').fill('budget');
  await expect(page.locator('#search-results a').first()).toBeVisible();
  await page.locator('#search-results a').first().click();
  await expect(page).toHaveURL(/\/docs\//);
  await expect(page.locator('article.prose')).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('responsive mobile docs navigation and search', async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.getByRole('heading',{name:/One gateway/})).toBeVisible();
  expect(await page.locator('html').evaluate((el: {scrollWidth:number;clientWidth:number})=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.screenshot({path:'test-results/docs-home-mobile.png',fullPage:true});
  await page.getByRole('link',{name:/Get started/}).click();
  await expect(page.locator('.sidebar details')).not.toHaveAttribute('open','');
  await page.locator('.sidebar summary').click();
  await expect(page.getByRole('link',{name:'Usage and budgets',exact:true})).toBeVisible();
  await page.getByRole('button',{name:/Search docs/}).click();
  await page.getByRole('searchbox').fill('tls');
  await expect(page.locator('#search-results a').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
});
