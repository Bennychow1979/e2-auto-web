// Unit tests for supabase/functions/e2-geran-library (no network, fakes only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {parseGeranName,runSync,runRead,recognizeGeran,cleanReading,FIELDS} from '../functions/e2-geran-library/core.mjs';
const md5=s=>createHash('md5').update(s).digest('hex');

test('file names from the agreed naming rule',()=>{
  assert.deepEqual(parseGeranName('VGN2008 TOYOTA RUSH S 1.5 (A) 2021 (MT,E2).pdf'),
    {plate:'VGN2008',test_loan:false,details:{origin:'MT',year:'2021',transmission:'A',engine_cc:'1.5',brand:'TOYOTA',model:'RUSH',variant:'S'},issue:null});
  const ts=parseGeranName('KDD9499 HONDA BR-V V 1.5 (A) 2017 (X STAR,TS).pdf');
  assert.equal(ts.test_loan,true);assert.equal(ts.details.origin,'X STAR');assert.equal(ts.details.model,'BR-V');
  assert.equal(parseGeranName('ABC1234 HONDA CITY V 1.5 (A) 2020 (TS).pdf').test_loan,true);
  assert.equal(parseGeranName('TSX9 TS MODEL 1.5 (A) 2020 (MT,E2).pdf').test_loan,false,'TS outside the last bracket is not a Test loan');
  assert.equal(parseGeranName('W 1234 A PROTON SAGA 1.3 (M) 2015 (E2).pdf').plate,null,'Spaced plate is flagged, not guessed');
  assert.match(parseGeranName('scan 001.pdf').issue,/Plate not recognised/);
  assert.match(parseGeranName('WXY123 PROTON SAGA 1.3 (M) (E2).pdf').issue,/Year not found/);
  assert.doesNotMatch(JSON.stringify(parseGeranName('WXY123 <script> 1.3 (M) 2015 (E2).pdf')),/</);
});

const drive=files=>({list:async()=>files,download:async(id,hash,size)=>{const f=files.find(x=>x.id===id);if(f.fail)throw Error('x');return new TextEncoder().encode(f.body)}});
const memoryStore=()=>{const calls=[];return {calls,
  upsert:async a=>{calls.push(['upsert',a]);return a.p_file_id.endsWith('SAME')?{action:'none'}:{action:'store',id:'g-'+a.p_file_id,path:'g/'+a.p_file_id,mime_type:a.p_mime}},
  put:async(p)=>calls.push(['put',p]),stored:async a=>calls.push(['stored',a]),seen:async ids=>{calls.push(['seen',ids]);return 0}}};

test('sync copies new files, skips other types, labels deletions only after a full listing',async()=>{
  const f=(id,name,mime='application/pdf',extra={})=>({id,name,mimeType:mime,size:String(3),md5Checksum:md5('abc'),body:'abc',parents:['root'],...extra});
  const store=memoryStore();
  const out=await runSync({drive:drive([f('FILEAAAAAAAA1','VGN2008 TOYOTA RUSH S 1.5 (A) 2021 (MT,E2).pdf'),f('FILEAAAAAAAA2SAME','X1 A B 1.5 (A) 2020 (E2).pdf'),
    f('FILEAAAAAAAA3','photo.webp','image/webp'),f('FILEAAAAAAAA4','sub','application/vnd.google-apps.folder'),f('FILEAAAAAAAA5','big.pdf','application/pdf',{size:String(11*1024*1024)}),
    f('FILEAAAAAAAA6','ABC1234 HONDA CITY 1.5 (A) 2020 (TS).pdf','application/pdf',{fail:true})]),store,folder:'root'});
  assert.deepEqual([out.copied,out.remaining,out.skipped,out.failed],[1,0,['photo.webp','big.pdf'],['ABC1234 HONDA CITY 1.5 (A) 2020 (TS).pdf']]);
  const upsert=store.calls.find(c=>c[0]==='upsert'&&c[1].p_file_id==='FILEAAAAAAAA1')[1];
  assert.deepEqual([upsert.p_plate,upsert.p_test_loan,upsert.p_details.model],['VGN2008',false,'RUSH']);
  assert.deepEqual(store.calls.find(c=>c[0]==='seen')[1].length,5,'Folders are not counted; every listed file is seen');
  await assert.rejects(runSync({drive:{list:async()=>{throw Error('Drive returned an incomplete folder.')}},store:memoryStore(),folder:'root'}),/incomplete/,'Incomplete listing never marks deletions');
  const limited=memoryStore();
  const many=Array.from({length:5},(_,i)=>f('FILEBBBBBBBB'+i,'AB'+i+'1 X Y 1.5 (A) 2020 (E2).pdf'));
  const r=await runSync({drive:drive(many),store:limited,folder:'root',maxCopies:2});
  assert.deepEqual([r.copied,r.remaining],[2,3],'Copies are bounded per run; the rest wait for the next run');
});

