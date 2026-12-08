import {chromium,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

const files={'/workspace-theme.css':'workspace-theme.css','/rental-stock.mjs':'rental-stock.mjs','/rental.html':'rental.html','/rental.js':'rental.js','/rental.css':'rental.css','/rental-data.mjs':'rental-data.mjs','/e2-data.js':'tests/fixtures/rental-sdk.mjs'};
// Synthetic bank rules and accounts only; no production data or external requests.
const hooks=`
const scenario=new URLSearchParams(location.search).get('scenario');
const alternative={bank:'CIMB',label:'CIMB',acct_digits:14,acct_prefixes:['9872']};
if(scenario!=='open')alternative.only=['LEGACY1'];
settings.data.financiers.push({code:'GFS',name:'GFS Technology',bank:'MBB',acct_digits:12,acct_prefixes:['5005'],alt:alternative});
contracts[0].data={...contracts[0].data,plate:scenario==='legacy'?'LEGACY1':'DEMO1',agent:'DEMO AGENT',financier:'GFS',account_no:'500500000001'};
`;
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 if(path==='/e2-config.js'){res.setHeader('Content-Type','text/javascript');res.end('');return;}
 if(!files[path]){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',path.endsWith('.html')?'text/html':path.endsWith('.css')?'text/css':'text/javascript');
 res.end(await readFile(files[path],'utf8')+(path==='/e2-data.js'?hooks:''));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let browser;const errors=[],external=[];
try{
 browser=await chromium.launch();
 for(const width of [1440,390])for(const scenario of ['restricted','legacy','open']){
  const context=await browser.newContext({viewport:{width,height:900}});
  await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){external.push(route.request().url());return route.abort();}return route.continue();});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/rental.html?scenario='+scenario);
  await expect(page.locator('#rentalStatus')).toContainText('已读取 1 台');
  // Settings table must show the second bank, not only the primary one.
  await page.evaluate(()=>document.querySelector('#btnSettings').click());
  const gfsRow=page.locator('table.pays tr',{has:page.locator('b',{hasText:/^GFS$/})});
  if(scenario==='open'){await expect(gfsRow.locator('td').nth(2)).toHaveText('MBB / CIMB');await expect(gfsRow.locator('td').nth(3)).toHaveText('MBB 12 位 开头 5005；或 CIMB 14 位开头 9872');}
  else{await expect(gfsRow.locator('td').nth(2)).toHaveText('MBB');await expect(gfsRow.locator('td').nth(3)).toHaveText('12 位 开头 5005；CIMB 14 位开头 9872 只限 LEGACY1');}
  await page.evaluate(()=>closeDrawer());
  await page.locator('tr[data-id="DEMO1"] b').first().click();await page.locator('#btnEdit').click();
  await expect(page.locator('#e_account_no')).toHaveText('');
  // Invalid length and prefix must stay blocked, including after opening the second bank.
  for(const bad of ['9872000000000','987200000000001','12340000000001','500400000001']){
   await page.locator('#f_account_no').fill(bad);await expect(page.locator('#e_account_no')).not.toHaveText('');
   await page.locator('#btnSave').click();assert.equal(await page.evaluate(()=>rentalFixture.snapshot().contracts[0].revision),1);
  }
  await page.locator('#f_account_no').fill('98720000000001');
  if(scenario==='restricted'){
   await expect(page.locator('#e_account_no')).toContainText('no longer accepted');
   await page.locator('#btnSave').click();assert.equal(await page.evaluate(()=>rentalFixture.snapshot().contracts[0].revision),1);
   await page.locator('#f_account_no').fill('500500000002');
  }else{
   await expect(page.locator('#e_account_no')).toHaveText('');
   await expect(page.locator('#payPreview')).toHaveText('CIMB 98720000000001');
   if(scenario==='open')await expect(page.locator('#ruleHint')).toContainText('或 CIMB');
  }
  await page.locator('#btnSave').click();await expect(page.locator('#toast')).toContainText('已保存');
  const bank=scenario==='restricted'?'Maybank':'CIMB Bank';
  const account=scenario==='restricted'?'500500000002':'98720000000001';
  assert.equal(await page.evaluate(()=>rentalFixture.snapshot().contracts[0].data.account_no),account);
  await expect(page.locator('.payto .mono')).toHaveText((scenario==='restricted'?'MBB':'CIMB')+' '+account);
  await page.locator('#panel button',{hasText:'预览 Preview'}).click();await expect(page.locator('#waPrev')).toContainText(bank);await expect(page.locator('#waPrev')).toContainText(account);
  if(scenario==='open'){
   // Maybank remains accepted after saving a CIMB account.
   await page.locator('#btnEdit').click();await page.locator('#f_account_no').fill('500500000003');await expect(page.locator('#e_account_no')).toHaveText('');
   await expect(page.locator('#payPreview')).toHaveText('MBB 500500000003');
   await page.locator('#btnSave').click();await expect(page.locator('#toast')).toContainText('已保存');
   await expect(page.locator('.payto .mono')).toHaveText('MBB 500500000003');
   assert.equal(await page.evaluate(()=>rentalFixture.snapshot().contracts[0].data.account_no),'500500000003');
  }
  console.log('PASS GFS '+scenario+' ('+width+'px)');await context.close();
 }
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
