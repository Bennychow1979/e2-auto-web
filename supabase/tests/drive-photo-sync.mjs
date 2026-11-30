import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {operationsDatabase} from '../../tests/fixtures/operations-db.mjs';
import {albumPlan,syncAlbum,createHandler} from '../functions/e2-drive-photo-sync/sync.mjs';
const folder='folder_1234567890',root='root_1234567890';
const image=(n,overrides={})=>({id:'file_1234567890_'+n,name:n+'.jpeg',mimeType:'image/jpeg',parents:[folder],
 size:123,md5Checksum:String(n).padStart(32,'0'),capabilities:{canDownload:true},...overrides});
const files=[image(2),image(1)];
const plan=albumPlan(files,folder);
assert.equal(plan[0].file_id,files[1].id);
assert.throws(()=>albumPlan([],folder));
assert.throws(()=>albumPlan([image(1,{capabilities:{canDownload:false}})],folder));
assert.throws(()=>albumPlan(Array.from({length:31},(_,i)=>image(i+1)),folder));
const target=randomUUID(),lease=randomUUID();
const initial={folder_id:folder,snapshot:{vehicle:{id:target,plate:'TEST123',publication:'published',lifecycle_state:'active'},
 photos:[{...plan[0],id:randomUUID(),source:'drive',position:0}]}};
let reads=0,finished=[];
const drive={metadata:async()=>({name:'TEST123 Honda',mimeType:'application/vnd.google-apps.folder',parents:[root]}),
 list:async()=>files,image:async()=>{reads++;return new Uint8Array([255,216,255]);}};
const store={finish:async(...x)=>{finished.push(x);return true;}};
assert.equal(await syncAlbum({drive,store,root,target,lease,job:initial}),'updated');assert.equal(reads,1);
reads=0;finished=[];
const same={...initial,snapshot:{...initial.snapshot,photos:plan.map((x,i)=>({...x,id:randomUUID(),source:'drive',position:i}))}};
assert.equal(await syncAlbum({drive,store,root,target,lease,job:same}),'unchanged');assert.equal(reads,0);
let calls=0;await assert.rejects(()=>syncAlbum({drive:{...drive,list:async()=>++calls===1?files:[image(3)]},store,root,target,lease,job:initial}),/changed/);
await assert.rejects(()=>syncAlbum({drive:{...drive,image:async()=>{throw Error('corrupt')}},store,root,target,lease,job:initial}),/corrupt/);
await assert.rejects(()=>syncAlbum({drive:{...drive,metadata:async()=>({name:'WRONG123',mimeType:'application/vnd.google-apps.folder',parents:[root]})},store,root,target,lease,job:initial}),/match/);
await assert.rejects(()=>syncAlbum({drive,store,root,target,lease,job:{...initial,snapshot:{...initial.snapshot,photos:[{source:'upload'}]}}}),/eligible/);
let claims=0;
const handler=createHandler({drive,root,store:{...store,claim:async()=>{claims++;return null;}}});
assert.equal((await handler(new Request('https://example.test',{method:'POST',body:'{}'}))).status,401);assert.equal(claims,0);
const request=()=>new Request('https://example.test',{method:'POST',headers:{Authorization:'Bearer e2photo_'+'a'.repeat(64)},body:JSON.stringify({vehicle:target,lease})});
assert.equal((await handler(request())).status,401);
const browser=request();browser.headers.set('Origin','https://e2auto.my');assert.equal((await handler(browser)).status,403);
const valid=createHandler({drive,root,store:{...store,claim:async()=>same}});
const res=await valid(request());assert.equal(res.status,200);assert.equal(res.headers.get('Access-Control-Allow-Origin'),null);
console.log('Photo sync worker: ordering, no-change cost, concurrent Drive edits, bad images, folders and auth passed.');

