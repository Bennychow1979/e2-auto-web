// Mobile/desktop flow against synthetic staff API fixtures only.
import {chromium,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import assert from 'node:assert/strict';
import {sections} from '../intake-fields.js';

const root=resolve('.'),car={id:'00000000-0000-4000-8000-000000000001',plate:'TEST001',year:2020,brand:'Synthetic',model:'Hatch',variant:'E',price:50000,stock_status:'Available'};
const soldCar={id:'00000000-0000-4000-8000-000000000002',plate:'SOLD001',year:2019,brand:'Synthetic',model:'Sedan',variant:'S',price:42000,stock_status:'Sold'};
const valid={guarantor:'Not requested'};
for(const [name,,,type,required] of sections(valid).flat())if(required)valid[name]=Array.isArray(type)?type[0]:type==='tel'?'60123456789':type==='year'?'2020':type==='number'?'2':'Fictional customer';
valid.guarantor='Not requested';valid.deposit='5000';
let enabled=true,cases={},events=[],supplement=false,role='sales';
const reply=(res,obj)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(obj))};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 if(path==='/e2-config.js'){res.setHeader('Content-Type','text/javascript');res.end('window.E2_CONFIG={salesAssistedIntake:'+enabled+',financingCases:'+enabled+'};');return}
 if(path==='/intake-staff-data.js'){
  res.setHeader('Content-Type','text/javascript');res.end(`
  async function call(n,p={}){const r=await fetch('/test-api/'+n,{method:'POST',body:JSON.stringify(p)});return r.json()}
  export const check=v=>{if(v.error)throw Error(v.error);return v.data};
  export const who=()=>call('who').then(check);
  export const cars=()=>call('cars').then(check);
  export const assistedCars=()=>call('cars').then(check);
  export const download=async()=>new Blob();
  export const db={rpc:call,auth:{onAuthStateChange(){}},storage:{from(){return {
  upload:(p,f,o)=>call('upload',{p,size:f.size,mime:o.contentType,upsert:o.upsert}),remove:p=>call('remove-storage',{p})
  }}}};`);return;
 }
 if(path==='/financing-data.js'){
  res.setHeader('Content-Type','text/javascript');res.end(`
  export const db={auth:{onAuthStateChange(){}}};
  export const who=async()=>({id:'fictional-staff',role:${JSON.stringify(role)}});
  export const load=async(_,id)=>{
   const app=(n,status,missing)=>({id:'bank-'+n,institution_id:'bank-'+n,institution_name:'Synthetic Bank '+n,status,missing_documents:missing,assignee:'fictional-admin',channel:'portal',submitted_at:'2026-12-04T12:00:00Z',external_reference:'DEMO-'+n});
   return {source:{id,source:'sales_assisted',details:{name:'Fictional customer'},vehicle_summary:{name:'Synthetic Hatch',plate:'TEST001'},applicant_type:'worker',status:'Sent to Office'},files:[],workspace:{
    case:{id:'synthetic-case',salesperson:'fictional-staff',office_admin:'fictional-admin',handed_at:'2026-12-04T11:00:00Z',review_state:'complete',reviewed_content_revision:1,content_revision:1},
    applications:[app('A','needs_information',['Updated payslip']),app('B','approved',[])],
    staff:[{user_id:'fictional-staff',display_name:'Example Salesman',role:'sales'},{user_id:'fictional-admin',display_name:'Example Loan Admin',role:'office_admin'}]}}
  };`);return;
 }
 if(path.startsWith('/test-api/')){
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const payload=JSON.parse(Buffer.concat(chunks));const method=path.split('/').pop();events.push({method,payload});
  let d=cases[payload.target];
  if(method==='who')return reply(res,{data:{id:'fictional-staff',role}});
  if(method==='cars')return reply(res,{data:[car,soldCar]});
  if(method==='e2_staff_intake_drafts')return reply(res,{data:Object.values(cases).filter(x=>!x.submitted_at).map(x=>({...x,vehicle_summary:x.vehicle,customer_name:x.details.name}))});
  if(method==='e2_staff_intake_begin'){
   const chosen=[car,soldCar].find(c=>c.id===payload.vehicle);
   cases[payload.request_id]??={id:payload.request_id,vehicle:chosen?{...chosen,name:chosen.brand+' '+chosen.model}:{id:null,name:'Not decided yet',price:null},kind:payload.kind,details:{},revision:1,files:[]};
   return reply(res,{data:payload.request_id});
  }
  if(method==='e2_staff_intake_set_vehicle'){const c=cases[payload.target],v=[car,soldCar].find(x=>x.id===payload.vehicle);if(!c||!v||payload.expected_revision!==c.revision)return reply(res,{error:'Record changed. Reload before saving.'});c.vehicle={...v,name:v.brand+' '+v.model};c.revision++;return reply(res,{data:{revision:c.revision,vehicle:c.vehicle}});}
  if(method==='upload'||method==='remove-storage')return reply(res,{data:true});
  if(method==='e2_staff_intake_supplement_open')return reply(res,{data:supplement});
  const a=payload.payload;
  switch(payload.operation){
   case 'read':return reply(res,{data:d});
   case 'save':d.details=a.details;return reply(res,{data:{revision:++d.revision,received:false}});
   case 'prepare':d.files.push({id:a.file_id,filename:a.filename,category:a.category,size:a.bytes,months:a.months,state:'uploading'});return reply(res,{data:{path:d.id+'/'+a.file_id,state:'uploading'}});
   case 'finish':d.files.find(x=>x.id===a.file_id).state='ready';return reply(res,{data:true});
   case 'submit':d.submitted_at='2026-12-04T12:00:00Z';return reply(res,{data:{revision:++d.revision,received:true,reference:d.id}});
   default:return reply(res,{error:'Unexpected test operation'});
  }
 }
 const file=resolve(root,'.'+path),ext=extname(file);
 if(!file.startsWith(root+sep)||!['.js','.mjs','.css','.html','.png'].includes(ext)){res.writeHead(404);res.end();return}
 try{res.setHeader('Content-Type',ext==='.html'?'text/html':ext==='.css'?'text/css':ext==='.png'?'image/png':'text/javascript');res.end(await readFile(file));}
 catch{res.writeHead(404);res.end()}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{});
 for(const width of [390,1280])for(const startRole of ['sales','office_admin']){
  cases={};events=[];role=startRole;enabled=true;supplement=false;
  const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const url=origin+'/staff-assisted-intake.html';
  await page.goto(url);await expect(page.getByRole('heading',{name:'Start for a customer'})).toBeVisible();
  await page.getByLabel('Vehicle').selectOption(car.id);await page.getByLabel('Applicant type').selectOption('worker');
  const start=page.getByRole('button',{name:'Create private draft'});
  await start.click();assert.equal(events.some(e=>e.method==='e2_staff_intake_begin'),false);
  await page.locator('[name=permission]').check();await start.click();
  await page.getByLabel('Full name').first().fill('Fictional draft name');
  await page.getByRole('button',{name:'Save draft'}).click();await expect(page.getByRole('status')).toContainText('Draft saved');
  await page.goto(url);await page.getByRole('button',{name:'Resume draft'}).click();
  await expect(page.locator('#field_name')).toHaveValue('Fictional draft name');
  await page.locator('#assistedFile').setInputFiles({name:'Synthetic.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 synthetic')});
  await page.getByRole('button',{name:'Upload to this draft'}).click();
  await expect(page.locator('#assistedFiles')).toContainText('Uploaded');
  const id=Object.keys(cases)[0];assert.equal(events.find(e=>e.method==='upload').payload.upsert,false);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(width===390&&process.env.E2_TEST_SCREENSHOT)await page.screenshot({path:process.env.E2_TEST_SCREENSHOT,fullPage:true});
  await page.locator('#assistedDetails').evaluate((el,data)=>{
   for(const field of el.querySelectorAll('[name]'))if(Object.hasOwn(data,field.name))field.value=data[field.name];
  },valid);
  await page.locator('[name=accurate]').check();await page.locator('[name=contacts]').check();
  await page.getByRole('button',{name:'Record application'}).click();
  await expect(page.getByRole('heading',{name:'Application recorded'})).toBeVisible();
  assert.equal(events.filter(e=>e.payload.operation==='submit').length,1);
  supplement=true;await page.goto(origin+'/financing-case.html?source=intake&id='+id);
  const overview=page.getByRole('list',{name:'Lender follow-up overview'});
  await expect(overview).toContainText('Synthetic Bank A · Missing information · Example Loan Admin · Needs: Updated payslip');
  await expect(overview).toContainText('Synthetic Bank B · Approved · Example Loan Admin');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(width===390&&process.env.E2_BANK_SCREENSHOT)await overview.screenshot({path:process.env.E2_BANK_SCREENSHOT});
  await page.getByRole('link',{name:'Upload requested files for this customer'}).click();
  await expect(page.getByRole('heading',{name:'Add requested documents'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Remove'})).toHaveCount(0);
  await expect(page.locator('#assistedDetails')).toHaveCount(0);
  await page.locator('#assistedFile').setInputFiles({name:'Synthetic-Supplement.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 synthetic supplement')});
  await page.getByRole('button',{name:'Upload to this draft'}).click();
  await expect(page.locator('#assistedFiles')).toContainText('Synthetic-Supplement.pdf');
  assert.equal(events.filter(e=>e.method==='e2_staff_intake_begin').length,1);assert.deepEqual(errors,[]);
  role='account';await page.goto(url);
  await expect(page.getByText('Active application staff access required.')).toBeVisible();
  enabled=false;await page.goto(url);
  await expect(page.getByText('Staff-assisted intake is not enabled.')).toBeVisible();
  await context.close();
 }
 // Vehicle not decided yet, then a sold car chosen later in the same draft.
 for(const width of [390,1280]){
  cases={};events=[];role='office_admin';enabled=true;supplement=false;
  const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await page.goto(origin+'/staff-assisted-intake.html');
  const vehicle=page.getByLabel('Vehicle');
  await expect(vehicle).toHaveValue('');
  await expect(vehicle.locator('option').first()).toHaveText('Not decided yet / 尚未决定');
  await expect(vehicle.locator('optgroup[label="Sold"] option')).toHaveText(/SOLD001/);
  await page.getByLabel('Applicant type').selectOption('worker');await page.locator('[name=permission]').check();
  await page.getByRole('button',{name:'Create private draft'}).click();
  await expect(page.locator('#assistedVehicleLabel')).toHaveText('Not decided yet');
  assert.equal(events.find(e=>e.method==='e2_staff_intake_begin').payload.vehicle,null);
  await page.getByLabel('Full name').first().fill('Fictional undecided');
  await page.locator('#assistedVehicle select').selectOption(soldCar.id);
  await page.getByRole('button',{name:'Save vehicle'}).click();
  await expect(page.locator('#assistedVehicleLabel')).toContainText('SOLD001');
  await expect(page.locator('#field_name')).toHaveValue('Fictional undecided');
  await page.getByRole('button',{name:'Save draft'}).click();await expect(page.getByRole('status')).toContainText('Draft saved');
  const saved=events.filter(e=>e.payload.operation==='save').at(-1);assert.equal(saved.payload.payload.revision,2);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(width===390&&process.env.E2_TEST_VEHICLE_SCREENSHOT)await page.screenshot({path:process.env.E2_TEST_VEHICLE_SCREENSHOT,fullPage:false});
  assert.deepEqual(errors,[]);await context.close();
 }
 console.log('PASS 390px mobile and desktop for Sales and Office Admin: consent, save/resume, private upload, one receipt, dual-lender overview, same-case supplement, role and rollout gates; vehicle not decided then sold car chosen later');
}finally{await browser?.close();await new Promise(r=>server.close(r))}
