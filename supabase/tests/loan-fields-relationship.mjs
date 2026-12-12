// "Other" relationship must say who (emergency contacts and guarantor).
import {test} from 'node:test';import assert from 'node:assert/strict';
import {sections,visibleField,missingSteps,requiredField,submissionDetails} from '../../loan-fields.js';
test('If Other boxes show only when Other is chosen',()=>{
 const d={e1_relation:'Other',e2_relation:'Friend',guarantor:'Yes',g_relation:'Other'};
 assert.deepEqual(['e1_relation_other','e2_relation_other','g_relation_other'].map(k=>visibleField(k,d)),[true,false,true]);
 assert.equal(visibleField('g_relation_other',{guarantor:'Not requested',g_relation:'Other'}),false);
 assert.equal(requiredField('e1_relation_other',undefined),true);
});
test('step is incomplete until who is filled; hidden boxes are not submitted',()=>{
 const flat=sections({guarantor:'Yes'}).flat();const full={};
 for(const [k,,,type,required] of flat)if(required)full[k]=Array.isArray(type)?type[0]:'x';
 full.guarantor='Not requested';
 const step=sections(full).findIndex(f=>f.some(([k])=>k==='e1_relation'));
 assert.equal(missingSteps({...full,e1_relation:'Other'}).includes(step),true);
 assert.equal(missingSteps({...full,e1_relation:'Other',e1_relation_other:'Cousin'}).includes(step),false);
 assert.equal('e1_relation_other' in submissionDetails({...full,e1_relation:'Spouse',e1_relation_other:'Cousin'}),false);
 assert.ok(flat.some(([k])=>k==='g_relation'),'Guarantor has a relationship field');
});