const {db,ids}=await operationsDatabase();
try{
 for(const f of ['202609180001_drive_photos','202609210001_vehicle_import','202609210003_plate_only_import','202610010001_vehicle_translation','202610210004_plate_drafts','202610210005_enrich_plate_drafts','202610220001_vehicle_recycle'])
 await db.exec(await readFile('supabase/migrations/'+f+'.sql','utf8'));
 await db.exec("reset role;create schema if not exists net;create table net.test_requests(headers jsonb,body jsonb);create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) returns bigint language plpgsql as $$begin insert into net.test_requests values(headers,body);return 1;end;$$;");
 await db.exec(await readFile('supabase/migrations/20261130162557_drive_photo_sync.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/20261130164101_photo_sync_hour_boundaries.sql','utf8'));
 const car=randomUUID();
 await db.query("insert into vehicles(id,plate,brand,model,year,engine_litres,transmission,fuel_type,price,stock_status) values($1,'TEST123','Honda','CR-V',2018,1.5,'Auto','PETROL',61990,'Sold')",[car]);
 await db.query('select e2_attach_drive_photos($1,$2,$3,$4)',[ids.admin,car,'TEST123',JSON.stringify([plan[0]])]);
 await db.query("update vehicles set publication='published' where id=$1",[car]);
 await db.query('insert into vehicle_photo_sync(vehicle_id,folder_id,actor_id,enabled) values($1,$2,$3,true)',[car,folder,ids.admin]);
 const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
 const as=async(role)=>db.exec('reset role;set role '+role);
 for(const role of ['anon','authenticated']){
 await as(role);
 await assert.rejects(()=>q('select * from vehicle_photo_sync'),/permission/);
 await assert.rejects(()=>q('select e2_dispatch_photo_sync()'),/permission/);
 await assert.rejects(()=>q('select e2_claim_photo_sync($1,$2,$3)',[car,lease,'bad']),/permission/);
 await assert.rejects(()=>q('select e2_finish_photo_sync($1,$2,$3,$4)',[car,lease,'updated','[]']),/permission/);
 }
 await as('postgres');
 const start=async()=>{
 await as('postgres');await db.query('update vehicle_photo_sync set next_check_at=now() where vehicle_id=$1',[car]);
 assert.equal((await q('select e2_dispatch_photo_sync() n'))[0].n,1);
 const req=(await q('select * from net.test_requests order by ctid desc limit 1'))[0];
 await as('service_role');
 const token=req.headers.Authorization.slice(7),lease=req.body.lease;
 assert.equal((await q('select e2_claim_photo_sync($1,$2,$3) result',[car,lease,'wrong']))[0].result,null);
 const job=(await q('select e2_claim_photo_sync($1,$2,$3) result',[car,lease,token]))[0].result;
 assert(job);
 assert.equal((await q('select e2_claim_photo_sync($1,$2,$3) result',[car,lease,token]))[0].result,null);
 return {lease,job};
 };
 const finish=(lease,outcome,items=null)=>q('select e2_finish_photo_sync($1,$2,$3,$4) ok',[car,lease,outcome,items===null?null:JSON.stringify(items)]);
 const run=await start();
 await assert.rejects(()=>finish(run.lease,'updated',[]),/nonempty/);
 await assert.rejects(()=>finish(run.lease,'updated',plan.map(p=>({...p,folder_id:'wrong_folder_123'}))),/Invalid/);
 assert.equal((await finish(run.lease,'updated',plan))[0].ok,true);
 await as('postgres');
 const saved=(await q('select price,stock_status,publication from vehicles where id=$1',[car]))[0];
 assert.deepEqual(saved,{price:'61990.00',stock_status:'Sold',publication:'published'});
 const photos=await q('select id,position from vehicle_photos where vehicle_id=$1 order by position',[car]);
 assert.deepEqual(photos.map(p=>p.position),[0,1]);
 assert.equal((await finish(run.lease,'updated',plan))[0].ok,false);
 const stable=await start();assert.equal((await finish(stable.lease,'unchanged'))[0].ok,true);
 await as('postgres');assert.deepEqual(await q('select id,position from vehicle_photos where vehicle_id=$1 order by position',[car]),photos);
 const racing=await start();await as('postgres');await q("update vehicles set publication='draft' where id=$1",[car]);
 await as('service_role');await assert.rejects(()=>finish(racing.lease,'updated',plan),/changed/);await finish(racing.lease,'failed');
 await as('postgres');assert.equal((await q('select publication from vehicles where id=$1',[car]))[0].publication,'draft');
 await q("update vehicles set publication='published' where id=$1",[car]);
 const malformed=await start();
 await assert.rejects(()=>finish(malformed.lease,'updated',[{...plan[0],checksum:'INVALID'}]),/constraint/);
 await as('postgres');assert.deepEqual(await q('select id,position from vehicle_photos where vehicle_id=$1 order by position',[car]),photos);
 assert.equal((await q('select publication from vehicles where id=$1',[car]))[0].publication,'published');
 await finish(malformed.lease,'failed');
 const revoked=await start();await as('postgres');await q('update vehicle_photo_sync set enabled=false where vehicle_id=$1',[car]);
 assert.equal((await finish(revoked.lease,'updated',plan))[0].ok,false);
 console.log('Photo sync database: private grants, one-use tokens, atomic replacement, rollback, concurrency, opt-out and preserved sale fields passed.');
}finally{await db.close();}

