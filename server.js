import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { openStore } from './lib/store.js';
import { createAuth, passwordHash, verifyPassword, publicUser, roles } from './lib/auth.js';
import { createBiometricProvider } from './lib/biometric.js';
import { readWorkspaceEntitlements, effectiveWorkspaceModule } from './lib/workspace-entitlements.js';
import { createQueueNotificationProvider } from './lib/queue-notifications.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const listenHost = process.env.HOST?.trim() || '127.0.0.1';
const loopbackHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const hosted = !loopbackHost.test(listenHost) || !!process.env.VMS_ALLOWED_HOSTS?.trim();
const allowedHosts = new Set((process.env.VMS_ALLOWED_HOSTS || '').split(',').map(value=>value.trim().toLowerCase()).filter(Boolean));
for (const host of allowedHosts) {
  const parsed = new URL('https://' + host);
  if (parsed.host !== host || parsed.pathname !== '/' || parsed.username || parsed.password || parsed.search || parsed.hash || !/^[a-z0-9.-]+(?::\d+)?$/.test(host)) throw new Error('Invalid VMS_ALLOWED_HOSTS configuration.');
}
const configuredOrigin = process.env.VMS_PUBLIC_ORIGIN?.trim().replace(/\/$/, '') || '';
if (configuredOrigin) {
  const parsed = new URL(configuredOrigin);
  if (parsed.protocol !== 'https:' || parsed.origin !== configuredOrigin) throw new Error('VMS_PUBLIC_ORIGIN must be an HTTPS origin.');
}
if (hosted && (!allowedHosts.size || !configuredOrigin)) throw new Error('Hosted Visitors requires VMS_ALLOWED_HOSTS and VMS_PUBLIC_ORIGIN.');
if (hosted) process.env.COOKIE_SECURE = '1';
const setupKey = process.env.VMS_SETUP_KEY || '';
function validSetupKey(value) {
  if (setupKey.length < 24 || setupKey.length > 128 || typeof value !== 'string' || value.length > 128) return false;
  return timingSafeEqual(createHash('sha256').update(setupKey).digest(), createHash('sha256').update(value).digest());
}
const store = openStore(process.env.DATA_DIR || path.join(root, 'data'));
const { db, get, all, run, transaction, audit } = store;
const auth = createAuth(store);
const biometricProvider=createBiometricProvider();
const notificationProvider=createQueueNotificationProvider();
const appointmentVerificationKey=Buffer.from(process.env.APPOINTMENT_VERIFICATION_KEY||'','base64');
const appointmentMessagingEnabled=()=>notificationProvider.configured&&appointmentVerificationKey.length===32;
const appointmentDigest=(value)=>createHmac('sha256',appointmentVerificationKey).update(value).digest('hex');
const phoneFingerprint=(id,phone)=>appointmentDigest(JSON.stringify(['phone',id,phone]));
const biometricVerifications=new Map();
const institutionTypes = ['corporate','healthcare','government','banking','education','other'];
const appointmentZones=Object.freeze({'Africa/Johannesburg':120,'Africa/Lagos':60,'Africa/Nairobi':180,'Indian/Mauritius':240,'UTC':0});
const workspaceEntitlements=readWorkspaceEntitlements(process.env.WORKSPACE_ENTITLEMENTS);
const configuredModule=(module,config=settings())=>effectiveWorkspaceModule(module,config,workspaceEntitlements);
const defaultSettings = { institutionType: 'corporate', appointmentTimeZone:'Africa/Johannesburg',publicLogo:'',publicDeskLabel:'Reception',kioskWalkInHostId:'',kioskWalkInQueueId:'',kioskAppointmentQueueId:'', visitorsEnabled:true, appointmentsEnabled:true, queueEnabled:true, brandMark:'w.', welcomeText:'', publicTheme:'classic', closureDates:[], publicBookingEnabled:false, organisationName: 'Welcome', siteName: 'Main reception', privacyNotice: 'Your details are collected to manage this visit and site safety.', biometricNotice: 'Biometric verification is optional. You may choose manual assistance instead.', categories: ['Visitor', 'Client', 'Contractor', 'Interviewee', 'Delivery', 'Personal'], requiredFields: [], retentionDays: 365, queueRetentionDays: 90, kioskTimeoutSeconds:120, capacityLimit: 250 };
function settings() { try { return { ...defaultSettings, ...JSON.parse(get("SELECT value FROM metadata WHERE key='app-settings'")?.value || '{}') }; } catch { return { ...defaultSettings }; } }
const publicSettings = value => ({ institutionType: value.institutionType, appointmentTimeZone:value.appointmentTimeZone, appointmentUtcOffsetMinutes:appointmentZones[value.appointmentTimeZone], visitorsEnabled:configuredModule('visitorsEnabled',value), appointmentsEnabled:configuredModule('appointmentsEnabled',value), queueEnabled:configuredModule('queueEnabled',value), publicBookingEnabled:configuredModule('publicBookingEnabled',value), brandMark:value.brandMark, welcomeText:value.welcomeText, publicTheme:value.publicTheme, organisationName: value.organisationName, siteName: value.siteName, privacyNotice: value.privacyNotice, categories: value.categories, requiredFields: value.requiredFields, capacityLimit: value.capacityLimit });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const now = () => new Date().toISOString();
function requireModule(key) { if(!configuredModule(key))fail(403,'This module is disabled in workspace settings or not enabled for this workspace.'); }
const allow = (user, permitted) => { if (!permitted.includes(user.role)) fail(403, 'Your role does not permit this action.'); };
const operators = ['admin', 'receptionist'];
const queueOperators = ['admin', 'receptionist', 'security'];
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function body(req, limit = 32000) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'JSON required.');
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) fail(413, 'Request too large.'); chunks.push(chunk); }
  let data; try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'Invalid JSON.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Expected an object.');
  if (req.authorizedSession) {
    const current = auth.session(req);
    if (!current || current.user.version !== req.authorizedSession.user.version) fail(401, 'Your account changed. Sign in again.');
  }
  return data;
}
function text(input, field, required = false, max = 120) {
  if (input[field] != null && typeof input[field] !== 'string') fail(400, `Invalid ${field}.`);
  const value = (input[field] || '').trim();
  if (value.length > max || (required && !value)) fail(400, `${field} ${required && !value ? 'is required' : 'is too long'}.`);
  return value;
}
function email(input) { const value = text(input, 'email'); if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) fail(400, 'Enter a valid email address.'); return value; }
function version(input, record) { if (!Number.isInteger(input.version) || input.version !== record.version) fail(409, 'This record has changed. Reload it before saving.'); }
const defaultAvailability={days:[],durationMinutes:30,bufferMinutes:0,capacity:1};
function employeeView(row) { return {...row, appointmentServices:JSON.parse(row.appointmentServices),availability:JSON.parse(row.availability)}; }
function validLocalDate(value) {
  if(typeof value!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function closureDatesFor(value) {
  if(!Array.isArray(value)||value.length>366||value.some(date=>!validLocalDate(date)))fail(400,'Provide up to 366 valid closure dates (YYYY-MM-DD).');
  return [...new Set(value)].sort();
}
function practitionerAvailability(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))fail(400,'Invalid practitioner availability.');
  const {days,durationMinutes,bufferMinutes,capacity}=value;
  if(!Number.isInteger(durationMinutes)||durationMinutes<5||durationMinutes>480||!Number.isInteger(bufferMinutes)||bufferMinutes<0||bufferMinutes>120||!Number.isInteger(capacity)||capacity<1||capacity>20)fail(400,'Invalid appointment duration, buffer or capacity.');
  if(!Array.isArray(days)||days.length>7)fail(400,'Provide up to seven working days.');
  const seen=new Set(),validTime=v=>typeof v==='string'&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v);
  const minutes=v=>Number(v.slice(0,2))*60+Number(v.slice(3));
  const normalized=days.map(day=>{
    if(!day||!Number.isInteger(day.weekday)||day.weekday<0||day.weekday>6||seen.has(day.weekday))fail(400,'Invalid or duplicate working day.');
    seen.add(day.weekday);
    const {start,end,breakStart='',breakEnd=''}=day;
    if(!validTime(start)||!validTime(end)||start>=end)fail(400,'Working hours must be within one day and end after starting.');
    if((breakStart||breakEnd)&&(!validTime(breakStart)||!validTime(breakEnd)||breakStart<start||breakStart>=breakEnd||breakEnd>end))fail(400,'Break must fall within working hours.');
    if(!(typeof breakStart==='string'&&typeof breakEnd==='string'))fail(400,'Invalid break.');
    const longest=breakStart?Math.max(minutes(breakStart)-minutes(start),minutes(end)-minutes(breakEnd)):minutes(end)-minutes(start);
    if(longest<durationMinutes)fail(400,'At least one appointment must fit within each configured working day.');
    return {weekday:day.weekday,start,end,breakStart,breakEnd};
  }).sort((a,b)=>a.weekday-b.weekday);
  const result={days:normalized,durationMinutes,bufferMinutes,capacity};
  if(value.overrides!==undefined){
    if(!Array.isArray(value.overrides)||value.overrides.length>366)fail(400,'Provide up to 366 date overrides.');
    const dates=new Set();
    result.overrides=value.overrides.map(override=>{
      if(!override||!validLocalDate(override.date)||dates.has(override.date)||typeof override.closed!=='boolean')fail(400,'Invalid or duplicate availability override.');
      dates.add(override.date);
      if(override.closed)return {date:override.date,closed:true};
      const {start,end,breakStart='',breakEnd=''}=override;
      const hours=practitionerAvailability({days:[{weekday:0,start,end,breakStart,breakEnd}],durationMinutes,bufferMinutes,capacity}).days[0];
      return {date:override.date,closed:false,start:hours.start,end:hours.end,breakStart:hours.breakStart,breakEnd:hours.breakEnd};
    }).sort((a,b)=>a.date.localeCompare(b.date));
  }
  return result;
}
function employee(input, previous) {
  const bookable=input.bookable===undefined?(previous?.bookable||0):input.bookable;
  if(![true,false,0,1].includes(bookable))fail(400,'Invalid bookable practitioner setting.');
  const consultationRoom=input.consultationRoom===undefined?(previous?.consultationRoom||''):text(input,'consultationRoom');
  const raw=input.appointmentServices===undefined?JSON.parse(previous?.appointmentServices||'[]'):input.appointmentServices;
  if(!Array.isArray(raw)||raw.length>20||raw.some(v=>typeof v!=='string'||!v.trim()||v.trim().length>80))fail(400,'Provide up to 20 appointment services of 1–80 characters.');
  const unique=new Map();for(const value of raw){const label=value.trim(),key=label.toLowerCase();if(!unique.has(key))unique.set(key,label);}
  const services=[...unique.values()];
  if(bookable&&(!consultationRoom||!services.length))fail(400,'A bookable practitioner needs a consultation room and at least one appointment service.');
  const previousAvailability=JSON.parse(previous?.availability||JSON.stringify(defaultAvailability));
  let requestedAvailability=input.availability===undefined?previousAvailability:input.availability;
  if(requestedAvailability&&typeof requestedAvailability==='object'&&!Array.isArray(requestedAvailability)&&requestedAvailability.overrides===undefined&&previousAvailability.overrides!==undefined)requestedAvailability={...requestedAvailability,overrides:previousAvailability.overrides};
  const availability=practitionerAvailability(requestedAvailability);
  return { name:text(input,'name',true),email:email(input),phone:text(input,'phone'),department:text(input,'department'),location:text(input,'location'),bookable:Number(bookable),consultationRoom,appointmentServices:JSON.stringify(services),availability:JSON.stringify(availability) };
}
function visitor(input, previous) {
  const hostId = text(input, 'hostId', true);
  const host = get('SELECT * FROM employees WHERE id=?', hostId);
  if (!host || (!host.active && previous?.hostId !== hostId)) fail(400, 'Select an active employee as host.');
  const sameHost = previous?.hostId === hostId;
  const category = text(input, 'category') || 'Visitor';
  const configuration = settings();
  if (!configuration.categories.includes(category)) fail(400, 'Invalid visitor category.');
  if (input.escortRequired != null && typeof input.escortRequired !== 'boolean' && ![0, 1].includes(input.escortRequired)) fail(400, 'Invalid escort requirement.');
  if (input.inductionAccepted != null && typeof input.inductionAccepted !== 'boolean') fail(400, 'Invalid induction acknowledgement.');
  const expectedDeparture = input.expectedDeparture ? iso(input.expectedDeparture, 'expected departure') : null;
  if (expectedDeparture && expectedDeparture <= (previous?.checkedIn || now())) fail(400, 'Expected departure must be after check-in.');
  const inductionAcceptedAt = input.inductionAccepted == null ? (previous?.inductionAcceptedAt || null) : input.inductionAccepted ? (previous?.inductionAcceptedAt || now()) : null;
  const escortRequired = input.escortRequired == null ? Number(previous?.escortRequired || 0) : Number(!!input.escortRequired);
  const record = { name: text(input, 'name', true), company: text(input, 'company'), email: email(input), phone: text(input, 'phone'), hostId, host: sameHost ? previous.host : host.name, department: sameHost ? previous.department : host.department, purpose: text(input, 'purpose', true), category, vehicle: text(input, 'vehicle'), destination: text(input, 'destination'), expectedDeparture, badgeCode: previous?.badgeCode || null, escortRequired, escortName: text(input, 'escortName'), inductionAcceptedAt, assistanceNotes: text(input, 'assistanceNotes', false, 500), notes: text(input, 'notes', false, 500) };
  for (const field of configuration.requiredFields) if (!record[field]) fail(400, `${field} is required by workspace settings.`);
  return record;
}
function profileFor(record, preferredId = null) {
  let profile = preferredId ? get('SELECT * FROM visitor_profiles WHERE id=?', preferredId) : null;
  if (!profile && record.email) profile = get('SELECT * FROM visitor_profiles WHERE email=? COLLATE NOCASE', record.email);
  if (!profile && record.phone) profile = get('SELECT * FROM visitor_profiles WHERE phone=?', record.phone);
  if (!profile) {
    const id = randomUUID(), at = now();
    run('INSERT INTO visitor_profiles(id,name,company,email,phone,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)', id, record.name, record.company, record.email, record.phone, at, at);
    profile = get('SELECT * FROM visitor_profiles WHERE id=?', id);
  } else {
    run('UPDATE visitor_profiles SET name=?,company=?,email=?,phone=?,version=version+1,updatedAt=? WHERE id=?', record.name, record.company, record.email, record.phone, now(), profile.id);
    profile = get('SELECT * FROM visitor_profiles WHERE id=?', profile.id);
  }
  return profile;
}
function appointment(input, previous) {
  const record = visitor(input, previous);
  const scheduledFor = iso(input.scheduledFor, 'scheduled time');
  const expectedEnd = input.expectedEnd ? iso(input.expectedEnd, 'expected end') : null;
  if (expectedEnd && expectedEnd <= scheduledFor) fail(400, 'Expected end must be after the scheduled time.');
  return { ...record, expectedDeparture: null, badgeCode: null, scheduledFor, expectedEnd };
}
const visitValues = record => [record.name, record.company, record.email, record.phone, record.hostId, record.host, record.department, record.purpose, record.category, record.vehicle, record.destination, record.expectedDeparture, record.badgeCode, record.escortRequired, record.escortName, record.inductionAcceptedAt, record.assistanceNotes, record.notes];
// The supported institution zones use fixed UTC offsets in the demo scheduling window.
const appointmentOffset=()=>appointmentZones[settings().appointmentTimeZone]??120;
const localDate=value=>new Date(new Date(value).getTime()+appointmentOffset()*60000).toISOString().slice(0,10);
const localTime=(date,minutes)=>new Date(Date.parse(date+'T00:00:00Z')+(minutes-appointmentOffset())*60000).toISOString();
const clockMinutes=value=>Number(value.slice(0,2))*60+Number(value.slice(3));
function slotDate(date){
  if(!validLocalDate(date))fail(400,'Select a valid appointment date.');
  const today=localDate(now()),last=localDate(Date.now()+90*86400000);
  if(date<today||date>last)fail(400,'Choose a date within the next 90 days.');
}
function slotsFor(host,date,excludeId=''){
  slotDate(date);
  const configuration=settings();
  if(!host.active||!host.bookable||configuration.closureDates.includes(date))return [];
  const availability=JSON.parse(host.availability),exception=availability.overrides?.find(x=>x.date===date);
  if(exception?.closed)return [];
  const hours=exception||availability.days.find(x=>x.weekday===new Date(date+'T00:00:00Z').getUTCDay());
  if(!hours)return [];
  const {durationMinutes,bufferMinutes,capacity}=availability;
  const segments=hours.breakStart?[[clockMinutes(hours.start),clockMinutes(hours.breakStart)],[clockMinutes(hours.breakEnd),clockMinutes(hours.end)]]:[[clockMinutes(hours.start),clockMinutes(hours.end)]];
  const dayStart=localTime(date,0),dayEnd=localTime(date,1440);
  const bookings=all("SELECT a.id,a.hostId,a.scheduledFor,a.expectedEnd,a.slotBuffer,a.slotManaged,e.consultationRoom FROM appointments a JOIN employees e ON e.id=a.hostId WHERE a.status IN ('expected','arrived') AND a.id<>? AND (a.hostId=? OR (e.consultationRoom<>'' AND lower(e.consultationRoom)=lower(?))) AND a.scheduledFor<? AND (a.expectedEnd IS NULL OR a.expectedEnd>=?)",excludeId,host.id,host.consultationRoom,dayEnd,new Date(Date.parse(dayStart)-120*60000).toISOString());
  const slots=[];
  for(const [start,end] of segments)for(let minute=start;minute+durationMinutes<=end;minute+=durationMinutes+bufferMinutes){
    const from=localTime(date,minute),to=localTime(date,minute+durationMinutes),occupiedUntil=Date.parse(to)+bufferMinutes*60000;
    if(from<=now())continue;
    let used=0,blocked=false;
    for(const booking of bookings){
      const existingStart=Date.parse(booking.scheduledFor);
      const existingEnd=booking.expectedEnd?Date.parse(booking.expectedEnd):existingStart+durationMinutes*60000;
      if(existingStart>=occupiedUntil||existingEnd+(booking.slotBuffer||0)*60000<=Date.parse(from))continue;
      if(booking.hostId===host.id&&booking.slotManaged&&booking.scheduledFor===from&&booking.expectedEnd===to)used++;else blocked=true;
    }
    if(!blocked&&used<capacity)slots.push({hostId:host.id,practitioner:host.name,room:host.consultationRoom,scheduledFor:from,expectedEnd:to,remaining:capacity-used});
  }
  return slots;
}
function enforceSlot(record,previous,force=false){
  requireModule('appointmentsEnabled');
  const host=get('SELECT * FROM employees WHERE id=?',record.hostId);
  const config=settings();
  const managed=force||!!previous?.slotManaged||((config.institutionType==='healthcare'||configuredModule('publicBookingEnabled',config))&&!!host?.bookable);
  if(!managed)return {managed:0,buffer:0};
  if(!host?.active||!host.bookable||!JSON.parse(host.appointmentServices).includes(record.purpose))fail(400,'Select a bookable practitioner and assigned appointment service.');
  const slot=slotsFor(host,localDate(record.scheduledFor),previous?.id||'').find(x=>x.scheduledFor===record.scheduledFor);
  if(!slot)fail(409,'That appointment slot is no longer available. Select another time.');
  if(record.expectedEnd&&record.expectedEnd!==slot.expectedEnd)fail(400,'Appointment end must match the selected slot.');
  record.expectedEnd=slot.expectedEnd;record.destination=host.consultationRoom;
  return {managed:1,buffer:JSON.parse(host.availability).bufferMinutes};
}
function confirmationAvailable(row){return !!row&&Date.now()-Date.parse(row.createdAt)<30*60000;}
function bookingConfirmation(row){return {notificationVerificationAvailable:appointmentMessagingEnabled()&&!!row.notificationConsentAt,notificationVerified:verifiedPhone(row),reference:row.id,practitioner:row.host,service:row.purpose,scheduledFor:row.scheduledFor,expectedEnd:row.expectedEnd,room:row.destination,status:row.status};}
function requirePublicBooking(){const config=settings();if(!configuredModule('publicBookingEnabled',config))fail(403,'Public demo booking is disabled. Contact reception.');}
function limitPublicBooking(req,res,write){const key=req.socket.remoteAddress||'local',at=Date.now();for(const [k,v] of publicBookingRequests)if(v.until<=at)publicBookingRequests.delete(k);const entry=publicBookingRequests.get(key)||{until:at+60000,reads:0,writes:0};const field=write?'writes':'reads';if(++entry[field]>(write?12:120)){res.setHeader('Retry-After',Math.max(1,Math.ceil((entry.until-at)/1000)));fail(429,'Too many booking requests. Contact reception.');}publicBookingRequests.set(key,entry);}
const appointmentValues = record => [record.name, record.company, record.email, record.phone, record.hostId, record.host, record.department, record.purpose, record.category, record.vehicle, record.destination, record.escortRequired, record.escortName, record.inductionAcceptedAt, record.assistanceNotes, record.notes, record.scheduledFor, record.expectedEnd];
function visible(record, user) {
  const { requestKey, bookingRequestHash, bookingPayloadHash, ...result } = record;
  if (!operators.includes(user.role)) { delete result.notes; if (user.role === 'host') delete result.assistanceNotes; if (user.role === 'security') { delete result.email; delete result.phone; } }
  return result;
}
function findVisitor(id, user) { const record = get('SELECT * FROM visitors WHERE id=?', id); if (!record || (user.role === 'host' && record.hostId !== user.employeeId)) fail(404, 'Visitor not found.'); return record; }
function iso(value, label) { if (!value || !Number.isFinite(Date.parse(value))) fail(400, `Invalid ${label}.`); return new Date(value).toISOString(); }
function queryVisitors(params, user) {
  const conditions = [], args = [];
  const add = (sql, ...values) => { conditions.push(sql); args.push(...values); };
  if (user.role === 'host') add('hostId=?', user.employeeId || '');
  const q = (params.get('q') || '').trim();
  if (q.length > 120) fail(400, 'Search is too long.');
  if (q) {
    const fields = ['name', 'company', 'host', 'purpose', ...(user.role === 'security' ? [] : ['email', 'phone'])];
    add(`(${fields.map(field => `instr(lower(${field}),lower(?)) > 0`).join(' OR ')})`, ...fields.map(() => q));
  }
  const status = params.get('status') || 'all';
  if (!['all', 'inside', 'out'].includes(status)) fail(400, 'Invalid status.');
  if (status !== 'all') add(`checkedOut IS ${status === 'inside' ? '' : 'NOT '}NULL`);
  for (const field of ['hostId', 'company', 'department', 'purpose']) if (params.get(field)) add(`${field}=?`, params.get(field));
  const from = params.get('from') ? iso(params.get('from'), 'start date') : null;
  const to = params.get('to') ? iso(params.get('to'), 'end date') : null;
  if (from && to && from >= to) fail(400, 'End date must be on or after start date.');
  if (params.get('view') === 'dashboard') {
    if (!from || !to) fail(400, 'Dashboard date boundaries required.');
    add('((checkedIn >= ? AND checkedIn < ?) OR checkedOut IS NULL)', from, to);
  } else { if (from) add('checkedIn >= ?', from); if (to) add('checkedIn < ?', to); }
  const sorts = { newest: 'checkedIn DESC, id', oldest: 'checkedIn ASC, id', name: 'name COLLATE NOCASE, id', host: 'host COLLATE NOCASE, id', checkout: 'checkedOut DESC, id', duration: '(julianday(COALESCE(checkedOut,CURRENT_TIMESTAMP))-julianday(checkedIn)) DESC, id' };
  const sort = params.get('sort') || 'newest';
  if (!sorts[sort]) fail(400, 'Invalid sort order.');
  return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', args, order: sorts[sort] };
}
function pageNumber(params) { const page = Number(params.get('page') || 1); if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) fail(400, 'Invalid page.'); return page; }
function queueService(input,previous) {
  const prefix = text(input, 'prefix', true, 6).toUpperCase();
  if (!/^[A-Z0-9]{1,6}$/.test(prefix)) fail(400, 'Queue prefix must contain 1Ã¢â‚¬â€œ6 letters or numbers.');
  if (!Number.isInteger(input.estimatedMinutes) || input.estimatedMinutes < 1 || input.estimatedMinutes > 480) fail(400, 'Estimated service time must be 1Ã¢â‚¬â€œ480 minutes.');
  if (typeof input.active !== 'boolean' || typeof input.priorityEnabled !== 'boolean') fail(400, 'Invalid queue service options.');
  const acceptingTickets=input.acceptingTickets===undefined?true:input.acceptingTickets;if(typeof acceptingTickets!=='boolean')fail(400,'Invalid queue availability.');
  const maxWaiting=input.maxWaiting===undefined?100:input.maxWaiting,slaMinutes=input.slaMinutes===undefined?30:input.slaMinutes;if(!Number.isInteger(maxWaiting)||maxWaiting<1||maxWaiting>10000)fail(400,'Maximum waiting capacity must be 1â€“10,000.');if(!Number.isInteger(slaMinutes)||slaMinutes<1||slaMinutes>1440)fail(400,'Service level threshold must be 1â€“1,440 minutes.');
  const opensAt=input.opensAt===undefined?previous?.opensAt||'':text(input,'opensAt');
  const closesAt=input.closesAt===undefined?previous?.closesAt||'':text(input,'closesAt');
  if((opensAt||closesAt)&&(!/^([01]\d|2[0-3]):[0-5]\d$/.test(opensAt)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(closesAt)||opensAt===closesAt))fail(400,'Enter distinct opening and closing times, or clear both.');
  return { name: text(input, 'name', true), description: text(input, 'description', false, 500), prefix, active: Number(input.active), acceptingTickets:Number(acceptingTickets), pausedReason:acceptingTickets?'':text(input,'pausedReason',false,300), maxWaiting, slaMinutes, estimatedMinutes: input.estimatedMinutes, priorityEnabled: Number(input.priorityEnabled),opensAt,closesAt };
}
function intakeOpen(service){if(!service.opensAt||!service.closesAt)return true;const time=new Date(Date.now()+appointmentOffset()*60000).toISOString().slice(11,16);return service.opensAt<service.closesAt?time>=service.opensAt&&time<service.closesAt:time>=service.opensAt||time<service.closesAt;}
function pngLogo(value){
  if(value==='')return '';
  if(typeof value!=='string'||value.length>22000||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))fail(400,'Use a PNG logo no larger than 16 KB.');
  const bytes=Buffer.from(value.slice(22),'base64');
  if(bytes.length>16384||bytes.length<45||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR'||bytes.toString('ascii',bytes.length-8,bytes.length-4)!=='IEND'||[bytes.readUInt32BE(16),bytes.readUInt32BE(20)].some(n=>n<1||n>512))fail(400,'Use a valid PNG logo up to 512×512 pixels.');
  return value;
}
function identity(value) { const normalized = String(value || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase(); return normalized ? { hash: createHash('sha256').update(normalized).digest('hex'), last4: normalized.slice(-4) } : { hash: null, last4: '' }; }
function healthcareTicketReceipt(ticket){return {id:ticket.id,ticketNumber:ticket.ticketNumber,status:ticket.status,estimatedWaitMinutes:ticket.estimatedWaitMinutes,trackingToken:ticket.trackingToken};}
function publicTicket(row) { const { identificationHash, consentNoticeHash, trackingTokenHash, notes, requestKey, ...ticket } = row; return ticket; }
function queueNotification(ticket,event,message){if(!notificationProvider.configured||!ticket.notificationConsentAt||!ticket.phone)return;const at=now();run('INSERT INTO queue_notifications(id,ticketId,event,destination,message,nextAttemptAt,createdAt) VALUES(?,?,?,?,?,?,?)',randomUUID(),ticket.id,event,ticket.phone,message.slice(0,500),at,at);}
function verifiedPhone(appointment){
  if(!appointment||!appointmentMessagingEnabled()||!appointment.notificationConsentAt||!appointment.phone)return false;
  return !!get('SELECT appointmentId FROM appointment_contact_verification WHERE appointmentId=? AND fingerprint=? AND verifiedAt IS NOT NULL',appointment.id,phoneFingerprint(appointment.id,appointment.phone));
}
function appointmentNotification(appointment,event,message,due=now()){
  if(!verifiedPhone(appointment))return;
  run('INSERT INTO appointment_notifications(id,appointmentId,event,destination,message,nextAttemptAt,createdAt) VALUES(?,?,?,?,?,?,?)',randomUUID(),appointment.id,event,appointment.phone,message.slice(0,500),due,now());
}
function scheduleAppointmentReminder(appointment){
  run("DELETE FROM appointment_notifications WHERE appointmentId=? AND event='appointment.reminder' AND status='pending'",appointment.id);
  if(appointment.status!=='expected'||Date.parse(appointment.scheduledFor)<Date.now()+60*60000)return;
  const next=new Date(Math.max(Date.now()+1000,Date.parse(appointment.scheduledFor)-24*3600000)).toISOString();
  appointmentNotification(appointment,'appointment.reminder','Reminder: you have an upcoming appointment. Contact reception with your reference for details.',next);
}
let notificationProcessing=false;
async function processQueueNotifications(){if(notificationProcessing||!notificationProvider.configured)return;notificationProcessing=true;try{for(const table of ['queue_notifications','appointment_notifications'])for(const item of all(`SELECT * FROM ${table} WHERE status='pending' AND nextAttemptAt<=? ORDER BY createdAt LIMIT 10`,now())){try{if(table==='appointment_notifications'){const appointment=get('SELECT * FROM appointments WHERE id=?',item.appointmentId);if(!verifiedPhone(appointment)||appointment.phone!==item.destination||(item.event==='appointment.reminder'&&(appointment.status!=='expected'||Date.parse(appointment.scheduledFor)<=Date.now()))){run("DELETE FROM appointment_notifications WHERE id=? AND status='pending'",item.id);continue;}}const reference=item.ticketId||item.appointmentId,result=await notificationProvider.send({channel:'sms',destination:item.destination,message:item.message,event:item.event,reference});run(`UPDATE ${table} SET status='sent',attempts=attempts+1,providerReference=?,lastError='',sentAt=? WHERE id=?`,result.reference,now(),item.id);}catch(error){const attempts=item.attempts+1,failed=error?.permanent||attempts>=5,next=new Date(Date.now()+Math.min(60,2**attempts)*60000).toISOString();run(`UPDATE ${table} SET status=?,attempts=?,nextAttemptAt=?,lastError=? WHERE id=?`,failed?'failed':'pending',attempts,next,String(error?.message||'Delivery failed').slice(0,300),item.id);}}}finally{notificationProcessing=false;if(notificationProvider.configured&&(get("SELECT id FROM queue_notifications WHERE status='pending' AND nextAttemptAt<=? LIMIT 1",now())||get("SELECT id FROM appointment_notifications WHERE status='pending' AND nextAttemptAt<=? LIMIT 1",now())))setTimeout(()=>void processQueueNotifications(),0);}}
function trackingStatus(ticket){const service=get('SELECT name,estimatedMinutes FROM queue_services WHERE id=?',ticket.serviceId);let position=0;if(ticket.status==='waiting')position=get("SELECT COUNT(*) count FROM queue_tickets WHERE serviceId=? AND status='waiting' AND (priority>? OR (priority=? AND checkedInAt<?))",ticket.serviceId,ticket.priority,ticket.priority,ticket.checkedInAt).count+1;const activeAhead=get("SELECT COUNT(*) count FROM queue_tickets WHERE serviceId=? AND status IN ('called','serving')",ticket.serviceId).count;return {id:ticket.id,ticketNumber:ticket.ticketNumber,service:service.name,status:ticket.status,desk:ticket.desk,position,estimatedWaitMinutes:ticket.status==='waiting'?Math.max(0,(position-1+activeAhead)*service.estimatedMinutes):0,checkedInAt:ticket.checkedInAt,calledAt:ticket.calledAt,completedAt:ticket.completedAt};}
function createQueueTicket(input, actor = null, source = 'kiosk', linkedVisitId = null) {
  requireModule('queueEnabled');
  if(!['kiosk','remote','staff'].includes(source))fail(400,'Invalid queue source.');
  const service = get('SELECT * FROM queue_services WHERE id=? AND active=1 AND acceptingTickets=1', text(input, 'serviceId', true)); if (!service) fail(409, 'That service is not currently accepting tickets.');
  const name = text(input, 'name', true), phone = text(input, 'phone'), method = text(input, 'verificationMethod') || 'manual';
  if(input.notificationConsent!==undefined&&typeof input.notificationConsent!=='boolean')fail(400,'Invalid notification consent.');if(input.notificationConsent===true&&!notificationProvider.configured)fail(503,'Mobile queue updates are not configured.');if(input.notificationConsent===true&&!phone)fail(400,'A mobile number is required for queue updates.');
  if (!['manual', 'card', 'camera', 'biometric'].includes(method)) fail(400, 'Invalid verification method.');
  const requestKey = text(input, 'requestKey', true); if (!/^[a-f0-9-]{36}$/.test(requestKey)) fail(400, 'Invalid queue request key.');
  const trackingToken=text(input,'trackingToken')||randomUUID();if(!/^[a-f0-9-]{36}$/.test(trackingToken))fail(400,'Invalid tracking token.');const trackingTokenHash=createHash('sha256').update(trackingToken).digest('hex');
  const existing = get('SELECT * FROM queue_tickets WHERE requestKey=?', requestKey); if (existing) {if(existing.trackingTokenHash!==trackingTokenHash)fail(409,'This queue request was already completed.');return {...publicTicket(existing),trackingToken};}
  if(!intakeOpen(service))fail(409,'The queue is outside intake hours. Ask reception for assistance.');
  if (['camera', 'biometric'].includes(method) && input.biometricConsent !== true) fail(400, 'Explicit biometric consent is required.');
  const identification = identity(input.identification);
  if(method==='biometric'){const token=text(input,'biometricToken',true),verification=biometricVerifications.get(token);if(!verification||verification.expiresAt<Date.now()||verification.identificationHash!==identification.hash)fail(400,'Biometric verification has expired or is invalid.');biometricVerifications.delete(token);}
  const healthcare=settings().institutionType==='healthcare';
  if(healthcare&&(method!=='manual'||identification.hash))fail(400,'Healthcare demo uses manual reception assistance only; do not submit identification or biometrics.');
  if(healthcare&&input.priority===true){
    if(!actor||!operators.includes(actor.role))fail(403,'Priority is assigned by authorised reception staff.');
    if(!service.priorityEnabled)fail(400,'Priority is disabled for this service.');
    text(input,'priorityReason',true,300);
  }
  const priority = service.priorityEnabled && input.priority === true ? 10 : 0, id = randomUUID(), at = now(), businessDate = at.slice(0, 10);
  const ahead = get("SELECT COUNT(*) count FROM queue_tickets WHERE serviceId=? AND status IN ('waiting','called','serving')", service.id).count;
  const estimatedWaitMinutes = ahead * service.estimatedMinutes, consentReceiptId = ['camera','biometric'].includes(method) ? randomUUID() : null;
  const consentNoticeHash = consentReceiptId ? createHash('sha256').update(settings().biometricNotice).digest('hex') : null;
  const issue = () => {
    if(get("SELECT COUNT(*) count FROM queue_tickets WHERE serviceId=? AND status='waiting'",service.id).count>=service.maxWaiting)fail(409,'This queue is currently full. Ask reception for assistance.');
    run('INSERT INTO queue_counters(serviceId,businessDate,value) VALUES(?,?,1) ON CONFLICT(serviceId,businessDate) DO UPDATE SET value=value+1', service.id, businessDate);
    const number = get('SELECT value FROM queue_counters WHERE serviceId=? AND businessDate=?', service.id, businessDate).value, ticketNumber = `${service.prefix}-${String(number).padStart(3, '0')}`;
    run('INSERT INTO queue_tickets(id,ticketNumber,serviceId,name,phone,source,identificationHash,identificationLast4,verificationMethod,biometricConsentAt,photoConsentAt,notificationConsentAt,consentReceiptId,consentNoticeHash,estimatedWaitMinutes,trackingTokenHash,priority,checkedInAt,requestKey) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, ticketNumber, service.id, name, phone, source, identification.hash, identification.last4, method, ['camera','biometric'].includes(method) ? at : null, method === 'camera' ? at : null, input.notificationConsent===true?at:null, consentReceiptId, consentNoticeHash, estimatedWaitMinutes, trackingTokenHash, priority, at, requestKey);
    if (linkedVisitId) run('UPDATE queue_tickets SET visitorId=? WHERE id=?', linkedVisitId, id);
    queueNotification(get('SELECT * FROM queue_tickets WHERE id=?',id),'joined',`Ticket ${ticketNumber} joined ${service.name}. Estimated wait ${estimatedWaitMinutes} minutes.`);
    run('INSERT INTO queue_events(ticketId,at,actorId,actorName,action,details) VALUES(?,?,?,?,?,?)', id, at, actor?.id || null, actor?.name || (source==='remote'?'Remote visitor':'Self-service kiosk'), 'queue.joined', JSON.stringify({ serviceId: service.id, method, priority: !!priority, source }));
    audit(actor, 'queue.joined', id, { serviceId: service.id, method, source, selfService: !actor, ...(healthcare&&priority?{priorityReason:text(input,'priorityReason',true,300)}:{}) });
  };
  // A linked visit is created inside the caller's transaction; ordinary queue joins retain their own transaction.
  if (linkedVisitId) issue(); else transaction(issue);
  return {...publicTicket(get('SELECT * FROM queue_tickets WHERE id=?', id)),trackingToken};
}
const patientRetentionPilotEnabled=process.env.PATIENT_RETENTION_PILOT_ENABLED==='1';
function eligiblePatientAppointments(cutoff){
  return all(`SELECT a.id,a.profileId FROM appointments a LEFT JOIN visitors v ON v.id=a.visitorId
    WHERE a.category='Patient' AND a.anonymizedAt IS NULL AND a.scheduledFor<?
      AND ((a.status IN ('cancelled','no_show') AND a.updatedAt<?)
        OR (a.status='arrived' AND v.checkedOut<? AND NOT EXISTS
          (SELECT id FROM queue_tickets WHERE visitorId=v.id AND status IN ('waiting','called','serving'))))
    ORDER BY a.scheduledFor,a.id`,cutoff,cutoff,cutoff);
}
function scrubUnusedVisitorProfile(profileId,at){
  if(!profileId||get('SELECT id FROM visitors WHERE profileId=? AND anonymizedAt IS NULL LIMIT 1',profileId)||get('SELECT id FROM appointments WHERE profileId=? AND anonymizedAt IS NULL LIMIT 1',profileId))return;
  run("UPDATE visitor_profiles SET name='Anonymised visitor',company='',email='',phone='',anonymizedAt=?,version=version+1,updatedAt=? WHERE id=? AND anonymizedAt IS NULL",at,at,profileId);
}
function applyPatientRetention(actor){
  const cutoff=new Date(Date.now()-settings().retentionDays*86400000).toISOString(),at=now();
  return transaction(()=>{
    const rows=eligiblePatientAppointments(cutoff);
    for(const row of rows){
      run('DELETE FROM appointment_notifications WHERE appointmentId=?',row.id);
      run('DELETE FROM appointment_contact_verification WHERE appointmentId=?',row.id);
      // Preserve appointment IDs, workflow history and aggregate reporting; discard customer-contact and receipt data.
      run("UPDATE appointments SET profileId=NULL,name='Anonymised appointment',company='',email='',phone='',vehicle='',escortName='',assistanceNotes='',notes='',bookingRequestHash=NULL,bookingPayloadHash=NULL,notificationConsentAt=NULL,anonymizedAt=?,updatedAt=?,version=version+1 WHERE id=?",at,at,row.id);
    }
    for(const profileId of new Set(rows.map(row=>row.profileId)))scrubUnusedVisitorProfile(profileId,at);
    audit(actor,'retention.appointments_applied','',{count:rows.length,cutoff});
    return {anonymized:rows.length,cutoff};
  });
}
function applyRetention(actor = null, kind = 'manual') {
  const configuration = settings(), cutoff = new Date(Date.now() - configuration.retentionDays * 86400000).toISOString(), ids = all('SELECT id,profileId FROM visitors WHERE checkedOut IS NOT NULL AND checkedOut<? AND anonymizedAt IS NULL', cutoff), at = now();
  const queueCutoff = new Date(Date.now() - configuration.queueRetentionDays * 86400000).toISOString();
  const queueIds = all("SELECT id FROM queue_tickets WHERE completedAt IS NOT NULL AND completedAt<? AND anonymizedAt IS NULL", queueCutoff);
  transaction(() => {
    for (const row of ids) run("UPDATE visitors SET name='Anonymised visitor',company='',email='',phone='',vehicle='',badgeCode=NULL,escortName='',assistanceNotes='',notes='',anonymizedAt=?,version=version+1 WHERE id=?", at, row.id);
    for (const profileId of new Set(ids.map(row=>row.profileId)))scrubUnusedVisitorProfile(profileId,at);
    for (const row of queueIds){run('DELETE FROM queue_notifications WHERE ticketId=?',row.id);run("UPDATE queue_tickets SET name='Anonymised queue visitor',phone='',identificationHash=NULL,identificationLast4='',notificationConsentAt=NULL,consentReceiptId=NULL,consentNoticeHash=NULL,trackingTokenHash=NULL,anonymizedAt=?,version=version+1 WHERE id=?", at, row.id);}
    run("INSERT INTO metadata(key,value) VALUES('last-retention-run',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", at);
    audit(actor, 'retention.applied', '', { count: ids.length, queueCount: queueIds.length, cutoff, queueCutoff, retentionDays: configuration.retentionDays, queueRetentionDays: configuration.queueRetentionDays, kind });
  });
  return { anonymized: ids.length, queueAnonymized: queueIds.length, cutoff, queueCutoff };
}
const failedLogins = new Map();
const kioskRequests = new Map();
const trackingRequests = new Map();
const remoteQueueRequests = new Map();
const publicBookingRequests = new Map();
const appointmentKioskRequests = new Map();
const dummyHash = await passwordHash('unavailable-account-dummy-password');
const angularRoot = path.join(root, 'client', 'dist', 'client', 'browser');
const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ico': 'image/x-icon', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy','camera=(self), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  res.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(req.url, 'http://localhost'), route = url.pathname;
    const host = (req.headers.host || '').toLowerCase(), origin = req.headers.origin;
    if (!loopbackHost.test(host) && !allowedHosts.has(host)) fail(403, 'Invalid host.');
    const write = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method);
    const trustedOrigin = hosted ? configuredOrigin : `http://${host}`;
    if (write && ((hosted ? origin !== trustedOrigin : origin && origin !== trustedOrigin) || req.headers['sec-fetch-site'] === 'cross-site')) fail(403, 'Untrusted origin.');
    if (req.method === 'GET' && !route.startsWith('/api/')) {
      const requested = route === '/' ? 'index.html' : route.slice(1);
      if (/^[a-zA-Z0-9._/-]+$/.test(requested) && !requested.split('/').includes('..')) {
        const file = path.resolve(angularRoot, requested);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) { const type = contentTypes[path.extname(file)] || 'application/octet-stream'; res.writeHead(200, { 'Content-Type': `${type}${type.startsWith('text/') ? '; charset=utf-8' : ''}`, 'Cache-Control': requested === 'index.html' ? 'no-cache' : 'public, max-age=31536000, immutable' }); return res.end(fs.readFileSync(file)); }
        if (!path.extname(requested)) { const index = path.join(angularRoot, 'index.html'); if (fs.existsSync(index)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(index)); } }
      }
      fail(404, 'Angular application asset not found. Run npm.cmd run build.');
    }
    if (route === '/api/health' && req.method === 'GET') { get('SELECT 1'); return json(res, 200, { status: 'ok' }); }
    if (route === '/api/auth/session' && req.method === 'GET') { const session = auth.session(req); return json(res, 200, { setupRequired: !get('SELECT id FROM users LIMIT 1'), setupKeyRequired: hosted, user: session?.user || null, csrf: session?.csrf || null, settings: publicSettings(settings()) }); }
    if (route.startsWith('/api/kiosk/') || route.startsWith('/api/public/queue/')) requireModule('queueEnabled');
    if(route.startsWith('/api/public/booking/')){
      requirePublicBooking();limitPublicBooking(req,res,write);
      if(route==='/api/public/booking/config'&&req.method==='GET'){
        const c=settings(),practitioners=all('SELECT id,name,consultationRoom,appointmentServices FROM employees WHERE active=1 AND bookable=1 ORDER BY name').map(row=>({id:row.id,name:row.name,room:row.consultationRoom,services:JSON.parse(row.appointmentServices)}));
        return json(res,200,{organisationName:c.organisationName,siteName:c.siteName,privacyNotice:c.privacyNotice,institutionType:c.institutionType,notificationVerificationAvailable:appointmentMessagingEnabled(),practitioners,today:localDate(now()),lastDate:localDate(Date.now()+90*86400000),timezone:c.appointmentTimeZone,utcOffsetMinutes:appointmentZones[c.appointmentTimeZone]});
      }
      if(route==='/api/public/booking/slots'&&req.method==='GET'){
        const date=url.searchParams.get('date'),service=url.searchParams.get('service'),hostId=url.searchParams.get('hostId')||'';
        slotDate(date);if(!service||service.length>80)fail(400,'Select a service.');
        const hosts=all('SELECT * FROM employees WHERE active=1 AND bookable=1').filter(h=>(!hostId||h.id===hostId)&&JSON.parse(h.appointmentServices).includes(service));
        return json(res,200,hosts.flatMap(h=>slotsFor(h,date)).sort((a,b)=>a.scheduledFor.localeCompare(b.scheduledFor)));
      }
      if(route==='/api/public/booking/lookup'&&req.method==='POST'){
        const input=await body(req),reference=text(input,'reference').toLowerCase(),requestKey=text(input,'requestKey');
        if(!/^[a-f0-9-]{36}$/.test(reference)||!/^[a-f0-9-]{36}$/.test(requestKey))fail(404,'A recent confirmation could not be found. Ask reception.');
        const row=get('SELECT * FROM appointments WHERE id=? AND bookingRequestHash=?',reference,createHash('sha256').update(requestKey).digest('hex'));
        if(!confirmationAvailable(row))fail(404,'A recent confirmation could not be found. Ask reception.');
        return json(res,200,bookingConfirmation(row));
      }
      if(['/api/public/booking/verify/start','/api/public/booking/verify/confirm'].includes(route)&&req.method==='POST'){
        if(!appointmentMessagingEnabled())fail(503,'Appointment mobile verification is unavailable.');
        const input=await body(req),reference=text(input,'reference'),requestKey=text(input,'requestKey');
        const appointment=get('SELECT * FROM appointments WHERE id=? AND bookingRequestHash=?',reference,createHash('sha256').update(requestKey).digest('hex'));
        if(!confirmationAvailable(appointment)||appointment.status!=='expected'||!appointment.notificationConsentAt||!appointment.phone)fail(404,'Verification is unavailable. Ask reception.');
        const fingerprint=phoneFingerprint(appointment.id,appointment.phone),existing=get('SELECT * FROM appointment_contact_verification WHERE appointmentId=?',appointment.id);
        if(existing?.verifiedAt&&existing.fingerprint===fingerprint)return json(res,200,{verified:true});
        if(route.endsWith('/start')){
          if(existing&&Date.parse(existing.sentAt)>Date.now()-60000){res.setHeader('Retry-After','60');fail(429,'Wait before requesting another code.');}
          const destinationHash=appointmentDigest(JSON.stringify(['destination',appointment.phone.replace(/\D/g,'')])),cutoff=new Date(Date.now()-3600000).toISOString();
          if(get('SELECT COUNT(*) count FROM appointment_verification_attempts WHERE destinationHash=? AND attemptedAt>=?',destinationHash,cutoff).count>=3){res.setHeader('Retry-After','3600');fail(429,'Too many verification requests. Ask reception.');}
          run('DELETE FROM appointment_verification_attempts WHERE attemptedAt<?',new Date(Date.now()-24*3600000).toISOString());
          run('INSERT INTO appointment_verification_attempts(id,destinationHash,attemptedAt) VALUES(?,?,?)',randomUUID(),destinationHash,now());
          const code=String(randomInt(0,1000000)).padStart(6,'0'),codeHash=appointmentDigest(JSON.stringify(['code',appointment.id,code]));
          run('INSERT INTO appointment_contact_verification(appointmentId,fingerprint,codeHash,expiresAt,sentAt) VALUES(?,?,?,?,?) ON CONFLICT(appointmentId) DO UPDATE SET fingerprint=excluded.fingerprint,codeHash=excluded.codeHash,expiresAt=excluded.expiresAt,sentAt=excluded.sentAt,attempts=0,verifiedAt=NULL',appointment.id,fingerprint,codeHash,new Date(Date.now()+10*60000).toISOString(),now());
          try{await notificationProvider.send({channel:'sms',destination:appointment.phone,message:'Your appointment update verification code is '+code+'. It expires in 10 minutes.',event:'appointment.verification',reference:appointment.id});}catch{fail(503,'The code could not be sent. Try again later or ask reception.');}
          return json(res,200,{verified:false});
        }
        const code=text(input,'code');
        if(!existing||existing.fingerprint!==fingerprint||Date.parse(existing.expiresAt)<=Date.now()||existing.attempts>=5||!/^\d{6}$/.test(code))fail(400,'Code is invalid or expired.');
        run('UPDATE appointment_contact_verification SET attempts=attempts+1 WHERE appointmentId=?',appointment.id);
        const digest=appointmentDigest(JSON.stringify(['code',appointment.id,code]));
        if(!timingSafeEqual(Buffer.from(digest,'hex'),Buffer.from(existing.codeHash,'hex')))fail(400,'Code is invalid or expired.');
        transaction(()=>{
          run("UPDATE appointment_contact_verification SET verifiedAt=?,codeHash='' WHERE appointmentId=?",now(),appointment.id);
          appointmentNotification(appointment,'appointment.confirmed','Your appointment is confirmed. Contact reception with your reference for details.');
          scheduleAppointmentReminder(appointment);
        });
        void processQueueNotifications();
        return json(res,200,{verified:true});
      }
      if(route==='/api/public/booking/create'&&req.method==='POST'){
        const input=await body(req);requirePublicBooking();
        if(input.privacyAccepted!==true)fail(400,'Acknowledge the privacy notice.');
        if(input.notificationConsent!==undefined&&typeof input.notificationConsent!=='boolean')fail(400,'Invalid appointment notification consent.');
        if(input.notificationConsent===true&&!appointmentMessagingEnabled())fail(503,'Appointment notifications are not configured. You can book without mobile updates.');
        const key=text(input,'requestKey',true);if(!/^[a-f0-9-]{36}$/.test(key))fail(400,'Invalid booking request key.');
        const name=text(input,'name',true),phone=text(input,'phone',true),emailValue=email(input);
        if(!/^[+0-9 ()-]{7,25}$/.test(phone))fail(400,'Provide a valid contact number.');
        const hostId=text(input,'hostId',true),service=text(input,'service',true,80),scheduledFor=iso(input.scheduledFor,'appointment time');
        const hash=createHash('sha256').update(key).digest('hex'),payloadHash=createHash('sha256').update(JSON.stringify([name,phone,emailValue,hostId,service,scheduledFor,input.notificationConsent===true])).digest('hex');
        const result=transaction(()=>{
          const existing=get('SELECT * FROM appointments WHERE bookingRequestHash=?',hash);
          if(existing){if(existing.bookingPayloadHash!==payloadHash||!confirmationAvailable(existing))fail(409,'This booking request cannot be repeated. Ask reception before booking again.');return {row:existing,repeated:true};}
          const host=get('SELECT * FROM employees WHERE id=?',hostId);
          if(!host?.active||!host.bookable)fail(400,'Select a bookable practitioner.');
          const config=settings();
          const record={name,company:'',email:emailValue,phone,hostId,host:host.name,department:host.department,purpose:service,category:config.institutionType==='healthcare'?'Patient':config.categories.find(x=>x!=='Patient')||'Visitor',vehicle:'',destination:host.consultationRoom,escortRequired:0,escortName:'',inductionAcceptedAt:null,assistanceNotes:'',notes:'',scheduledFor,expectedEnd:null};
          const slot=enforceSlot(record,null,true),id=randomUUID(),profileId=randomUUID(),at=now();
          // Public input cannot overwrite an existing visitor profile.
          run('INSERT INTO visitor_profiles(id,name,company,email,phone,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',profileId,name,'',emailValue,phone,at,at);
          run('INSERT INTO appointments(id,profileId,name,company,email,phone,hostId,host,department,purpose,category,vehicle,destination,escortRequired,escortName,inductionAcceptedAt,assistanceNotes,notes,scheduledFor,expectedEnd,createdAt,updatedAt,slotManaged,slotBuffer,bookingRequestHash,bookingPayloadHash,notificationConsentAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,profileId,...appointmentValues(record),at,at,slot.managed,slot.buffer,hash,payloadHash,input.notificationConsent===true?at:null);
          audit(null,'appointment.public_created',id,{scheduledFor,privacyAcceptedAt:at});
          const row=get('SELECT * FROM appointments WHERE id=?',id);return {row,repeated:false};
        });
        void processQueueNotifications();return json(res,result.repeated?200:201,bookingConfirmation(result.row));
      }
      fail(404,'Not found.');
    }
    if (route === '/api/kiosk/config' && req.method === 'GET') {
      const configuration = settings(); return json(res, 200, { institutionType:configuration.institutionType, brandMark:configuration.brandMark, welcomeText:configuration.welcomeText, publicTheme:configuration.publicTheme, publicLogo:configuration.publicLogo, publicDeskLabel:configuration.publicDeskLabel, organisationName: configuration.organisationName, siteName: configuration.siteName, privacyNotice: configuration.privacyNotice, biometricNotice: configuration.biometricNotice, biometricAvailable:configuration.institutionType!=='healthcare'&&biometricProvider.configured, notificationAvailable:notificationProvider.configured, kioskTimeoutSeconds:configuration.kioskTimeoutSeconds, kioskWalkInQueueId:configuration.kioskWalkInQueueId,kioskAppointmentQueueId:configuration.kioskAppointmentQueueId, services: all("SELECT s.id,s.name,s.description,s.estimatedMinutes,s.priorityEnabled,s.acceptingTickets,s.pausedReason,s.maxWaiting,s.opensAt,s.closesAt,(SELECT COUNT(*) FROM queue_tickets q WHERE q.serviceId=s.id AND q.status='waiting') waiting FROM queue_services s WHERE s.active=1 ORDER BY s.name COLLATE NOCASE").map(service=>intakeOpen(service)?service:{...service,acceptingTickets:0,pausedReason:service.acceptingTickets?'Outside intake hours':service.pausedReason}) });
    }
    if(route==='/api/kiosk/appointments/arrive'&&req.method==='POST'){
      if(settings().institutionType!=='healthcare')fail(403,'Healthcare check-in is not enabled.');
      requireModule('appointmentsEnabled');
      const rateKey=req.socket.remoteAddress||'local',at=Date.now(),recent=(appointmentKioskRequests.get(rateKey)||[]).filter(value=>at-value<60000);
      for(const [key,attempts] of appointmentKioskRequests)if(attempts.at(-1)<=at-60000)appointmentKioskRequests.delete(key);
      if(recent.length>=10){res.setHeader('Retry-After',Math.max(1,Math.ceil((recent[0]+60000-at)/1000)));fail(429,'Too many appointment check-in attempts. Ask reception for assistance.');}recent.push(at);appointmentKioskRequests.set(rateKey,recent);
      const input=await body(req),reference=text(input,'reference',true).toLowerCase(),phoneLast4=text(input,'phoneLast4',true),serviceId=text(input,'queueServiceId',true),requestKey=text(input,'requestKey',true),trackingToken=text(input,'trackingToken',true);
      if(!/^[a-f0-9-]{36}$/.test(reference)||!/^[0-9]{4}$/.test(phoneLast4)||!/^[a-f0-9-]{36}$/.test(requestKey)||!/^[a-f0-9-]{36}$/.test(trackingToken))fail(404,'Appointment could not be verified. Ask reception for assistance.');
      const configuredQueue=settings().kioskAppointmentQueueId;
      if(configuredQueue&&serviceId!==configuredQueue)fail(400,'Select the configured appointment arrival queue.');
      const appointment=get('SELECT * FROM appointments WHERE id=?',reference),digits=String(appointment?.phone||'').replace(/\D/g,'');
      if(!appointment||digits.length<4||digits.slice(-4)!==phoneLast4)fail(404,'Appointment could not be verified. Ask reception for assistance.');
      if(appointment.status!=='expected')fail(409,'This appointment is not available for check-in. Ask reception for assistance.');
      const difference=Date.now()-Date.parse(appointment.scheduledFor);
      if(!Number.isFinite(difference)||difference < -60*60000||difference >120*60000)fail(409,'Check-in is available from 60 minutes before until 120 minutes after the appointment. Ask reception for assistance.');
      requireModule('queueEnabled');
      const visitorId=randomUUID(),arrivedAt=now();let ticket;
      transaction(()=>{
        const current=get('SELECT * FROM appointments WHERE id=?',reference);
        if(!current||current.status!=='expected')fail(409,'This appointment is not available for check-in. Ask reception for assistance.');
        const existing=get('SELECT * FROM visitors WHERE requestKey=?',requestKey);
        if(existing)fail(409,'This check-in request has already been used.');
        const badgeCode=`V-${randomUUID().slice(0,8).toUpperCase()}`;
        run('INSERT INTO visitors(id,profileId,appointmentId,name,company,email,phone,hostId,host,department,purpose,category,vehicle,destination,expectedDeparture,badgeCode,escortRequired,escortName,inductionAcceptedAt,assistanceNotes,notes,checkedIn,requestKey) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',visitorId,current.profileId,current.id,current.name,current.company,current.email,current.phone,current.hostId,current.host,current.department,current.purpose,current.category,current.vehicle,current.destination,current.expectedEnd&&current.expectedEnd>arrivedAt?current.expectedEnd:null,badgeCode,current.escortRequired,current.escortName,current.inductionAcceptedAt,current.assistanceNotes,current.notes,arrivedAt,requestKey);
        run("UPDATE appointments SET status='arrived',visitorId=?,version=version+1,updatedAt=? WHERE id=?",visitorId,arrivedAt,current.id);
        run('UPDATE visitor_profiles SET visitCount=visitCount+1,lastVisitAt=?,updatedAt=? WHERE id=?',arrivedAt,arrivedAt,current.profileId);
        ticket=createQueueTicket({serviceId,name:current.name,requestKey:randomUUID(),trackingToken,verificationMethod:'manual'},null,'kiosk',visitorId);
        audit(null,'appointment.kiosk_arrived',current.id,{visitorId,ticketId:ticket.id,serviceId});audit(null,'visitor.checked_in',visitorId,{appointmentId:current.id,source:'kiosk'});
      });
      void processQueueNotifications();return json(res,201,healthcareTicketReceipt(ticket));
    }
    if(route==='/api/kiosk/biometric/verify'&&req.method==='POST'){
      if(settings().institutionType==='healthcare')fail(403,'Biometrics are disabled for healthcare demo.');
      if(!biometricProvider.configured)fail(503,'Biometric verification is not configured. Use card or manual assistance.');const input=await body(req,750000);if(input.consent!==true)fail(400,'Explicit biometric consent is required.');if(typeof input.image!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(input.image)||input.image.length>700000)fail(400,'Provide a valid camera image.');const identification=identity(input.identification),result=await biometricProvider.verify({image:input.image,identificationHash:identification.hash});if(!result.verified)fail(401,'Biometric verification did not match. Use manual assistance.');const token=randomUUID();biometricVerifications.set(token,{expiresAt:Date.now()+2*60000,identificationHash:identification.hash});return json(res,200,{verified:true,token,expiresInSeconds:120});
    }
    if (route === '/api/kiosk/tickets' && req.method === 'POST') {
      const key = req.socket.remoteAddress || 'local', at = Date.now(), recent = (kioskRequests.get(key) || []).filter(value => at - value < 60000); if (recent.length >= 20) fail(429, 'Too many kiosk requests. Ask reception for assistance.'); recent.push(at); kioskRequests.set(key, recent);
      const input=await body(req),configuration=settings();
      if(configuration.institutionType==='healthcare'&&configuration.kioskWalkInHostId){
        requireModule('visitorsEnabled');
        const host=get('SELECT id,name,department,location FROM employees WHERE id=? AND active=1',configuration.kioskWalkInHostId);
        if(!host||!configuration.kioskWalkInQueueId)fail(503,'Ask reception to check you in.');
        if(text(input,'serviceId',true)!==configuration.kioskWalkInQueueId)fail(400,'Select the configured walk-in queue.');
        const name=text(input,'name',true),requestKey=text(input,'requestKey',true),trackingToken=text(input,'trackingToken',true);
        if(!/^[a-f0-9-]{36}$/.test(requestKey)||!/^[a-f0-9-]{36}$/.test(trackingToken))fail(400,'Invalid kiosk request.');
        const output=transaction(()=>{
          const prior=get('SELECT * FROM queue_tickets WHERE requestKey=?',requestKey);
          if(prior){const visit=get('SELECT * FROM visitors WHERE id=?',prior.visitorId);if(!visit||visit.appointmentId||visit.name!==name||prior.source!=='kiosk'||prior.trackingTokenHash!==createHash('sha256').update(trackingToken).digest('hex'))fail(409,'This queue request was already completed.');return {ticket:{...publicTicket(prior),trackingToken},repeated:true};}
          const id=randomUUID(),at=now();
          // A kiosk walk-in is a visit, not a registered patient profile.
          run("INSERT INTO visitors(id,name,hostId,host,department,purpose,category,destination,checkedIn,requestKey) VALUES(?,?,?,?,?,'Walk-in consultation','Patient',?,?,?)",id,name,host.id,host.name,host.department,host.location,at,randomUUID());
          const ticket=createQueueTicket(input,null,'kiosk',id);
          audit(null,'visitor.walk_in',id,{ticketId:ticket.id,serviceId:ticket.serviceId,source:'kiosk'});
          return {ticket,repeated:false};
        });
        void processQueueNotifications();return json(res,output.repeated?200:201,healthcareTicketReceipt(output.ticket));
      }
      const created=createQueueTicket(input,null,'kiosk');void processQueueNotifications();return json(res,201,configuration.institutionType==='healthcare'?healthcareTicketReceipt(created):created);
    }
    if (route === '/api/public/queue/tickets' && req.method === 'POST') {
      const key = req.socket.remoteAddress || 'local', at = Date.now(), recent = (remoteQueueRequests.get(key) || []).filter(value => at - value < 60000); if (recent.length >= 10) fail(429, 'Too many remote queue requests. Try again shortly.'); recent.push(at); remoteQueueRequests.set(key, recent);
      const input=await body(req);if(input.arrivalConfirmed!==true)fail(400,'Confirm that you can arrive before joining remotely.');if(!text(input,'phone'))fail(400,'A mobile number is required for remote queuing.');input.verificationMethod='manual';delete input.identification;delete input.biometricToken;delete input.biometricConsent;const created=createQueueTicket(input,null,'remote');void processQueueNotifications();return json(res,201,created);
    }
    if (route === '/api/kiosk/display' && req.method === 'GET') {
      const rows=all("SELECT q.ticketNumber,q.status,q.desk,s.name AS service FROM queue_tickets q JOIN queue_services s ON s.id=q.serviceId WHERE q.status IN ('called','serving') AND q.checkedInAt>=? ORDER BY COALESCE(q.calledAt,q.checkedInAt) DESC LIMIT 20",new Date(Date.now()-86400000).toISOString());
      // Staff-entered desk text may contain patient names; publish only neutral room markers.
      const configuration=settings();
      return json(res,200,configuration.institutionType==='healthcare'?rows.map(({service,...row})=>({...row,desk:/^(?:Desk|Room|Counter) (?:[A-Z][0-9]{0,2}|[0-9]{1,3})$/i.test(row.desk)?row.desk:configuration.publicDeskLabel,service:''})):rows);
    }
    const trackingMatch=route.match(/^\/api\/kiosk\/tickets\/([a-f0-9-]{36})\/status$/);
    if(trackingMatch&&['GET','POST'].includes(req.method)){
      const key=req.socket.remoteAddress||'local',at=Date.now(),recent=(trackingRequests.get(key)||[]).filter(value=>at-value<60000);if(recent.length>=120)fail(429,'Too many tracking requests. Try again shortly.');recent.push(at);trackingRequests.set(key,recent);
      const token=req.method==='GET'?url.searchParams.get('token'):text(await body(req),'token',true),tokenHash=createHash('sha256').update(token||'').digest('hex'),ticket=get('SELECT * FROM queue_tickets WHERE id=? AND trackingTokenHash IS NOT NULL',trackingMatch[1]);
      if(!ticket||!timingSafeEqual(Buffer.from(tokenHash,'hex'),Buffer.from(ticket.trackingTokenHash,'hex')))fail(404,'Ticket not found or tracking link is invalid.');
      if(req.method==='POST'){if(ticket.status!=='waiting')fail(409,'Only a waiting ticket can be cancelled online.');const changedAt=now();transaction(()=>{run("UPDATE queue_tickets SET status='cancelled',completedAt=?,version=version+1 WHERE id=?",changedAt,ticket.id);queueNotification(ticket,'cancelled',`Ticket ${ticket.ticketNumber} was cancelled.`);run('INSERT INTO queue_events(ticketId,at,actorName,action,details) VALUES(?,?,?,?,?)',ticket.id,changedAt,'Ticket holder','queue.self_cancelled','{}');audit(null,'queue.self_cancelled',ticket.id);});void processQueueNotifications();return json(res,200,trackingStatus(get('SELECT * FROM queue_tickets WHERE id=?',ticket.id)));}
      return json(res,200,trackingStatus(ticket));
    }
    const consentMatch=route.match(/^\/api\/kiosk\/consent\/([a-f0-9-]{36})$/);
    if(consentMatch&&req.method==='GET'){const receipt=get('SELECT consentReceiptId,biometricConsentAt,verificationMethod,ticketNumber FROM queue_tickets WHERE consentReceiptId=? AND anonymizedAt IS NULL',consentMatch[1]);if(!receipt)fail(404,'Consent receipt not found or expired.');return json(res,200,receipt);}
    if (['/api/auth/setup', '/api/auth/login'].includes(route) && req.method === 'POST') {
      const input = await body(req);
      const key = req.socket.remoteAddress;
      let limit = failedLogins.get(key);
      if (!limit || limit.until < Date.now()) { limit = { count: 0, until: Date.now() + 15 * 60000 }; failedLogins.set(key, limit); }
      if (limit.count >= 10) { res.setHeader('Retry-After', Math.ceil((limit.until - Date.now()) / 1000)); fail(429, 'Too many login attempts. Try again in 15 minutes.'); }
      limit.count++;
      const username = text(input, 'username', true).toLowerCase();
      if (!/^[a-z0-9._@-]{3,120}$/.test(username)) fail(400, 'Username must have 3â€“120 letters, numbers, dots, @, underscores or hyphens.');
      if (route.endsWith('setup')) {
        if (get('SELECT id FROM users LIMIT 1')) fail(409, 'Administrator setup is already complete.');
        if (hosted && !validSetupKey(input.setupKey)) fail(403, 'A valid administrator setup key is required.');
        const name = text(input, 'name', true), hash = await passwordHash(input.password), id = randomUUID();
        transaction(() => { if (get('SELECT id FROM users LIMIT 1')) fail(409, 'Administrator setup is already complete.'); run('INSERT INTO users(id,name,username,passwordHash,role,createdAt) VALUES(?,?,?,?,?,?)', id, name, username, hash, 'admin', now()); audit({ id, name }, 'account.created', id, { role: 'admin', setup: true }); });
        failedLogins.delete(key);
        return json(res, 201, auth.login(res, get('SELECT * FROM users WHERE id=?', id)));
      }
      const user = get('SELECT * FROM users WHERE username=?', username);
      const correct = await verifyPassword(input.password, user?.passwordHash || dummyHash);
      const current = user && get('SELECT * FROM users WHERE id=?', user.id);
      if (!current?.active || !correct || current.passwordHash !== user.passwordHash) { audit(null, 'auth.failed'); fail(401, 'Invalid username or password.'); }
      failedLogins.delete(key);
      return json(res, 200, auth.login(res, current));
    }
    if (!route.startsWith('/api/')) fail(404, 'Not found.');
    const session = auth.session(req);
    if (!session) fail(401, 'Please sign in. Your session may have expired.');
    const { user } = session;
    req.authorizedSession = session;
    if(user.clinicalOnly&&!new Set(['POST /api/auth/logout','POST /api/auth/password','GET /api/appointments/dashboard','GET /api/appointments/journey-history','POST /api/appointments/practitioner-action']).has(req.method+' '+route))fail(403,'This account is limited to the practitioner workspace.');
    if (write && req.headers['x-csrf-token'] !== session.csrf) fail(403, 'Invalid session token. Refresh and try again.');
    if (route.startsWith('/api/queue/')) requireModule('queueEnabled');
    if (route==='/api/appointments'||route.startsWith('/api/appointments/')) requireModule('appointmentsEnabled');
    if (route==='/api/stats'||route==='/api/visitor-filters'||route==='/api/visitors'||(route.startsWith('/api/visitors/')&&!/^\/api\/visitors\/[a-f0-9-]+\/checkout$/.test(route))) requireModule('visitorsEnabled');
    if (route==='/api/visitor-profiles' && !settings().appointmentsEnabled) requireModule('visitorsEnabled');
    if (route === '/api/auth/logout' && req.method === 'POST') { run('DELETE FROM sessions WHERE tokenHash=?', session.tokenHash); audit(user, 'auth.logout', user.id); res.setHeader('Set-Cookie', auth.cookie('', true)); return json(res, 200, { ok: true }); }
    if (route === '/api/auth/password' && req.method === 'POST') {
      const input = await body(req), current = get('SELECT * FROM users WHERE id=?', user.id);
      if (!await verifyPassword(input.currentPassword, current.passwordHash)) fail(400, 'Current password is incorrect.');
      const hash = await passwordHash(input.password);
      if (!auth.session(req) || get('SELECT passwordHash FROM users WHERE id=?', user.id).passwordHash !== current.passwordHash) fail(409, 'Account changed. Sign in again.');
      transaction(() => { run('UPDATE users SET passwordHash=?,version=version+1 WHERE id=?', hash, user.id); run('DELETE FROM sessions WHERE userId=?', user.id); audit(user, 'account.password_changed', user.id); });
      return json(res, 200, auth.login(res, get('SELECT * FROM users WHERE id=?', user.id)));
    }
    if(route==='/api/operations/readiness'&&req.method==='GET'){
      allow(user,['admin']);
      const config=settings(),lastBackup=get("SELECT value FROM metadata WHERE key='last-backup'")?.value,lastRetention=get("SELECT value FROM metadata WHERE key='last-retention-run'")?.value;
      const ageHours=value=>Number.isFinite(Date.parse(value))?Math.max(0,Math.floor((Date.now()-Date.parse(value))/3600000)):null;
      const dispatch=get("SELECT COUNT(*) pending, SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed FROM (SELECT status FROM queue_notifications WHERE status IN ('pending','failed') UNION ALL SELECT status FROM appointment_notifications WHERE status IN ('pending','failed'))");
      const age=ageHours(lastBackup);
      return json(res,200,{checks:{
        secureSessionCookie:process.env.COOKIE_SECURE==='1',
        backupFreshWithin24Hours:age!==null&&age<24,
        lastBackupAgeHours:age,lastRetentionAgeHours:ageHours(lastRetention),
        notificationProviderConfigured:notificationProvider.configured,
        publicDemoBookingEnabled:configuredModule('publicBookingEnabled',config),
        kioskRoutingConfigured:!!(config.kioskWalkInHostId&&config.kioskWalkInQueueId&&config.kioskAppointmentQueueId)
      },outbox:{pending:dispatch.pending-(dispatch.failed||0),failed:dispatch.failed||0},productionReady:false});
    }
    if (route === '/api/settings' && req.method === 'GET') { allow(user, ['admin']); return json(res, 200, {...settings(),workspaceEntitlements}); }
    if (route === '/api/settings' && req.method === 'PUT') {
      allow(user, ['admin']); const input = await body(req), current = settings();
      const organisationName = text(input, 'organisationName', true), siteName = text(input, 'siteName', true), privacyNotice = text(input, 'privacyNotice', true, 1000), biometricNotice = input.biometricNotice === undefined ? current.biometricNotice : text(input, 'biometricNotice', true, 1000);
      if (!Array.isArray(input.categories) || !input.categories.length || input.categories.length > 20 || input.categories.some(value => typeof value !== 'string' || !value.trim() || value.trim().length > 40)) fail(400, 'Provide 1â€“20 categories of up to 40 characters.');
      const categories = [...new Set(input.categories.map(value => value.trim()))];
      const allowedRequired = ['company', 'email', 'phone', 'destination', 'expectedDeparture', 'vehicle'];
      if (!Array.isArray(input.requiredFields) || input.requiredFields.some(value => !allowedRequired.includes(value))) fail(400, 'Invalid required fields.');
      if (!Number.isInteger(input.retentionDays) || input.retentionDays < 30 || input.retentionDays > 3650) fail(400, 'Retention must be between 30 and 3650 days.');
      const queueRetentionDays=input.queueRetentionDays===undefined?current.queueRetentionDays:input.queueRetentionDays;if (!Number.isInteger(queueRetentionDays) || queueRetentionDays < 1 || queueRetentionDays > 3650) fail(400, 'Queue retention must be between 1 and 3650 days.');
      const kioskTimeoutSeconds=input.kioskTimeoutSeconds===undefined?current.kioskTimeoutSeconds:input.kioskTimeoutSeconds;if(!Number.isInteger(kioskTimeoutSeconds)||kioskTimeoutSeconds<30||kioskTimeoutSeconds>1800)fail(400,'Kiosk timeout must be between 30 and 1,800 seconds.');
      if (!Number.isInteger(input.capacityLimit) || input.capacityLimit < 1 || input.capacityLimit > 100000) fail(400, 'Capacity must be between 1 and 100,000.');
      const institutionType = input.institutionType === undefined ? current.institutionType : input.institutionType;
      if (!institutionTypes.includes(institutionType)) fail(400, 'Invalid institution type.');
      const modules = {};
      for (const key of ['visitorsEnabled','appointmentsEnabled','queueEnabled']) {
        modules[key]=input[key]===undefined?current[key]:input[key];
        if(typeof modules[key]!=='boolean')fail(400,'Invalid module setting.');
        if(modules[key]&&!current[key]&&!configuredModule(key,{...current,[key]:true}))fail(403,'This module is not available for this workspace.');
      }
      if (!modules.queueEnabled && get("SELECT id FROM queue_tickets WHERE status IN ('waiting','called','serving') LIMIT 1")) fail(409,'Complete or cancel active tickets before disabling queues.');
      if (!modules.appointmentsEnabled && get("SELECT id FROM appointments WHERE status='expected' LIMIT 1")) fail(409,'Resolve expected appointments before disabling appointments.');
      if(institutionType==='healthcare'&&!categories.includes('Patient')){if(categories.length>=20)fail(400,'Reserve a category for Patient.');categories.push('Patient');}
      const brandMark=input.brandMark===undefined?current.brandMark:text(input,'brandMark',true,8);
      const welcomeText=input.welcomeText===undefined?current.welcomeText:text(input,'welcomeText',false,250);
      const publicTheme=input.publicTheme===undefined?current.publicTheme:input.publicTheme;
      if(!['classic','blue','high-contrast'].includes(publicTheme))fail(400,'Invalid public theme.');
      const publicBookingEnabled=input.publicBookingEnabled===undefined?current.publicBookingEnabled:input.publicBookingEnabled;
      if(typeof publicBookingEnabled!=='boolean')fail(400,'Invalid public booking option.');
      if(publicBookingEnabled&&(!modules.appointmentsEnabled))fail(400,'Public demo booking requires appointments to be enabled.');
      if(publicBookingEnabled&&!current.publicBookingEnabled&&!configuredModule('publicBookingEnabled',{...current,...modules,publicBookingEnabled}))fail(403,'Public booking is not available for this workspace.');
      const closureDates=closureDatesFor(input.closureDates===undefined?current.closureDates:input.closureDates);
      const appointmentTimeZone=input.appointmentTimeZone??current.appointmentTimeZone;
      if(typeof appointmentTimeZone!=='string'||!Object.hasOwn(appointmentZones,appointmentTimeZone))fail(400,'Choose a supported appointment timezone.');
      if(appointmentTimeZone!==current.appointmentTimeZone&&get("SELECT id FROM appointments WHERE slotManaged=1 AND status='expected' AND scheduledFor>=? LIMIT 1",now()))fail(409,'Resolve future managed appointments before changing the timezone.');
      const kioskWalkInHostId=input.kioskWalkInHostId===undefined?current.kioskWalkInHostId:text(input,'kioskWalkInHostId');
      const kioskWalkInQueueId=input.kioskWalkInQueueId===undefined?current.kioskWalkInQueueId:text(input,'kioskWalkInQueueId');
      const kioskAppointmentQueueId=input.kioskAppointmentQueueId===undefined?current.kioskAppointmentQueueId:text(input,'kioskAppointmentQueueId');
      if(!!kioskWalkInHostId!==!!kioskWalkInQueueId)fail(400,'Choose both the kiosk walk-in host and queue, or clear both.');
      if(kioskWalkInHostId&&!get('SELECT id FROM employees WHERE id=? AND active=1',kioskWalkInHostId))fail(400,'Choose an active kiosk walk-in host.');
      for(const serviceId of [kioskWalkInQueueId,kioskAppointmentQueueId])if(serviceId&&!get('SELECT id FROM queue_services WHERE id=? AND active=1',serviceId))fail(400,'Choose an active kiosk queue.');
      const publicLogo=input.publicLogo===undefined?current.publicLogo:pngLogo(input.publicLogo);
      const publicDeskLabel=input.publicDeskLabel===undefined?current.publicDeskLabel:input.publicDeskLabel;
      if(!['Reception','Welcome desk','Service desk'].includes(publicDeskLabel))fail(400,'Choose a neutral public desk label.');
      const next = { institutionType, appointmentTimeZone, publicLogo, publicDeskLabel, kioskWalkInHostId,kioskWalkInQueueId,kioskAppointmentQueueId,...modules, brandMark,welcomeText,publicTheme,closureDates,publicBookingEnabled, organisationName, siteName, privacyNotice, biometricNotice, categories, requiredFields: [...new Set(input.requiredFields)], retentionDays: input.retentionDays, queueRetentionDays, kioskTimeoutSeconds, capacityLimit: input.capacityLimit };
      run("INSERT INTO metadata(key,value) VALUES('app-settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(next));
      audit(user, 'settings.updated', '', { fields: Object.keys(next).filter(field => JSON.stringify(next[field]) !== JSON.stringify(current[field])) });
      return json(res, 200, {...next,...publicSettings(next),workspaceEntitlements});
    }
    if (route === '/api/retention/preview' && req.method === 'GET') {
      allow(user, ['admin']); const configuration = settings(), cutoff = new Date(Date.now() - configuration.retentionDays * 86400000).toISOString();
      const queueCutoff=new Date(Date.now()-configuration.queueRetentionDays*86400000).toISOString();
      return json(res, 200, { retentionDays: configuration.retentionDays, queueRetentionDays:configuration.queueRetentionDays, cutoff, queueCutoff, appointmentReviewCount:eligiblePatientAppointments(cutoff).length,patientRetentionPilotEnabled, visits: get('SELECT COUNT(*) AS count FROM visitors WHERE checkedOut IS NOT NULL AND checkedOut<? AND anonymizedAt IS NULL', cutoff).count, queueTickets:get("SELECT COUNT(*) count FROM queue_tickets WHERE completedAt IS NOT NULL AND completedAt<? AND anonymizedAt IS NULL",queueCutoff).count });
    }
    if(route==='/api/retention/appointments/run'&&req.method==='POST'){
      allow(user,['admin']);
      if(!patientRetentionPilotEnabled)fail(403,'Appointment anonymisation is disabled.');
      const input=await body(req);
      if(input.confirm!==true||input.scope!=='patient-appointments')fail(400,'Explicit appointment-scope confirmation is required.');
      return json(res,200,applyPatientRetention(user));
    }
    if (route === '/api/retention/run' && req.method === 'POST') {
      allow(user, ['admin']); const input = await body(req); if (input.confirm !== true) fail(400, 'Explicit confirmation is required.');
      return json(res, 200, applyRetention(user));
    }
    if (route === '/api/queue/services' && req.method === 'GET') { allow(user, queueOperators); return json(res, 200, all('SELECT * FROM queue_services ORDER BY active DESC,name COLLATE NOCASE')); }
    if (route === '/api/queue/services' && req.method === 'POST') {
      allow(user, ['admin']); const record = queueService(await body(req)), id = randomUUID(), at = now();
      transaction(() => { run('INSERT INTO queue_services(id,name,description,prefix,active,acceptingTickets,pausedReason,maxWaiting,slaMinutes,estimatedMinutes,priorityEnabled,opensAt,closesAt,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, ...Object.values(record), at, at); audit(user, 'queue.service_created', id); });
      return json(res, 201, get('SELECT * FROM queue_services WHERE id=?', id));
    }
    const availabilityMatch=route.match(/^\/api\/queue\/services\/([a-f0-9-]+)\/availability$/);
    if(availabilityMatch&&req.method==='POST'){allow(user,queueOperators);const input=await body(req),service=get('SELECT * FROM queue_services WHERE id=?',availabilityMatch[1]);if(!service)fail(404,'Queue service not found.');version(input,service);if(typeof input.acceptingTickets!=='boolean')fail(400,'Invalid queue availability.');const reason=input.acceptingTickets?'':text(input,'reason',true,300),at=now();transaction(()=>{run('UPDATE queue_services SET acceptingTickets=?,pausedReason=?,version=version+1,updatedAt=? WHERE id=?',Number(input.acceptingTickets),reason,at,service.id);audit(user,input.acceptingTickets?'queue.service_resumed':'queue.service_paused',service.id,{reason});});return json(res,200,get('SELECT * FROM queue_services WHERE id=?',service.id));}
    const queueServiceMatch = route.match(/^\/api\/queue\/services\/([a-f0-9-]+)$/);
    if (queueServiceMatch && req.method === 'PUT') {
      allow(user, ['admin']); const input = await body(req), previous = get('SELECT * FROM queue_services WHERE id=?', queueServiceMatch[1]); if (!previous) fail(404, 'Queue service not found.'); version(input, previous); const record = queueService(input,previous);
      transaction(() => { run('UPDATE queue_services SET name=?,description=?,prefix=?,active=?,acceptingTickets=?,pausedReason=?,maxWaiting=?,slaMinutes=?,estimatedMinutes=?,priorityEnabled=?,opensAt=?,closesAt=?,version=version+1,updatedAt=? WHERE id=?', ...Object.values(record), now(), previous.id); audit(user, 'queue.service_updated', previous.id); });
      return json(res, 200, get('SELECT * FROM queue_services WHERE id=?', previous.id));
    }
    if (route === '/api/queue/tickets' && req.method === 'GET') {
      allow(user, queueOperators); const status = url.searchParams.get('status') || 'active'; if (!['active','waiting','called','serving','completed','cancelled','no_show','all'].includes(status)) fail(400, 'Invalid queue status.');
      const where = status === 'active' ? "WHERE q.status IN ('waiting','called','serving')" : status === 'all' ? '' : 'WHERE q.status=?', args = ['active','all'].includes(status) ? [] : [status];
      return json(res, 200, all(`SELECT q.*,s.name AS serviceName,s.estimatedMinutes,CASE WHEN q.status='waiting' AND (julianday('now')-julianday(q.checkedInAt))*1440>s.slaMinutes THEN 1 ELSE 0 END slaBreached FROM queue_tickets q JOIN queue_services s ON s.id=q.serviceId ${where} ORDER BY CASE q.status WHEN 'serving' THEN 0 WHEN 'called' THEN 1 WHEN 'waiting' THEN 2 ELSE 3 END,q.priority DESC,q.checkedInAt`, ...args).map(publicTicket));
    }
    if (route === '/api/queue/tickets' && req.method === 'POST') { allow(user, queueOperators);const created=createQueueTicket(await body(req), user,'staff');void processQueueNotifications();return json(res, 201, created); }
    if (route === '/api/queue/next' && req.method === 'POST') {
      allow(user, queueOperators); const input = await body(req), serviceId = text(input, 'serviceId', true), desk = text(input, 'desk', true), calledAt = now(); let selected;
      transaction(() => { selected = get("SELECT * FROM queue_tickets WHERE serviceId=? AND status='waiting' ORDER BY priority DESC,checkedInAt LIMIT 1", serviceId); if (!selected) fail(404, 'No visitors are waiting for this service.'); run("UPDATE queue_tickets SET status='called',calledAt=?,assignedUserId=?,desk=?,version=version+1 WHERE id=?", calledAt, user.id, desk, selected.id);queueNotification(selected,'called',`Ticket ${selected.ticketNumber}, please proceed to ${desk}.`); run('INSERT INTO queue_events(ticketId,at,actorId,actorName,action,details) VALUES(?,?,?,?,?,?)', selected.id, calledAt, user.id, user.name, 'queue.called', JSON.stringify({ desk })); audit(user, 'queue.called', selected.id, { desk }); });
      void processQueueNotifications();return json(res, 200, publicTicket(get('SELECT q.*,s.name AS serviceName FROM queue_tickets q JOIN queue_services s ON s.id=q.serviceId WHERE q.id=?', selected.id)));
    }
    const queueTicketMatch = route.match(/^\/api\/queue\/tickets\/([a-f0-9-]+)\/(start|complete|cancel|no-show|recall|transfer)$/);
    if (queueTicketMatch && req.method === 'POST') {
      allow(user, queueOperators); const input = await body(req), ticket = get('SELECT * FROM queue_tickets WHERE id=?', queueTicketMatch[1]); if (!ticket) fail(404, 'Queue ticket not found.'); version(input, ticket); const action = queueTicketMatch[2], at = now(); let status=ticket.status, serviceId=ticket.serviceId, desk=ticket.desk;
      if (action==='start' && ticket.status==='called') status='serving'; else if (action==='complete' && ticket.status==='serving') status='completed'; else if (action==='cancel' && ['waiting','called'].includes(ticket.status)) status='cancelled'; else if (action==='no-show' && ticket.status==='called') status='no_show'; else if (action==='recall' && ticket.status==='called') status='called'; else if (action==='transfer' && ['called','serving'].includes(ticket.status)) { const target=get('SELECT * FROM queue_services WHERE id=? AND active=1 AND acceptingTickets=1',text(input,'serviceId',true));if(!target||target.id===ticket.serviceId||!intakeOpen(target))fail(400,'Select an available destination service.');if(get("SELECT COUNT(*) count FROM queue_tickets WHERE serviceId=? AND status='waiting'",target.id).count>=target.maxWaiting)fail(409,'Destination queue is full.');serviceId=target.id;status='waiting';desk=''; } else fail(409, 'That queue transition is not allowed.');
      transaction(() => { run('UPDATE queue_tickets SET serviceId=?,status=?,desk=?,calledAt=?,serviceStartedAt=?,completedAt=?,assignedUserId=?,version=version+1 WHERE id=?', serviceId,status,desk,status==='waiting'?null:ticket.calledAt,status==='serving'?(ticket.serviceStartedAt||at):ticket.serviceStartedAt,['completed','cancelled','no_show'].includes(status)?at:ticket.completedAt,status==='waiting'?null:user.id,ticket.id);if(action==='recall')queueNotification(ticket,'recalled',`Ticket ${ticket.ticketNumber}, please proceed to ${desk}.`);if(action==='cancel')queueNotification(ticket,'cancelled',`Ticket ${ticket.ticketNumber} was cancelled.`);if(action==='no-show')queueNotification(ticket,'no_show',`Ticket ${ticket.ticketNumber} was closed as no-show. Ask reception if you still need help.`);if(action==='transfer'){const destination=get('SELECT name FROM queue_services WHERE id=?',serviceId);queueNotification(ticket,'transferred',`Ticket ${ticket.ticketNumber} was transferred to ${destination.name}.`);} run('INSERT INTO queue_events(ticketId,at,actorId,actorName,action,details) VALUES(?,?,?,?,?,?)',ticket.id,at,user.id,user.name,`queue.${action}`,JSON.stringify({from:ticket.status,to:status,serviceId})); audit(user,`queue.${action}`,ticket.id,{from:ticket.status,to:status}); });
      void processQueueNotifications();return json(res,200,publicTicket(get('SELECT q.*,s.name AS serviceName FROM queue_tickets q JOIN queue_services s ON s.id=q.serviceId WHERE q.id=?',ticket.id)));
    }
    if (route === '/api/queue/stats' && req.method === 'GET') { allow(user, queueOperators); const since=new Date(Date.now()-86400000).toISOString(); return json(res,200,all("SELECT s.id,s.name,COUNT(CASE WHEN q.status='waiting' THEN 1 END) waiting,COUNT(CASE WHEN q.status='serving' THEN 1 END) serving,COUNT(CASE WHEN q.status='waiting' AND (julianday('now')-julianday(q.checkedInAt))*1440>s.slaMinutes THEN 1 END) breached,COUNT(CASE WHEN q.status='completed' THEN 1 END) completed,COUNT(CASE WHEN q.status='no_show' THEN 1 END) noShow,AVG(CASE WHEN q.calledAt IS NOT NULL THEN (julianday(q.calledAt)-julianday(q.checkedInAt))*1440 END) averageWaitMinutes,AVG(CASE WHEN q.completedAt IS NOT NULL AND q.serviceStartedAt IS NOT NULL THEN (julianday(q.completedAt)-julianday(q.serviceStartedAt))*1440 END) averageServiceMinutes FROM queue_services s LEFT JOIN queue_tickets q ON q.serviceId=s.id AND q.checkedInAt>=? GROUP BY s.id ORDER BY s.name",since)); }
    if(route==='/api/queue/notifications'&&req.method==='GET'){allow(user,queueOperators);const counts=get("SELECT COUNT(CASE WHEN status='pending' THEN 1 END) pending,COUNT(CASE WHEN status='sent' THEN 1 END) sent,COUNT(CASE WHEN status='failed' THEN 1 END) failed FROM queue_notifications");return json(res,200,{configured:notificationProvider.configured,...counts});}
    if(route==='/api/queue/notifications/retry'&&req.method==='POST'){allow(user,['admin','receptionist']);const changed=run("UPDATE queue_notifications SET status='pending',nextAttemptAt=?,lastError='' WHERE status='failed'",now());audit(user,'queue.notifications_retried','',{count:Number(changed.changes)});void processQueueNotifications();return json(res,200,{queued:Number(changed.changes)});}
    if(route==='/api/queue/report/export'&&req.method==='GET'){allow(user,queueOperators);const from=url.searchParams.get('from')?iso(url.searchParams.get('from'),'report start'):new Date(Date.now()-30*86400000).toISOString(),to=url.searchParams.get('to')?iso(url.searchParams.get('to'),'report end'):now();if(from>=to||Date.parse(to)-Date.parse(from)>366*86400000)fail(400,'Report range must be valid and no longer than 366 days.');const fields=['ticketNumber','service','source','status','outcome','priority','verificationMethod','checkedInAt','calledAt','serviceStartedAt','completedAt','desk','waitMinutes','serviceMinutes'],rows=all("SELECT q.ticketNumber,s.name service,q.source,q.status,CASE WHEN q.status='completed' THEN 'served' WHEN q.status IN ('cancelled','no_show') THEN 'abandoned' ELSE 'open' END outcome,q.priority,q.verificationMethod,q.checkedInAt,q.calledAt,q.serviceStartedAt,q.completedAt,q.desk,CASE WHEN q.calledAt IS NOT NULL THEN ROUND((julianday(q.calledAt)-julianday(q.checkedInAt))*1440,1) END waitMinutes,CASE WHEN q.completedAt IS NOT NULL AND q.serviceStartedAt IS NOT NULL THEN ROUND((julianday(q.completedAt)-julianday(q.serviceStartedAt))*1440,1) END serviceMinutes FROM queue_tickets q JOIN queue_services s ON s.id=q.serviceId WHERE q.checkedInAt>=? AND q.checkedInAt<? ORDER BY q.checkedInAt",from,to),cell=value=>{let valueText=String(value??'');if(/^\s*[=+@-]/.test(valueText)||/^[\t\r\n]/.test(valueText))valueText="'"+valueText;return '"'+valueText.replace(/"/g,'""')+'"';};audit(user,'queue.report_exported','',{from,to,count:rows.length});res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="queue-report.csv"'});return res.end('\uFEFF'+[fields.map(cell).join(','),...rows.map(row=>fields.map(field=>cell(row[field])).join(','))].join('\r\n'));}
    if(route==='/api/queue/report'&&req.method==='GET'){allow(user,queueOperators);const from=url.searchParams.get('from')?iso(url.searchParams.get('from'),'report start'):new Date(Date.now()-30*86400000).toISOString(),to=url.searchParams.get('to')?iso(url.searchParams.get('to'),'report end'):now();if(from>=to||Date.parse(to)-Date.parse(from)>366*86400000)fail(400,'Report range must be valid and no longer than 366 days.');const services=all("SELECT s.id,s.name,COUNT(q.id) total,COUNT(CASE WHEN q.source='kiosk' THEN 1 END) kiosk,COUNT(CASE WHEN q.source='remote' THEN 1 END) remote,COUNT(CASE WHEN q.status='completed' THEN 1 END) completed,COUNT(CASE WHEN q.status='cancelled' THEN 1 END) cancelled,COUNT(CASE WHEN q.status='no_show' THEN 1 END) noShow,COUNT(CASE WHEN q.status IN ('cancelled','no_show') THEN 1 END) abandoned,COUNT(CASE WHEN q.status IN ('completed','cancelled','no_show') THEN 1 END) terminal,ROUND(100.0*COUNT(CASE WHEN q.status IN ('cancelled','no_show') THEN 1 END)/NULLIF(COUNT(CASE WHEN q.status IN ('completed','cancelled','no_show') THEN 1 END),0),1) abandonmentRate,AVG(CASE WHEN q.calledAt IS NOT NULL THEN (julianday(q.calledAt)-julianday(q.checkedInAt))*1440 END) averageWaitMinutes,AVG(CASE WHEN q.completedAt IS NOT NULL AND q.serviceStartedAt IS NOT NULL THEN (julianday(q.completedAt)-julianday(q.serviceStartedAt))*1440 END) averageServiceMinutes FROM queue_services s LEFT JOIN queue_tickets q ON q.serviceId=s.id AND q.checkedInAt>=? AND q.checkedInAt<? GROUP BY s.id ORDER BY s.name",from,to);const daily=all("SELECT substr(checkedInAt,1,10) day,COUNT(*) total,COUNT(CASE WHEN source='kiosk' THEN 1 END) kiosk,COUNT(CASE WHEN source='remote' THEN 1 END) remote,COUNT(CASE WHEN status='completed' THEN 1 END) completed,COUNT(CASE WHEN status='cancelled' THEN 1 END) cancelled,COUNT(CASE WHEN status='no_show' THEN 1 END) noShow,COUNT(CASE WHEN status IN ('cancelled','no_show') THEN 1 END) abandoned,COUNT(CASE WHEN status IN ('completed','cancelled','no_show') THEN 1 END) terminal,ROUND(100.0*COUNT(CASE WHEN status IN ('cancelled','no_show') THEN 1 END)/NULLIF(COUNT(CASE WHEN status IN ('completed','cancelled','no_show') THEN 1 END),0),1) abandonmentRate FROM queue_tickets WHERE checkedInAt>=? AND checkedInAt<? GROUP BY day ORDER BY day",from,to);const summary=services.reduce((value,item)=>({total:value.total+item.total,kiosk:value.kiosk+item.kiosk,remote:value.remote+item.remote,completed:value.completed+item.completed,cancelled:value.cancelled+item.cancelled,noShow:value.noShow+item.noShow,abandoned:value.abandoned+item.abandoned,terminal:value.terminal+item.terminal}),{total:0,kiosk:0,remote:0,completed:0,cancelled:0,noShow:0,abandoned:0,terminal:0});summary.abandonmentRate=summary.terminal?Math.round(summary.abandoned/summary.terminal*1000)/10:null;audit(user,'queue.report_viewed','',{from,to});return json(res,200,{from,to,summary,services,daily});}
    if (route === '/api/employees' && req.method === 'GET') return json(res, 200, all('SELECT * FROM employees ORDER BY active DESC,name COLLATE NOCASE').map(employeeView));
    if (route === '/api/employees' && req.method === 'POST') {
      allow(user, operators); const record = employee(await body(req)), id = randomUUID();
      transaction(() => { run('INSERT INTO employees(id,name,email,phone,department,location,bookable,consultationRoom,appointmentServices,availability) VALUES(?,?,?,?,?,?,?,?,?,?)', id, ...Object.values(record)); audit(user, 'employee.created', id); });
      return json(res, 201, employeeView(get('SELECT * FROM employees WHERE id=?', id)));
    }
    const employeeMatch = route.match(/^\/api\/employees\/([a-f0-9-]+)$/);
    if (employeeMatch && req.method === 'PUT') {
      allow(user, operators); const input = await body(req), previous = get('SELECT * FROM employees WHERE id=?', employeeMatch[1]);
      if (!previous) fail(404, 'Employee not found.'); version(input, previous);
      const record = employee(input,previous); if (typeof input.active !== 'boolean') fail(400, 'Invalid employee status.');
      transaction(() => { run('UPDATE employees SET name=?,email=?,phone=?,department=?,location=?,bookable=?,consultationRoom=?,appointmentServices=?,availability=?,active=?,version=version+1 WHERE id=?', ...Object.values(record), Number(input.active), previous.id); audit(user, 'employee.updated', previous.id, { fields: [...Object.keys(record).filter(key => record[key] !== previous[key]), ...(Number(input.active) !== previous.active ? ['active'] : [])] }); });
      return json(res, 200, employeeView(get('SELECT * FROM employees WHERE id=?', previous.id)));
    }
    if (route === '/api/stats' && req.method === 'GET') {
      const start = iso(url.searchParams.get('from'), 'start date'), end = iso(url.searchParams.get('to'), 'end date');
      if (start >= end) fail(400, 'Invalid date range.');
      const scoped = user.role === 'host' ? 'WHERE hostId=?' : '', args = user.role === 'host' ? [user.employeeId || ''] : [];
      return json(res, 200, get(`SELECT COUNT(CASE WHEN checkedIn>=? AND checkedIn<? THEN 1 END) AS today, COUNT(CASE WHEN checkedOut IS NULL THEN 1 END) AS inside, COUNT(CASE WHEN checkedOut>=? AND checkedOut<? THEN 1 END) AS departed, AVG(CASE WHEN checkedOut>=? AND checkedOut<? THEN (julianday(checkedOut)-julianday(checkedIn))*1440 END) AS average FROM visitors ${scoped}`, start, end, start, end, start, end, ...args));
    }
    if (route === '/api/visitor-filters' && req.method === 'GET') {
      const where = user.role === 'host' ? 'WHERE hostId=?' : '', args = user.role === 'host' ? [user.employeeId || ''] : [];
      const facets = {}; for (const field of ['company', 'department', 'purpose']) facets[field] = all(`SELECT DISTINCT ${field} AS value FROM visitors ${where} ORDER BY ${field} COLLATE NOCASE`, ...args).map(row => row.value).filter(Boolean);
      return json(res, 200, facets);
    }
    if (route === '/api/visitor-profiles' && req.method === 'GET') {
      allow(user, operators); const q = (url.searchParams.get('q') || '').trim();
      if (q.length < 2) return json(res, 200, []);
      if (q.length > 120) fail(400, 'Search is too long.');
      const pattern = `%${q.replace(/[%_]/g, value => `\\${value}`)}%`;
      return json(res, 200, all("SELECT id,name,company,email,phone,visitCount,lastVisitAt,version FROM visitor_profiles WHERE name LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' ORDER BY lastVisitAt DESC LIMIT 10", pattern, pattern, pattern, pattern));
    }
    if(route==='/api/appointments/slots'&&req.method==='GET'){
      allow(user,operators);const host=get('SELECT * FROM employees WHERE id=?',url.searchParams.get('hostId')||'');
      if(!host)fail(404,'Practitioner not found.');
      const excludeId=url.searchParams.get('excludeId')||'';
      return json(res,200,slotsFor(host,url.searchParams.get('date'),excludeId));
    }
    if(route==='/api/appointments/dashboard'&&req.method==='GET'){
      allow(user,['admin','receptionist','host']);
      if(settings().institutionType!=='healthcare')fail(403,'Healthcare demo only.');
      const practitioner=user.role==='host';
      if(practitioner&&!get('SELECT id FROM employees WHERE id=? AND active=1 AND bookable=1',user.employeeId||''))fail(403,'An active bookable practitioner is required.');
      const date=url.searchParams.get('date')||localDate(now());
      if(!validLocalDate(date))fail(400,'Invalid dashboard date.');
      const from=localTime(date,0),to=localTime(date,1440);
      const scope=practitioner?' AND hostId=?':'',args=practitioner?[user.employeeId]:[];
      const appointments=all("SELECT id,name,host,purpose,scheduledFor,expectedEnd,status FROM appointments WHERE category='Patient' AND scheduledFor>=? AND scheduledFor<?"+scope+" ORDER BY scheduledFor",from,to,...args);
      const visitScope=practitioner?' AND v.hostId=?':'';
      const journeys=all("SELECT v.id,v.appointmentId,v.name,v.host,v.checkedIn,v.checkedOut,q.id ticketId,q.ticketNumber,q.status queueStatus,q.version ticketVersion,q.priority,q.desk,s.name queueService FROM visitors v LEFT JOIN queue_tickets q ON q.visitorId=v.id LEFT JOIN queue_services s ON s.id=q.serviceId WHERE v.category='Patient' AND v.checkedIn>=? AND v.checkedIn<?"+visitScope+" ORDER BY v.checkedIn",from,to,...args);
      const terminal=journeys.filter(x=>['completed','cancelled','no_show'].includes(x.queueStatus)).length;
      const abandoned=journeys.filter(x=>['cancelled','no_show'].includes(x.queueStatus)).length;
      const stats={abandoned,abandonmentRate:terminal?Math.round(1000*abandoned/terminal)/10:null,scheduled:appointments.length,expected:appointments.filter(x=>x.status==='expected').length,arrived:appointments.filter(x=>x.status==='arrived').length,noShow:appointments.filter(x=>x.status==='no_show').length,cancelled:appointments.filter(x=>x.status==='cancelled').length,walkIns:journeys.filter(x=>!x.appointmentId).length,waiting:journeys.filter(x=>x.queueStatus==='waiting').length,serving:journeys.filter(x=>x.queueStatus==='serving').length,onSite:journeys.filter(x=>!x.checkedOut).length};
      const timing=practitioner?get("SELECT AVG(CASE WHEN q.calledAt IS NOT NULL THEN (julianday(q.calledAt)-julianday(q.checkedInAt))*1440 END) averageWaitMinutes, AVG(CASE WHEN q.status='completed' AND q.serviceStartedAt IS NOT NULL THEN (julianday(q.completedAt)-julianday(q.serviceStartedAt))*1440 END) averageServiceMinutes FROM queue_tickets q JOIN visitors v ON v.id=q.visitorId WHERE v.category='Patient' AND q.checkedInAt>=? AND q.checkedInAt<? AND v.hostId=?",from,to,user.employeeId):get("SELECT AVG(CASE WHEN q.calledAt IS NOT NULL THEN (julianday(q.calledAt)-julianday(q.checkedInAt))*1440 END) averageWaitMinutes, AVG(CASE WHEN q.status='completed' AND q.serviceStartedAt IS NOT NULL THEN (julianday(q.completedAt)-julianday(q.serviceStartedAt))*1440 END) averageServiceMinutes FROM queue_tickets q JOIN visitors v ON v.id=q.visitorId WHERE v.category='Patient' AND q.checkedInAt>=? AND q.checkedInAt<?",from,to);
      const demand=practitioner?[]:all("SELECT host,purpose service,COUNT(*) total,COUNT(CASE WHEN status='arrived' THEN 1 END) arrived,COUNT(CASE WHEN status='no_show' THEN 1 END) noShow FROM appointments WHERE category='Patient' AND scheduledFor>=? AND scheduledFor<? GROUP BY host,purpose ORDER BY total DESC",from,to);
      const assigned=practitioner?JSON.parse(get('SELECT appointmentServices FROM employees WHERE id=? AND active=1 AND bookable=1',user.employeeId)?.appointmentServices||'[]'):[];
      const transferServices=assigned.length?all('SELECT id,name FROM queue_services WHERE active=1 AND acceptingTickets=1 ORDER BY name').filter(service=>assigned.includes(service.name)):[];
      const services=practitioner?[]:all("SELECT s.id,s.name,s.active,s.acceptingTickets,s.maxWaiting,COUNT(CASE WHEN q.status='waiting' THEN 1 END) waiting FROM queue_services s LEFT JOIN queue_tickets q ON q.serviceId=s.id GROUP BY s.id ORDER BY s.name");
      return json(res,200,{date,practitioner,stats:{...stats,...timing},appointments,journeys,demand,services,transferServices});
    }
    if(route==='/api/appointments/journey-history'&&req.method==='GET'){
      allow(user,['admin','receptionist','host']);if(settings().institutionType!=='healthcare')fail(403,'Healthcare demo only.');
      if(user.role==='host'&&!get('SELECT id FROM employees WHERE id=? AND active=1 AND bookable=1',user.employeeId||''))fail(403,'An active bookable practitioner is required.');
      const visit=get("SELECT id,hostId,checkedIn,checkedOut FROM visitors WHERE id=? AND category='Patient'",url.searchParams.get('id')||'');
      if(!visit||(user.role==='host'&&(!user.employeeId||visit.hostId!==user.employeeId)))fail(404,'Patient journey not found.');
      const events=all("SELECT e.at,e.action,e.details FROM queue_events e JOIN queue_tickets q ON q.id=e.ticketId WHERE q.visitorId=? ORDER BY e.at",visit.id).map(e=>{const data=JSON.parse(e.details||'{}');return {at:e.at,action:e.action,service: data.serviceId?get('SELECT name FROM queue_services WHERE id=?',data.serviceId)?.name||'':'',from:data.from||'',to:data.to||''};});
      return json(res,200,[{at:visit.checkedIn,action:'visitor.checked_in',service:'',from:'',to:''},...events,...(visit.checkedOut?[{at:visit.checkedOut,action:'visitor.checked_out',service:'',from:'',to:''}]:[])]);
    }
    if(route==='/api/appointments/practitioner-action'&&req.method==='POST'){
      allow(user,['host']);requireModule('queueEnabled');if(settings().institutionType!=='healthcare'||!user.employeeId)fail(403,'Practitioner access required.');
      const input=await body(req),action=text(input,'action',true),ticketId=text(input,'ticketId',true);
      const provider=get('SELECT * FROM employees WHERE id=? AND active=1 AND bookable=1',user.employeeId);
      if(!provider)fail(403,'Bookable practitioner access required.');
      const result=transaction(()=>{
        const ticket=get("SELECT q.*,s.name serviceName FROM queue_tickets q JOIN visitors v ON v.id=q.visitorId JOIN queue_services s ON s.id=q.serviceId WHERE q.id=? AND v.hostId=? AND v.category='Patient' AND v.checkedOut IS NULL",ticketId,user.employeeId);
        if(!ticket)fail(404,'Assigned ticket not found.');
        version(input,ticket);
        // Practitioner may operate only a queue explicitly matching an assigned appointment service.
        if(!JSON.parse(provider.appointmentServices).includes(ticket.serviceName))fail(403,'Ticket has not been routed to an assigned consultation service.');
        const at=now();let status=ticket.status,targetServiceId=ticket.serviceId;
        if(action==='call'&&status==='waiting'){
          const next=get("SELECT q.id FROM queue_tickets q JOIN visitors v ON v.id=q.visitorId WHERE q.serviceId=? AND v.hostId=? AND v.category='Patient' AND q.status='waiting' ORDER BY q.priority DESC,q.checkedInAt,q.id LIMIT 1",ticket.serviceId,user.employeeId);
          if(next?.id!==ticket.id)fail(409,'Call the next assigned waiting ticket first.');
          if(get("SELECT id FROM queue_tickets WHERE assignedUserId=? AND status IN ('called','serving') LIMIT 1",user.id))fail(409,'Finish the current consultation first.');
          status='called';
        }else if(action==='start'&&status==='called'&&ticket.assignedUserId===user.id)status='serving';
        else if(action==='complete'&&status==='serving'&&ticket.assignedUserId===user.id)status='completed';
        else if(action==='recall'&&status==='called'&&ticket.assignedUserId===user.id)status='called';
        else if(action==='transfer'&&['called','serving'].includes(ticket.status)&&ticket.assignedUserId===user.id){
          const target=get('SELECT * FROM queue_services WHERE id=? AND active=1 AND acceptingTickets=1',text(input,'serviceId',true));
          if(!target||target.id===ticket.serviceId||!intakeOpen(target)||!JSON.parse(provider.appointmentServices).includes(target.name))fail(403,'Choose another assigned and available service.');
          if(get("SELECT COUNT(*) count FROM queue_tickets WHERE serviceId=? AND status='waiting'",target.id).count>=target.maxWaiting)fail(409,'Destination queue is full.');
          status='waiting';targetServiceId=target.id;
        }else fail(409,'That practitioner transition is not allowed.');
        run('UPDATE queue_tickets SET serviceId=?,status=?,desk=?,calledAt=?,serviceStartedAt=?,completedAt=?,assignedUserId=?,version=version+1 WHERE id=?',targetServiceId,status,status==='waiting'?'':provider.consultationRoom,status==='waiting'?null:action==='call'?at:ticket.calledAt,status==='waiting'?null:action==='start'?at:ticket.serviceStartedAt,action==='complete'?at:ticket.completedAt,status==='waiting'?null:user.id,ticket.id);
        run('INSERT INTO queue_events(ticketId,at,actorId,actorName,action,details) VALUES(?,?,?,?,?,?)',ticket.id,at,user.id,user.name,'queue.'+action,JSON.stringify({from:ticket.status,to:status,serviceId:targetServiceId}));
        audit(user,'queue.practitioner_'+action,ticket.id,{from:ticket.status,to:status});
        return publicTicket(get('SELECT * FROM queue_tickets WHERE id=?',ticket.id));
      });
      return json(res,200,result);
    }
    if(route==='/api/appointments/reference'&&req.method==='POST'){
      allow(user,operators);const input=await body(req),reference=text(input,'reference',true).toLowerCase();
      if(!/^[a-f0-9-]{36}$/.test(reference))fail(404,'Booking reference not found.');
      const row=get('SELECT * FROM appointments WHERE id=?',reference);
      if(!row)fail(404,'Booking reference not found.');
      audit(user,'appointment.reference_viewed',row.id);
      return json(res,200,visible(row,user));
    }
    if(route==='/api/appointments/walk-in'&&req.method==='POST'){
      allow(user,operators);requireModule('queueEnabled');
      if(settings().institutionType!=='healthcare')fail(403,'Healthcare demo only.');
      const input=await body(req),key=text(input,'requestKey',true),serviceId=text(input,'queueServiceId',true);
      if(!/^[a-f0-9-]{36}$/.test(key))fail(400,'Invalid check-in request key.');
      const record=visitor({...input,category:'Patient',purpose:'Walk-in consultation'}),id=randomUUID();
      const result=transaction(()=>{
        const existing=get('SELECT * FROM visitors WHERE requestKey=?',key);
        if(existing){
          const ticket=get('SELECT * FROM queue_tickets WHERE visitorId=?',existing.id);
          const joined=ticket?get("SELECT details FROM queue_events WHERE ticketId=? AND action='queue.joined' ORDER BY id LIMIT 1",ticket.id):null;
          const originalService=joined?JSON.parse(joined.details).serviceId:ticket?.serviceId;
          if(existing.appointmentId||existing.name!==record.name||existing.hostId!==record.hostId||existing.phone!==record.phone||!ticket||originalService!==serviceId)fail(409,'Check-in request already used.');
          return {visit:existing,ticket,repeated:true};
        }
        const at=now(),profile=profileFor(record);record.badgeCode='V-'+randomUUID().slice(0,8).toUpperCase();
        run('INSERT INTO visitors(id,profileId,name,company,email,phone,hostId,host,department,purpose,category,vehicle,destination,expectedDeparture,badgeCode,escortRequired,escortName,inductionAcceptedAt,assistanceNotes,notes,checkedIn,requestKey) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,profile.id,...visitValues(record),at,key);
        run('UPDATE visitor_profiles SET visitCount=visitCount+1,lastVisitAt=?,updatedAt=? WHERE id=?',at,at,profile.id);
        const ticket=createQueueTicket({serviceId,name:record.name,requestKey:randomUUID(),verificationMethod:'manual',priority:input.priority===true,priorityReason:input.priorityReason},user,'staff',id);
        audit(user,'visitor.walk_in',id,{ticketId:ticket.id,serviceId});
        return {visit:get('SELECT * FROM visitors WHERE id=?',id),ticket,repeated:false};
      });
      return json(res,result.repeated?200:201,{...visible(result.visit,user),queueTicketNumber:result.ticket.ticketNumber});
    }
    if(route==='/api/appointments/journeys'&&req.method==='GET'){
      allow(user,operators);if(settings().institutionType!=='healthcare')fail(403,'Healthcare demo only.');
      const rows=all("SELECT v.id,v.appointmentId,v.name,v.host,v.checkedIn,v.checkedOut,v.version,q.id ticketId,q.ticketNumber,q.status queueStatus,s.name queueService FROM visitors v LEFT JOIN queue_tickets q ON q.visitorId=v.id LEFT JOIN queue_services s ON s.id=q.serviceId WHERE v.category='Patient' AND v.checkedOut IS NULL ORDER BY v.checkedIn DESC LIMIT 500");
      return json(res,200,rows);
    }
    if (route === '/api/appointments' && req.method === 'GET') {
      allow(user,['admin','receptionist','host']);
      const conditions = [], args = [];
      if (user.role === 'host') { conditions.push('hostId=?'); args.push(user.employeeId || ''); }
      const status = url.searchParams.get('status') || 'expected';
      if (!['all', 'expected', 'arrived', 'cancelled', 'no_show'].includes(status)) fail(400, 'Invalid appointment status.');
      if (status !== 'all') { conditions.push('status=?'); args.push(status); }
      if (url.searchParams.get('from')) { conditions.push('scheduledFor>=?'); args.push(iso(url.searchParams.get('from'), 'start date')); }
      if (url.searchParams.get('to')) { conditions.push('scheduledFor<?'); args.push(iso(url.searchParams.get('to'), 'end date')); }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      return json(res, 200, all(`SELECT * FROM appointments ${where} ORDER BY scheduledFor ASC LIMIT 500`, ...args).map(row => visible(row, user)));
    }
    if (route === '/api/appointments' && req.method === 'POST') {
      allow(user, operators); const input = await body(req), record = appointment(input), id = randomUUID(), createdAt = now();
      transaction(() => {
        const slot=enforceSlot(record,null);
        const profile = profileFor(record, text(input, 'profileId') || null);
        run('INSERT INTO appointments(id,profileId,name,company,email,phone,hostId,host,department,purpose,category,vehicle,destination,escortRequired,escortName,inductionAcceptedAt,assistanceNotes,notes,scheduledFor,expectedEnd,createdAt,updatedAt,slotManaged,slotBuffer) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, profile.id, ...appointmentValues(record), createdAt, createdAt,slot.managed,slot.buffer);
        audit(user, 'appointment.created', id, { scheduledFor: record.scheduledFor });
      });
      return json(res, 201, visible(get('SELECT * FROM appointments WHERE id=?', id), user));
    }
    const appointmentMatch = route.match(/^\/api\/appointments\/([a-f0-9-]+)(\/(arrive|cancel|no-show))?$/);
    if (appointmentMatch) {
      const previous = get('SELECT * FROM appointments WHERE id=?', appointmentMatch[1]);
      if (!previous || (user.role === 'host' && previous.hostId !== user.employeeId)) fail(404, 'Appointment not found.');
      if (req.method === 'PUT' && !appointmentMatch[2]) {
        allow(user, operators); const input = await body(req); version(input, previous);
        if (previous.status !== 'expected') fail(409, 'Only expected appointments can be edited.');
        const record = appointment(input, previous), reason = text(input, 'reason', true, 300);
        transaction(() => {
          const current=get('SELECT * FROM appointments WHERE id=?',previous.id);version(input,current);if(current.status!=='expected')fail(409,'Only expected appointments can be edited.');
          const slot=enforceSlot(record,current);
          const profile = profileFor(record, text(input, 'profileId') || previous.profileId);
          run('UPDATE appointments SET profileId=?,name=?,company=?,email=?,phone=?,hostId=?,host=?,department=?,purpose=?,category=?,vehicle=?,destination=?,escortRequired=?,escortName=?,inductionAcceptedAt=?,assistanceNotes=?,notes=?,scheduledFor=?,expectedEnd=?,slotManaged=?,slotBuffer=?,version=version+1,updatedAt=? WHERE id=?', profile.id, ...appointmentValues(record),slot.managed,slot.buffer, now(), previous.id);
          audit(user, 'appointment.updated', previous.id, { reason });
          const changed=get('SELECT * FROM appointments WHERE id=?',previous.id);
          if(previous.phone!==changed.phone){run('UPDATE appointments SET notificationConsentAt=NULL WHERE id=?',changed.id);run('DELETE FROM appointment_contact_verification WHERE appointmentId=?',changed.id);run("DELETE FROM appointment_notifications WHERE appointmentId=? AND status='pending'",changed.id);}
          if(previous.scheduledFor!==changed.scheduledFor){appointmentNotification(changed,'appointment.rescheduled','Your appointment time changed. Contact reception with your reference for details.');scheduleAppointmentReminder(changed);}
        });
        void processQueueNotifications();return json(res, 200, visible(get('SELECT * FROM appointments WHERE id=?', previous.id), user));
      }
      if (req.method === 'POST' && appointmentMatch[3]) {
        allow(user, operators); const input = await body(req); version(input, previous);
        if (previous.status !== 'expected') fail(409, 'This appointment is no longer expected.');
        if (appointmentMatch[3] === 'arrive') {
          const key = text(input, 'requestKey', true); if (!/^[a-f0-9-]{36}$/.test(key)) fail(400, 'Invalid arrival request key.');
          const visitorId = randomUUID(), arrivedAt = now();
          requireModule('appointmentsEnabled');
          let arrivalOverrideReason='';
          if(previous.slotManaged){const difference=Date.now()-Date.parse(previous.scheduledFor);if(difference < -60*60000||difference >120*60000)arrivalOverrideReason=text(input,'arrivalOverrideReason',true,300);}
          const serviceId = text(input, 'queueServiceId');
          if(serviceId)requireModule('queueEnabled');
          let queueTicketNumber;
          transaction(() => {
            const current = get('SELECT * FROM appointments WHERE id=?', previous.id);
            version(input, current);
            if (current.status !== 'expected') fail(409, 'This appointment is no longer expected.');
            const badgeCode = `V-${randomUUID().slice(0, 8).toUpperCase()}`;
            run('INSERT INTO visitors(id,profileId,appointmentId,name,company,email,phone,hostId,host,department,purpose,category,vehicle,destination,expectedDeparture,badgeCode,escortRequired,escortName,inductionAcceptedAt,assistanceNotes,notes,checkedIn,requestKey) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', visitorId, previous.profileId, previous.id, previous.name, previous.company, previous.email, previous.phone, previous.hostId, previous.host, previous.department, previous.purpose, previous.category, previous.vehicle, previous.destination, previous.expectedEnd && previous.expectedEnd > arrivedAt ? previous.expectedEnd : null, badgeCode, previous.escortRequired, previous.escortName, previous.inductionAcceptedAt, previous.assistanceNotes, previous.notes, arrivedAt, key);
            run("UPDATE appointments SET status='arrived',visitorId=?,version=version+1,updatedAt=? WHERE id=?", visitorId, arrivedAt, previous.id);
            run('UPDATE visitor_profiles SET visitCount=visitCount+1,lastVisitAt=?,updatedAt=? WHERE id=?', arrivedAt, arrivedAt, previous.profileId);
            if(arrivalOverrideReason)audit(user,'appointment.arrival_override',current.id,{reason:arrivalOverrideReason});
            audit(user, 'appointment.arrived', previous.id, { visitorId }); audit(user, 'visitor.checked_in', visitorId, { appointmentId: previous.id });
            if (serviceId) {
              // Staff choose the service; do not copy notes, ID, phone or clinical information.
              const ticket = createQueueTicket({ serviceId, name: previous.name, requestKey: randomUUID(), verificationMethod: 'manual',priority:input.priority===true,priorityReason:input.priorityReason }, user, 'staff', visitorId);
              queueTicketNumber = ticket.ticketNumber;
              audit(user, 'appointment.queued', previous.id, { ticketId: ticket.id, serviceId });
            }
          });
          return json(res, 201, { ...visible(get('SELECT * FROM visitors WHERE id=?', visitorId), user), ...(queueTicketNumber ? { queueTicketNumber } : {}) });
        }
        const nextStatus = appointmentMatch[3] === 'cancel' ? 'cancelled' : 'no_show', reason = text(input, 'reason', true, 300);
        transaction(() => { run('UPDATE appointments SET status=?,version=version+1,updatedAt=? WHERE id=?', nextStatus, now(), previous.id); audit(user, `appointment.${nextStatus}`, previous.id, { reason });run("DELETE FROM appointment_notifications WHERE appointmentId=? AND event='appointment.reminder' AND status='pending'",previous.id);if(nextStatus==='cancelled')appointmentNotification(previous,'appointment.cancelled','Your appointment was cancelled. Contact reception if you need another time.'); });
        void processQueueNotifications();return json(res, 200, visible(get('SELECT * FROM appointments WHERE id=?', previous.id), user));
      }
    }
    if (route === '/api/safety/onsite' && req.method === 'GET') {
      allow(user, ['admin', 'receptionist', 'security']);
      const rows = all('SELECT * FROM visitors WHERE checkedOut IS NULL ORDER BY checkedIn ASC').map(row => visible(row, user));
      audit(user, 'safety.roster_viewed', '', { count: rows.length });
      return json(res, 200, rows);
    }
    if (route === '/api/emergencies' && req.method === 'GET') {
      allow(user, ['admin', 'receptionist', 'security']);
      const emergencies = all('SELECT * FROM emergencies ORDER BY startedAt DESC LIMIT 50');
      return json(res, 200, emergencies.map(emergency => ({ ...emergency, visitors: all('SELECT * FROM emergency_visitors WHERE emergencyId=? ORDER BY status DESC,visitorName COLLATE NOCASE', emergency.id).map(row => user.role === 'security' ? row : row) })));
    }
    if (route === '/api/emergencies' && req.method === 'POST') {
      allow(user, ['admin', 'receptionist', 'security']); const input = await body(req);
      if (get("SELECT id FROM emergencies WHERE status='active'")) fail(409, 'An evacuation roll call is already active.');
      const id = randomUUID(), startedAt = now(), name = text(input, 'name') || `Evacuation ${new Date().toLocaleString('en-ZA')}`;
      transaction(() => {
        run('INSERT INTO emergencies(id,name,startedAt,startedBy) VALUES(?,?,?,?)', id, name, startedAt, user.name);
        for (const visitorRecord of all('SELECT * FROM visitors WHERE checkedOut IS NULL')) run('INSERT INTO emergency_visitors(emergencyId,visitorId,visitorName,host,destination,assistanceNotes) VALUES(?,?,?,?,?,?)', id, visitorRecord.id, visitorRecord.name, visitorRecord.host, visitorRecord.destination, visitorRecord.assistanceNotes);
        audit(user, 'emergency.started', id, { occupants: get('SELECT COUNT(*) AS count FROM emergency_visitors WHERE emergencyId=?', id).count });
      });
      return json(res, 201, { ...get('SELECT * FROM emergencies WHERE id=?', id), visitors: all('SELECT * FROM emergency_visitors WHERE emergencyId=?', id) });
    }
    const emergencyMatch = route.match(/^\/api\/emergencies\/([a-f0-9-]+)(\/(close|visitors\/([a-f0-9-]+)))?$/);
    if (emergencyMatch) {
      allow(user, ['admin', 'receptionist', 'security']); const emergency = get('SELECT * FROM emergencies WHERE id=?', emergencyMatch[1]);
      if (!emergency) fail(404, 'Emergency roll call not found.');
      if (req.method === 'POST' && emergencyMatch[3] === 'close') {
        if (emergency.status !== 'active') fail(409, 'This roll call is already closed.');
        const input = await body(req), unaccounted = get("SELECT COUNT(*) AS count FROM emergency_visitors WHERE emergencyId=? AND status='unaccounted'", emergency.id).count;
        if (unaccounted && input.confirmUnaccounted !== true) fail(409, `${unaccounted} visitors remain unaccounted for. Confirm before closing.`);
        transaction(() => { run("UPDATE emergencies SET status='closed',endedAt=? WHERE id=?", now(), emergency.id); audit(user, 'emergency.closed', emergency.id, { unaccounted }); });
        return json(res, 200, get('SELECT * FROM emergencies WHERE id=?', emergency.id));
      }
      if (req.method === 'PUT' && emergencyMatch[4]) {
        if (emergency.status !== 'active') fail(409, 'This roll call is closed.');
        const input = await body(req), status = text(input, 'status', true), notes = text(input, 'notes', false, 300);
        if (!['unaccounted', 'accounted', 'left'].includes(status)) fail(400, 'Invalid roll-call status.');
        const attendee = get('SELECT * FROM emergency_visitors WHERE emergencyId=? AND visitorId=?', emergency.id, emergencyMatch[4]); if (!attendee) fail(404, 'Visitor is not part of this roll call.');
        run('UPDATE emergency_visitors SET status=?,accountedAt=?,accountedBy=?,notes=? WHERE emergencyId=? AND visitorId=?', status, status === 'unaccounted' ? null : now(), status === 'unaccounted' ? null : user.name, notes, emergency.id, attendee.visitorId);
        audit(user, 'emergency.visitor_updated', emergency.id, { visitorId: attendee.visitorId, status });
        return json(res, 200, get('SELECT * FROM emergency_visitors WHERE emergencyId=? AND visitorId=?', emergency.id, attendee.visitorId));
      }
    }
    if (['/api/visitors', '/api/visitors/export'].includes(route) && req.method === 'GET') {
      if (route.endsWith('export')) allow(user, operators);
      const { where, args, order } = queryVisitors(url.searchParams, user), total = get(`SELECT COUNT(*) AS count FROM visitors ${where}`, ...args).count;
      if (route.endsWith('export')) {
        if (total > 50000) fail(400, 'Please narrow the export to 50,000 visits or fewer.');
        const fields = ['name', 'company', 'email', 'phone', 'host', 'department', 'purpose', 'category', 'vehicle', 'destination', 'expectedDeparture', 'badgeCode', 'escortRequired', 'escortName', 'inductionAcceptedAt', 'assistanceNotes', 'checkedIn', 'checkedOut', 'notes'];
        const cell = value => { let valueText = String(value ?? ''); if (/^\s*[=+@-]/.test(valueText) || /^[\t\r\n]/.test(valueText)) valueText = "'" + valueText; return '"' + valueText.replace(/"/g, '""') + '"'; };
        const rows = all(`SELECT * FROM visitors ${where} ORDER BY ${order}`, ...args);
        audit(user, 'visitors.exported', '', { count: total });
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="visitors.csv"' });
        return res.end('\uFEFF' + [fields.map(cell).join(','), ...rows.map(row => fields.map(field => cell(row[field])).join(','))].join('\r\n'));
      }
      const pageSize = 20, page = Math.min(pageNumber(url.searchParams), Math.max(1, Math.ceil(total / pageSize)));
      return json(res, 200, { items: all(`SELECT * FROM visitors ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize).map(row => visible(row, user)), total, page, pageSize });
    }
    if (route === '/api/visitors' && req.method === 'POST') {
      allow(user, operators); const input = await body(req), record = visitor(input), key = text(input, 'requestKey', true);
      if (!/^[a-f0-9-]{36}$/.test(key)) fail(400, 'Invalid check-in request key.');
      const existing = get('SELECT * FROM visitors WHERE requestKey=?', key);
      if (existing) {
        if (Object.keys(record).filter(field => field !== 'badgeCode').some(field => existing[field] !== record[field])) fail(409, 'This check-in was already saved with different details. Refresh the list before starting another visit.');
        return json(res, 200, visible(existing, user));
      }
      const id = randomUUID();
      transaction(() => {
        const arrivedAt = now(), profile = profileFor(record, text(input, 'profileId') || null); record.badgeCode = `V-${randomUUID().slice(0, 8).toUpperCase()}`;
        run('INSERT INTO visitors(id,profileId,name,company,email,phone,hostId,host,department,purpose,category,vehicle,destination,expectedDeparture,badgeCode,escortRequired,escortName,inductionAcceptedAt,assistanceNotes,notes,checkedIn,requestKey) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, profile.id, ...visitValues(record), arrivedAt, key);
        run('UPDATE visitor_profiles SET visitCount=visitCount+1,lastVisitAt=?,updatedAt=? WHERE id=?', arrivedAt, arrivedAt, profile.id);
        audit(user, 'visitor.checked_in', id, { returning: profile.visitCount > 0 });
      });
      return json(res, 201, visible(get('SELECT * FROM visitors WHERE id=?', id), user));
    }
    const visitorMatch = route.match(/^\/api\/visitors\/([a-f0-9-]+)(\/checkout)?$/);
    if (visitorMatch) {
      if (req.method === 'GET' && !visitorMatch[2]) { const record = findVisitor(visitorMatch[1], user); audit(user, 'visitor.viewed', record.id); return json(res, 200, visible(record, user)); }
      if (req.method === 'PUT' && !visitorMatch[2]) {
        allow(user, operators); const input = await body(req), previous = findVisitor(visitorMatch[1], user); version(input, previous);
        const record = visitor(input, previous), reason = text(input, 'reason', true, 300);
        transaction(() => { run('UPDATE visitors SET name=?,company=?,email=?,phone=?,hostId=?,host=?,department=?,purpose=?,category=?,vehicle=?,destination=?,expectedDeparture=?,badgeCode=?,escortRequired=?,escortName=?,inductionAcceptedAt=?,assistanceNotes=?,notes=?,version=version+1 WHERE id=?', ...visitValues(record), previous.id); audit(user, 'visitor.corrected', previous.id, { reason, fields: Object.keys(record).filter(key => previous[key] !== record[key]) }); });
        return json(res, 200, visible(get('SELECT * FROM visitors WHERE id=?', previous.id), user));
      }
      if (req.method === 'POST' && visitorMatch[2]) {
        allow(user, [...operators, 'security']); const input = await body(req), previous = findVisitor(visitorMatch[1], user); version(input, previous);
        if (previous.checkedOut) fail(409, 'Visitor already checked out.');
        if(get("SELECT id FROM queue_tickets WHERE visitorId=? AND status IN ('waiting','called','serving') LIMIT 1",previous.id))fail(409,'Complete or cancel the linked queue ticket before checkout.');
        transaction(() => { run('UPDATE visitors SET checkedOut=?,version=version+1 WHERE id=?', now(), previous.id); audit(user, 'visitor.checked_out', previous.id); });
        return json(res, 200, visible(get('SELECT * FROM visitors WHERE id=?', previous.id), user));
      }
    }
    if (route.startsWith('/api/users')) {
      allow(user, ['admin']);
      if (route === '/api/users' && req.method === 'GET') return json(res, 200, all('SELECT * FROM users ORDER BY name COLLATE NOCASE').map(publicUser));
      if ((route === '/api/users' && req.method === 'POST') || (/^\/api\/users\/[a-f0-9-]+$/.test(route) && req.method === 'PUT')) {
        const input = await body(req), id = req.method === 'POST' ? randomUUID() : route.split('/').at(-1), previous = req.method === 'PUT' ? get('SELECT * FROM users WHERE id=?', id) : null;
        if (req.method === 'PUT' && !previous) fail(404, 'Account not found.');
        if (previous) version(input, previous);
        const name = text(input, 'name', true), username = text(input, 'username', true).toLowerCase(), role = text(input, 'role', true), employeeId = text(input, 'employeeId') || null;
        if (!/^[a-z0-9._@-]{3,120}$/.test(username)) fail(400, 'Invalid username.');
        if (!roles.includes(role)) fail(400, 'Invalid role.');
        if (employeeId && !get('SELECT id FROM employees WHERE id=? AND active=1', employeeId) && employeeId !== previous?.employeeId) fail(400, 'Select an active employee.');
        if (role === 'host' && !employeeId) fail(400, 'Host accounts must be linked to an employee.');
        const clinicalOnly=input.clinicalOnly===undefined?!!previous?.clinicalOnly:input.clinicalOnly;
        if(typeof clinicalOnly!=='boolean')fail(400,'Invalid practitioner access setting.');
        if(clinicalOnly&&(role!=='host'||!get('SELECT id FROM employees WHERE id=? AND active=1 AND bookable=1',employeeId||'')))fail(400,'Practitioner-only access requires an active bookable host.');
        const active = input.active ?? true; if (typeof active !== 'boolean') fail(400, 'Invalid account status.');
        if (id === user.id && (!active || role !== 'admin')) fail(400, 'You cannot suspend or demote your own administrator account.');
        if (get('SELECT id FROM users WHERE username=? AND id<>?', username, id)) fail(409, 'That username is already in use.');
        const hash = (!previous || input.password) ? await passwordHash(input.password) : previous.passwordHash;
        const currentSession = auth.session(req); if (!currentSession || currentSession.user.role !== 'admin') fail(403, 'Administrator session is no longer valid.');
        if (previous) version(input, get('SELECT * FROM users WHERE id=?', id));
        if (get('SELECT id FROM users WHERE username=? AND id<>?', username, id)) fail(409, 'That username is already in use.');
        transaction(() => {
          if (previous) { run('UPDATE users SET name=?,username=?,passwordHash=?,role=?,employeeId=?,active=?,clinicalOnly=?,version=version+1 WHERE id=?', name, username, hash, role, employeeId, Number(active), Number(clinicalOnly), id); run('DELETE FROM sessions WHERE userId=?', id); }
          else run('INSERT INTO users(id,name,username,passwordHash,role,employeeId,active,clinicalOnly,createdAt) VALUES(?,?,?,?,?,?,?,?,?)', id, name, username, hash, role, employeeId, Number(active), Number(clinicalOnly), now());
          audit(user, previous ? 'account.updated' : 'account.created', id, { role, active, clinicalOnly, passwordReset: !!previous && !!input.password });
        });
        return json(res, previous ? 200 : 201, publicUser(get('SELECT * FROM users WHERE id=?', id)));
      }
    }
    if (route === '/api/audit' && req.method === 'GET') {
      allow(user, ['admin']); const page = pageNumber(url.searchParams), q = (url.searchParams.get('q') || '').slice(0, 120), where = q ? 'WHERE instr(lower(action || actorName || entityId),lower(?))>0' : '', args = q ? [q] : [];
      return json(res, 200, { items: all(`SELECT * FROM audit ${where} ORDER BY id DESC LIMIT 30 OFFSET ?`, ...args, (page - 1) * 30).map(row => ({ ...row, details: JSON.parse(row.details) })), total: get(`SELECT COUNT(*) AS count FROM audit ${where}`, ...args).count, page, pageSize: 30 });
    }
    if (route === '/api/backups' && req.method === 'GET') { allow(user, ['admin']); return json(res, 200, store.listBackups()); }
    if (route === '/api/backups' && req.method === 'POST') { allow(user, ['admin']); return json(res, 201, await store.createBackup(user)); }
    const backupMatch = route.match(/^\/api\/backups\/(backup-[\w-]+\.sqlite)$/);
    if (backupMatch && req.method === 'GET') {
      allow(user, ['admin']); const file = store.listBackups().find(item => item.name === backupMatch[1]); if (!file) fail(404, 'Backup not found.');
      audit(user, 'backup.downloaded', file.name); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${file.name}"` }); return res.end(fs.readFileSync(path.join(store.backupDir, file.name)));
    }
    fail(404, 'Not found.');
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(`Request failed: ${err.code || err.name}`);
    if (!res.headersSent) json(res, status, { error: status === 500 ? 'Unable to complete the operation. Please retry; contact your administrator if it persists.' : err.message });
    else res.end();
  }
});
async function automaticBackup() {
  if (!get('SELECT id FROM users LIMIT 1')) return;
  const latest = get("SELECT value FROM metadata WHERE key='last-backup'")?.value;
  if (!latest || Date.now() - Date.parse(latest) >= 24 * 60 * 60000) await store.createBackup(null, 'automatic');
}
function automaticRetention() {
  if (!get('SELECT id FROM users LIMIT 1')) return;
  const latest = get("SELECT value FROM metadata WHERE key='last-retention-run'")?.value;
  if (!latest || Date.now() - Date.parse(latest) >= 24 * 60 * 60000) applyRetention(null, 'automatic');
}
await automaticBackup().catch(() => console.error('Automatic backup failed. Check storage and create a manual backup.'));
try { automaticRetention(); } catch { console.error('Automatic retention failed. Review storage and retention settings.'); }
const backupTimer = setInterval(() => automaticBackup().catch(() => console.error('Automatic backup failed. Check storage and create a manual backup.')), 60000);
backupTimer.unref();
const retentionTimer = setInterval(() => { try { automaticRetention(); } catch { console.error('Automatic retention failed. Review storage and retention settings.'); } }, 60000);
retentionTimer.unref();
void processQueueNotifications();
const notificationTimer=setInterval(()=>void processQueueNotifications(),5000);notificationTimer.unref();
server.listen(Number(process.env.PORT || 3000), listenHost, () => console.log(`Visitor Management System: http://localhost:${server.address().port}`));
let stopping = false;
async function shutdown() { if (stopping) return; stopping = true; clearInterval(backupTimer); clearInterval(retentionTimer);clearInterval(notificationTimer); server.close(async () => { try { await store.pendingBackup(); } finally { db.close(); } }); server.closeIdleConnections(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);


