import {spawn} from 'node:child_process';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {inspectFictionalWorkspace} from './inspect-workspace-boundary.js';
import {restoreBackup} from './restore.js';
const verify=process.argv.includes('--verify');
if(process.argv.slice(2).some(x=>x!=='--verify'))throw new Error('Existing directories cannot be selected.');
const adminPassword=verify?randomBytes(24).toString('hex'):process.env.DEMO_ADMIN_PASSWORD;
const hostPassword=verify?randomBytes(24).toString('hex'):process.env.DEMO_HOST_PASSWORD;
if(!adminPassword||!hostPassword||adminPassword.length<12||hostPassword.length<12||adminPassword===hostPassword)throw new Error('Set distinct DEMO_ADMIN_PASSWORD and DEMO_HOST_PASSWORD of at least 12 characters.');
const root=verify?await mkdtemp(path.join(tmpdir(),'lunamay-demo-')):path.resolve('data','medical-demo-runs');
await mkdir(root,{recursive:true});const dir=await mkdtemp(path.join(root,'demo-'));
let child,restoredChild,base;
function waitForServer(process){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Demo server startup timeout')),15000);process.once('error',reject);process.once('exit',code=>reject(new Error('Demo server exited '+code)));process.stdout.on('data',data=>{const match=String(data).match(/localhost:([0-9]+)/);if(match){clearTimeout(timer);resolve('http://127.0.0.1:'+match[1]);}});});}
const demoEnvironment=dataDir=>({...process.env,PORT:'0',DATA_DIR:dataDir,QUEUE_NOTIFICATION_PROVIDER_URL:'',QUEUE_NOTIFICATION_PROVIDER_API_KEY:'',APPOINTMENT_VERIFICATION_KEY:'',BIOMETRIC_PROVIDER_URL:'',BIOMETRIC_PROVIDER_API_KEY:'',PATIENT_RETENTION_PILOT_ENABLED:''});
function client(endpoint=base){
 let cookie='',csrf='';
 return async(route,method='GET',payload,expected=200)=>{
  const response=await fetch(endpoint+route,{method,headers:{Cookie:cookie,'X-CSRF-Token':csrf,'X-User-Activity':'1',...(payload===undefined?{}:{'Content-Type':'application/json'})},body:payload===undefined?undefined:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
  const c=response.headers.get('set-cookie');if(c)cookie=c.split(';')[0];
  const result=await response.json();if(result.csrf)csrf=result.csrf;
  assert.equal(response.status,expected,method+' '+route+': '+(result.error||response.status));
  return result;
 };
}
try{
 child=spawn(process.execPath,['server.js'],{env:demoEnvironment(dir),stdio:['ignore','pipe','pipe'],windowsHide:true});
 base=await waitForServer(child);
 const admin=client(),patient=client(),doctor=client();
 assert.deepEqual(await patient('/api/health'),{status:'ok'});
 await admin('/api/auth/setup','POST',{name:'Demo Reception',username:'demo.admin',password:adminPassword},201);
 const settings=await admin('/api/settings');
 await admin('/api/settings','PUT',{...settings,institutionType:'healthcare',organisationName:'LunaMay Flow - Fictional Medical Centre',siteName:'Demo Reception',privacyNotice:'Fictional proof of concept. Do not enter real patient information.',brandMark:'LM',publicTheme:'blue',publicBookingEnabled:true});
 const availability={days:Array.from({length:7},(_,weekday)=>({weekday,start:'08:00',end:'17:00',breakStart:'12:00',breakEnd:'13:00'})),durationMinutes:30,bufferMinutes:10,capacity:1,overrides:[]};
 const provider=await admin('/api/employees','POST',{name:'Demo Practitioner A',bookable:true,consultationRoom:'Room A',appointmentServices:['Consultation'],availability},201);
 const other=await admin('/api/employees','POST',{name:'Demo Practitioner B',bookable:true,consultationRoom:'Room B',appointmentServices:['Consultation'],availability},201);
 await admin('/api/users','POST',{name:'Demo Practitioner A',username:'demo.practitioner',password:hostPassword,role:'host',employeeId:provider.id},201);
 const queue=(name,prefix)=>admin('/api/queue/services','POST',{name,prefix,active:true,acceptingTickets:true,maxWaiting:20,slaMinutes:30,estimatedMinutes:10,priorityEnabled:true},201);
 const reception=await queue('Reception','REC'),assessment=await queue('Assessment','ASM'),consultation=await queue('Consultation','CON');
 const config=await patient('/api/public/booking/config');assert.equal(config.practitioners.length,2);
 const tomorrow=new Date(Date.now()+93600000).toISOString().slice(0,10);
 const slots=await patient('/api/public/booking/slots?'+new URLSearchParams({date:tomorrow,service:'Consultation',hostId:provider.id}));assert.ok(slots.length>1);
 const book=(name,slot)=>patient('/api/public/booking/create','POST',{name,phone:'0000000000',privacyAccepted:true,hostId:provider.id,service:'Consultation',scheduledFor:slot.scheduledFor,requestKey:randomUUID()},201);
 const expected=await book('Fictional Patient One',slots[0]),booked=await book('Fictional Patient Two',slots[1]);
 const appointment=await admin('/api/appointments/reference','POST',{reference:booked.reference});
 const visit=await admin('/api/appointments/'+appointment.id+'/arrive','POST',{version:appointment.version,requestKey:randomUUID(),queueServiceId:reception.id,arrivalOverrideReason:'Fictional demo arrival'},201);
 const call=(service,desk)=>admin('/api/queue/next','POST',{serviceId:service.id,desk});
 const transition=(ticket,action,extra={})=>admin('/api/queue/tickets/'+ticket.id+'/'+action,'POST',{version:ticket.version,...extra});
 let ticket=await call(reception,'Desk 1');assert.equal(ticket.visitorId,visit.id);
 ticket=await transition(ticket,'start');ticket=await transition(ticket,'transfer',{serviceId:assessment.id});
 const originalTicketId=ticket.id;
 ticket=await call(assessment,'Room 1');assert.equal(ticket.id,originalTicketId);ticket=await transition(ticket,'start');await transition(ticket,'transfer',{serviceId:consultation.id});
 const walk=await admin('/api/appointments/walk-in','POST',{name:'Fictional Walk-in',hostId:other.id,queueServiceId:reception.id,requestKey:randomUUID()},201);
 await doctor('/api/auth/login','POST',{username:'demo.practitioner',password:hostPassword});
 const dash=await doctor('/api/appointments/dashboard'),journey=dash.journeys.find(j=>j.id===visit.id);assert.ok(journey);assert.ok(!dash.journeys.some(j=>j.id===walk.id));
 assert.equal(journey.ticketId,originalTicketId);
 await admin('/api/visitors/'+visit.id+'/checkout','POST',{version:visit.version},409);
 const act=(version,action)=>doctor('/api/appointments/practitioner-action','POST',{ticketId:journey.ticketId,version,action});
 ticket=await act(journey.ticketVersion,'call');ticket=await act(ticket.version,'start');await act(ticket.version,'complete');
 const history=await doctor('/api/appointments/journey-history?id='+visit.id);assert.equal(history.filter(e=>e.action==='queue.transfer').length,2);
 await admin('/api/visitors/'+visit.id+'/checkout','POST',{version:visit.version});
 const receptionDash=await admin('/api/appointments/dashboard');
 assert.equal(receptionDash.stats.walkIns,1);assert.equal(receptionDash.stats.onSite,1);
 assert.equal(receptionDash.journeys.filter(j=>j.appointmentId===appointment.id).length,1);
 assert.equal((await admin('/api/appointments/journey-history?id='+visit.id)).at(-1).action,'visitor.checked_out');
 if(verify){
   const backup=await admin('/api/backups','POST',undefined,201);
   const restoredDir=restoreBackup(path.join(dir,'backups',backup.name),path.join(root,'restore-rehearsal'));
   const original=new DatabaseSync(path.join(dir,'visitors.sqlite'),{readOnly:true}),restored=new DatabaseSync(path.join(restoredDir,'visitors.sqlite'),{readOnly:true});
   try{
     for(const table of ['appointments','visitors','queue_tickets'])assert.equal(restored.prepare('SELECT count(*) count FROM '+table).get().count,original.prepare('SELECT count(*) count FROM '+table).get().count);
     assert.equal(restored.prepare('SELECT count(*) count FROM sessions').get().count,0);
     assert.ok(original.prepare('SELECT count(*) count FROM sessions').get().count>0);
     assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
     console.log('Fictional healthcare restore matched records and discarded sessions.');
   }finally{restored.close();original.close();}
   restoredChild=spawn(process.execPath,['server.js'],{env:demoEnvironment(restoredDir),stdio:['ignore','pipe','pipe'],windowsHide:true});
   const recovered=client(await waitForServer(restoredChild));
   assert.deepEqual(await recovered('/api/health'),{status:'ok'});
   await recovered('/api/appointments/dashboard','GET',undefined,401);
   await recovered('/api/auth/login','POST',{username:'demo.admin',password:adminPassword});
   const recoveredDashboard=await recovered('/api/appointments/dashboard');
   assert.equal(recoveredDashboard.stats.walkIns,receptionDash.stats.walkIns);
   assert.equal(recoveredDashboard.stats.onSite,receptionDash.stats.onSite);
   assert.equal(recoveredDashboard.journeys.length,receptionDash.journeys.length);
   console.log('Recovered disposable API accepted fresh login and preserved dashboard continuity.');
 }
 await writeFile(path.join(dir,'FICTIONAL-DEMO.txt'),'Fictional demonstration only.\n',{flag:'wx'});
 if(verify){
   assert.throws(()=>inspectFictionalWorkspace(root),/fictional demo seed/);
   const inventory=inspectFictionalWorkspace(dir);
   assert.equal(inventory.counts.appointments,2);assert.equal(inventory.counts.visitors,2);
   assert.equal(inventory.relationshipErrors,0);assert.equal(inventory.ownershipAssigned,false);
   assert.doesNotMatch(JSON.stringify(inventory),/Fictional Patient|demo\.admin|medical-demo-runs/);
 }
 console.log('Demo journey verified: booking, arrival, walk-in, assessment, consultation, practitioner scope, checkout.');
 if(!verify){console.log('DATA_DIR='+dir);console.log('Accounts: demo.admin and demo.practitioner (use your configured passwords).');console.log('Expected booking reference: '+expected.reference);}
}finally{
 if(child&&child.exitCode===null)await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
 if(restoredChild&&restoredChild.exitCode===null)await new Promise(resolve=>{restoredChild.once('exit',resolve);restoredChild.kill();});
 if(verify)await rm(root,{recursive:true,force:true});
}
