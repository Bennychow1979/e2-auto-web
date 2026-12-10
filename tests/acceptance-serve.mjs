// Mobile/desktop flow against synthetic staff API fixtures only.
import {chromium,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import {sections} from '../intake-fields.js';

const root=resolve('.'),car={id:'00000000-0000-4000-8000-000000000001',plate:'TEST001',year:2020,brand:'Synthetic',model:'Hatch',variant:'E',price:50000};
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
  export const office=async()=>[];export const links=async()=>[];export const list=async()=>[];export const download=async()=>new Blob();
  export const db={rpc:call,auth:{onAuthStateChange(){}},storage:{from(){return {
  upload:(p,f,o)=>call('upload',{p,size:f.size,mime:o.contentType,upsert:o.upsert}),remove:p=>call('remove-storage',{p})
  }}}};`);return;
 }
 if(path==='/financing-data.js'){
  res.setHeader('Content-Type','text/javascript');res.end(`
  export const db={auth:{onAuthStateChange(){}}};
  export const who=async()=>({id:'fictional-staff',role:'sales'});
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
  if(method==='cars')return reply(res,{data:[car]});
  if(method==='e2_staff_intake_drafts')return reply(res,{data:Object.values(cases).filter(x=>!x.submitted_at).map(x=>({...x,vehicle_summary:x.vehicle,customer_name:x.details.name}))});
  if(method==='e2_staff_intake_begin'){
   cases[payload.request_id]??={id:payload.request_id,vehicle:car,kind:payload.kind,details:{},revision:1,files:[]};
   return reply(res,{data:payload.request_id});
  }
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
 if(!file.startsWith(root+'/')||!['.js','.mjs','.css','.html','.png'].includes(ext)){res.writeHead(404);res.end();return}
 try{res.setHeader('Content-Type',ext==='.html'?'text/html':ext==='.css'?'text/css':ext==='.png'?'image/png':'text/javascript');res.end(await readFile(file));}
 catch{res.writeHead(404);res.end()}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
console.log('ACCEPTANCE_ORIGIN='+origin);await new Promise(()=>{});