test('AI request: vehicle fields only, PDF as file input, no storage at OpenAI',async()=>{
  let sent;
  const request=async(url,init)=>{sent=JSON.parse(init.body);return new Response(JSON.stringify({status:'completed',usage:{input_tokens:900,output_tokens:120},
    output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({clear:true,issue:'',fields:Object.fromEntries(FIELDS.map(k=>[k,{value:k==='plate'?'vgn 2008':'X',confidence:0.9}]))})}]}]}))};
  const r=await recognizeGeran(new Uint8Array([1,2,3]),'application/pdf',{apiKey:'k',request});
  assert.equal(sent.store,false);assert.equal(sent.input[0].content[0].type,'input_file');
  const props=Object.keys(sent.text.format.schema.properties.fields.properties);
  assert.deepEqual(props,FIELDS);assert.equal(props.some(k=>/name|ic|address|owner/i.test(k)&&k!=='engine_cc'),false,'No owner fields can be returned');
  assert.match(sent.instructions,/Never output the owner name, IC number, address/);
  assert.equal(r.result.fields.plate.value,'VGN2008');assert.equal(r.input_tokens,900);
  await recognizeGeran(new Uint8Array([1]),'image/png',{apiKey:'k',request});assert.equal(sent.input[0].content[0].type,'input_image');
  await assert.rejects(recognizeGeran(new Uint8Array([1]),'application/pdf',{apiKey:''}),/not configured/);
});

test('IC-like numbers never leave the reader',()=>{
  const r=cleanReading({clear:true,issue:'owner 850101-14-5678 unreadable',fields:{engine_no:{value:'850101145678',confidence:1},chassis_no:{value:'PM2B10A0001234567',confidence:0.9}}});
  assert.equal(r.fields.engine_no.value,null);assert.equal(r.fields.chassis_no.value,'PM2B10A0001234567');assert.doesNotMatch(r.issue,/850101/);
  assert.equal(Object.keys(r.fields).length,13);
});

test('read loop records failures without details and respects the budget pause',async()=>{
  const finished=[];
  const store={claim:async()=>({status:'budget',items:[{id:'a',claim:'c1',path:'p1',mime_type:'application/pdf'},{id:'b',claim:'c2',path:'p2',mime_type:'application/pdf'}]}),
    get:async p=>new TextEncoder().encode(p),finish:async a=>{finished.push(a);return a.p_error?'failed':'read'}};
  const out=await runRead({store,recognize:async(bytes)=>{if(new TextDecoder().decode(bytes)==='p2')throw Error('boom');return {result:{clear:true,issue:'',fields:{}},model:'m',input_tokens:1,output_tokens:1}}});
  assert.deepEqual(out,{read:1,unclear:0,failed:1,budget_paused:true});
  assert.equal(finished[1].p_result,null);assert.equal(finished[1].p_error,'boom');assert.equal(finished[0].p_md5,md5('p1'));
});

test('separation: geran worker never uses the vehicle-photo account; photo functions never see gerans',()=>{
  const geran=['index.ts','core.mjs','drive.mjs'].map(f=>fs.readFileSync('supabase/functions/e2-geran-library/'+f,'utf8')).join('\n');
  assert.doesNotMatch(geran,/E2_DRIVE_SERVICE_ACCOUNT_JSON|E2_DRIVE_ROOT_FOLDER_ID|e2-drive-photos/);
  assert.match(geran,/E2_GERAN_DRIVE_SERVICE_ACCOUNT_JSON/);assert.match(geran,/drive\.readonly/);
  for(const dir of ['e2-drive-photos','e2-drive-photo-sync','e2-vehicle-import']){
    const src=fs.readdirSync('supabase/functions/'+dir).map(f=>fs.readFileSync('supabase/functions/'+dir+'/'+f,'utf8')).join('\n');
    assert.doesNotMatch(src,/GERAN|vehicle-gerans/i,dir+' has no access to gerans');
  }
  const photoCore=fs.readFileSync('supabase/functions/e2-drive-photos/core.mjs','utf8');
  assert.match(photoCore,/image\/jpeg','image\/png','image\/webp/,'Photo sync accepts images only, never PDF gerans');
  assert.match(fs.readFileSync('supabase/config.toml','utf8'),/\[functions\.e2-geran-library\]\nverify_jwt = false/);
});
