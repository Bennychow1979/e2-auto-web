// Reuse the canonical 379 checks after all assisted migrations. No remote calls.
// Fail loudly if the fixture's setup marker changes; never silently test old SQL.
const fs=require('node:fs');
const Module=require('node:module');
const path=require('node:path');
const filename=path.join(__dirname,'case-submissions.cjs');
const original=fs.readFileSync(filename,'utf8');
const marker=' const mkLoan=async(';
if(original.split(marker).length!==2)throw Error('Financing fixture setup changed: review cleanup regression insertion');
const setup=`
 await db.query("insert into public.intake_links(id,salesperson) values('2700f7df-7787-4a18-b1bb-eaba47882537',$1)",[sales]);
 for(const name of ['202610200006_applicant_upload_defaults.sql','20261116152527_aira_public_intake.sql','20261116153733_permanent_staff_intake_links.sql','202612040001_sales_assisted_intake.sql','202612040002_sales_assisted_finance_followup.sql','202612040003_assisted_draft_cleanup.sql','20261207074744_office_admin_assisted_intake.sql'])await db.exec(fs.readFileSync('supabase/migrations/'+name,'utf8'));
`;
const runner=new Module(filename,module);runner.filename=filename;runner.paths=module.paths;
runner._compile(original.replace(marker,setup+marker),filename);
