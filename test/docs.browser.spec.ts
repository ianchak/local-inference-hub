import { test, expect } from '@playwright/test';

const base = 'http://localhost:3030';

test('Stati home, navigation, search and docs article render', async ({page}) => {
  const pageErrors:string[]=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.setViewportSize({width:1440,height:960});
  await page.goto(base);
  await expect(page.getByRole('heading',{name:/One gateway/})).toBeVisible();
  await expect(page.getByRole('link',{name:/Get started/})).toBeVisible();
  // The skill for agents comes right after the introduction, with a button of its own for its command.
  const skill=page.getByRole('region',{name:'Let your agent set it up'});
  await expect(skill).toContainText('npx skills add ianchak/local-inference-hub');
  await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
  await skill.getByRole('button',{name:'Copy'}).click();
  expect(await page.evaluate<string>('navigator.clipboard.readText()')).toBe('npx skills add ianchak/local-inference-hub');
  const picture=page.getByRole('img',{name:/^The dashboard with/});
  await picture.scrollIntoViewIfNeeded();
  await expect.poll(()=>picture.evaluate((el:{naturalWidth:number})=>el.naturalWidth)).toBeGreaterThan(1000);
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


test('setup guides expose real commands and navigate without horizontal document overflow',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base+'/docs/windows');
  await expect(page.getByRole('heading',{name:'Windows worker: step-by-step installation'})).toBeVisible();
  const article=page.locator('article.prose');
  for(const command of ['local-inference-hub.cmd init','codex login','claude auth login','openssl','New-NetFirewallRule','Register-ScheduledTask','--cacert']){
    await expect(article).toContainText(command);
  }
  expect(await page.locator('html').evaluate((el: {scrollWidth:number;clientWidth:number})=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.goto(base+'/docs/connect');
  await expect(page.getByRole('heading',{name:'Connect a server without an open port'})).toBeVisible();
  for(const command of ['local-inference-hub.cmd connect key','connect-server.sh setup','--unix-socket','LocalInferenceHubConnection'])await expect(article).toContainText(command);
  await expect(page.locator('.system-flow')).toContainText('Opened by the worker');
  await page.screenshot({path:'test-results/docs-connect-mobile.png',fullPage:true});
  expect(await page.locator('html').evaluate((el: {scrollWidth:number;clientWidth:number})=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.goto(base+'/docs/providers');
  await expect(page.locator('article.prose')).toContainText('llama-server.exe');
  await page.goto(base);
  await page.getByRole('region',{name:'Let your agent set it up'}).getByRole('link').click();
  await expect(page.getByRole('heading',{name:'Let your agent set it up'})).toBeVisible();
  for(const command of ['npx skills add ianchak/local-inference-hub','node diagnose.mjs'])await expect(article).toContainText(command);
  await expect(page.locator('.sidebar a[aria-current=page]')).toHaveText('Let your agent do it');
  expect(await page.locator('html').evaluate((el: {scrollWidth:number;clientWidth:number})=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.goto(base+'/docs/dashboard');
  await expect.poll(()=>article.getByRole('img',{name:/^The dashboard with example data/}).evaluate((el:{naturalWidth:number})=>el.naturalWidth)).toBeGreaterThan(1000);
  await expect(page.locator('article.prose')).toContainText('docker compose --env-file .env.dashboard -f compose.dashboard.yaml up -d --build');
  await page.goto(base+'/docs/hermes');
  await expect(page.locator('article.prose')).toContainText('Idempotency-Key');
});
