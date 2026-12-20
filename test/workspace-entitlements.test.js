import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readWorkspaceEntitlements,effectiveWorkspaceModule} from '../lib/workspace-entitlements.js';

test('entitlement default preserves workspace controls and invalid deploy configuration fails closed',()=>{
 const defaults=readWorkspaceEntitlements();
 assert.equal(effectiveWorkspaceModule('visitorsEnabled',{visitorsEnabled:true},defaults),true);
 assert.equal(effectiveWorkspaceModule('queueEnabled',{queueEnabled:false},defaults),false);
 assert.equal(effectiveWorkspaceModule('publicBookingEnabled',{appointmentsEnabled:false,publicBookingEnabled:true},defaults),false);
 assert.deepEqual(readWorkspaceEntitlements('none'),[]);
 assert.throws(()=>readWorkspaceEntitlements('appointments,appointments'),/unknown or duplicate/);
 assert.throws(()=>readWorkspaceEntitlements('mystery'),/unknown or duplicate/);
 assert.throws(()=>readWorkspaceEntitlements('public-booking'),/requires the appointment/);
});
