// Makes the dashboard's pictures for the documentation site from example data: npm run docs:screenshot. It is not part of
// the test run. Look at the pictures before you commit them.
import { test, expect } from '@playwright/test';
import { dashboardSnapshot } from '../src/dashboard-contract.ts';
import { makeDashboard } from '../src/dashboard-main.ts';
import { MOCK_NOW, mockSnapshot } from './dashboard-mock.ts';

// PLAYWRIGHT_CHANNEL=chrome uses an installed browser.
test.use({deviceScaleFactor:2,timezoneId:'UTC',locale:'en-US',colorScheme:'dark',channel:process.env.PLAYWRIGHT_CHANNEL});
test('the dashboard with example data',async({page})=>{
  const origin='http://127.0.0.1:8791',password='password-'.padEnd(64,'p');
  const dashboard=makeDashboard({hubUrl:'https://worker.example.test:8787',origin,password,token:'dashboard-'.padEnd(64,'z'),sessionMinutes:480},
    {logger:false,fetcher:async()=>Response.json(dashboardSnapshot.parse(mockSnapshot))});
  await dashboard.listen({host:'127.0.0.1',port:8791});
  try{
    await page.clock.setFixedTime(new Date(MOCK_NOW));
    await page.setViewportSize({width:1440,height:900});
    await page.goto(origin+'/dashboard/');
    await page.getByLabel('Dashboard password').fill(password);
    await page.getByRole('button',{name:'Sign in'}).click();
    await expect(page.getByRole('heading',{name:'Server connection'})).toBeVisible();
    await page.evaluate('document.activeElement?.blur()');
    // The front page shows what fits a desktop window, the guide the whole page.
    await page.setViewportSize({width:1440,height:948});
    await page.screenshot({path:'website/public/dashboard-overview.png'});
    // As tall as the page, so that the menu at the side reaches down to the end.
    const height=Number(await page.evaluate('document.querySelector(".page-footer").getBoundingClientRect().bottom+window.scrollY'))+24;
    await page.setViewportSize({width:1440,height:Math.ceil(height)});
    await page.screenshot({path:'website/public/dashboard.png'});
  }finally{await dashboard.close();}
});
