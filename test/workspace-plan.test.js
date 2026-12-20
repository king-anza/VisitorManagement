import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateFictionalWorkspacePlan} from '../lib/workspace-plan.js';

const plan=()=>({
 fictional:true,
 institutions:[{id:'demo-a',sites:['alpha-east','alpha-west']},{id:'demo-b',sites:['beta-main']}],
 existingRecords:{institution:'demo-a',site:'alpha-east',historicalRecords:'retain-read-only',staffSharing:'site-only',queueSharing:'site-only'},
 memberships:[
  {account:'fixture-admin-a',institution:'demo-a',site:'alpha-east',role:'administrator'},
  {account:'fixture-admin-b',institution:'demo-b',site:'beta-main',role:'administrator'},
  {account:'fixture-doctor-a',institution:'demo-a',site:'alpha-west',role:'practitioner'}
 ]
});

test('fictional workspace plan checks ownership and reports aggregates without applying changes',()=>{
 const original=plan(),copy=structuredClone(original);
 assert.deepEqual(validateFictionalWorkspacePlan(original),{validation:'fictional-plan-only',institutions:2,sites:3,assignments:3,existingRecordsPolicySet:true,applied:false});
 assert.deepEqual(original,copy);
 assert.doesNotMatch(JSON.stringify(validateFictionalWorkspacePlan(original)),/demo-a|fixture-admin-a|alpha-east/);
});
test('workspace plan requires explicit policies, valid same-institution sites and administrators',()=>{
 for(const [edit,error] of [
   [p=>{p.fictional=false;},/fictional rehearsal/],
   [p=>{delete p.existingRecords.historicalRecords;},/existing-record policy/],
   [p=>{p.existingRecords.site='beta-main';},/same institution/],
   [p=>{p.memberships[2].site='beta-main';},/outside its own institution/],
   [p=>{p.memberships[2].role='unsupported';},/unsupported role/],
   [p=>{p.memberships.splice(1,1);},/administrator for every/],
   [p=>{p.institutions[1].sites.push('alpha-east');},/globally unique/]
 ]){const candidate=plan();edit(candidate);assert.throws(()=>validateFictionalWorkspacePlan(candidate),error);}
});
