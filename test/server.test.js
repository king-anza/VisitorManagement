import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { restoreBackup } from '../scripts/restore.js';

const password = 'Test-only password 2026!';
async function fixture(legacy, extraEnv={}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'welcome-tests-'));
  if (legacy) await writeFile(path.join(dir, 'visitors.json'), JSON.stringify(legacy));
  let child, base;
  async function start(dataDirectory = dir) {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, QUEUE_NOTIFICATION_PROVIDER_URL:'', QUEUE_NOTIFICATION_PROVIDER_API_KEY:'', WORKSPACE_ENTITLEMENTS:'', HOST:'127.0.0.1', VMS_ALLOWED_HOSTS:'', VMS_PUBLIC_ORIGIN:'', VMS_SETUP_KEY:'', ...extraEnv, PORT: '0', DATA_DIR: dataDirectory }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server start timeout')), 10000);
      let errors = '';
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${errors}`)); });
      child.stderr.on('data', data => { errors += data; });
      child.stdout.on('data', data => { const match = data.toString().match(/http:\/\/localhost:(\d+)/); if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); } });
    });
  }
  async function stop() { if (child && child.exitCode === null) await new Promise(resolve => { child.once('exit', resolve); child.kill(); }); }
  function client() {
    let cookie = '', csrf = '';
    return {
      async send(route, method = 'GET', data, extraHeaders = {}) {
        const response = await fetch(base + route, { method, headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'X-User-Activity': '1', ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...extraHeaders }, body: data === undefined ? undefined : JSON.stringify(data) });
        if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        const isJSON = response.headers.get('content-type')?.includes('application/json');
        const result = isJSON ? await response.json() : Buffer.from(await response.arrayBuffer());
        if (result.csrf) csrf = result.csrf;
        return { status: response.status, data: result, headers: response.headers };
      },
      async login(username) { const result = await this.send('/api/auth/login', 'POST', { username, password }); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; },
      async setup() { const result = await this.send('/api/auth/setup', 'POST', { name: 'Admin', username: 'admin', password }); assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data; }
    };
  }
  await start();
  return { dir, start, stop, client, async close() { await stop(); await rm(dir, { recursive: true, force: true }); } };
}
async function employee(admin, name = 'Sam Host') {
  const result = await admin.send('/api/employees', 'POST', { name, department: 'Operations', email: 'sam@example.test', location: 'Main office' });
  assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data;
}
async function visitor(admin, hostId, overrides = {}) {
  const result = await admin.send('/api/visitors', 'POST', { name: 'Alex Morgan', hostId, purpose: 'Meeting', company: 'Acme', email: 'alex@example.test', phone: '+27000000000', notes: 'Private reception note', requestKey: randomUUID(), ...overrides });
  assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data;
}
async function account(admin, username, role, employeeId) {
  const result = await admin.send('/api/users', 'POST', { name: username, username, password, role, employeeId });
  assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data;
}

test('hosted API requires its configured host, origin and administrator setup key', async () => {
  const f = await fixture(undefined,{HOST:'0.0.0.0',VMS_ALLOWED_HOSTS:'api.example.test',VMS_PUBLIC_ORIGIN:'https://flow.example.test',VMS_SETUP_KEY:'synthetic-setup-key-for-test-only'});
  try {
    const client=f.client(), host={Host:'api.example.test'}, origin={...host,Origin:'https://flow.example.test'};
    assert.equal((await client.send('/api/health','GET',undefined,host)).status,200);
    assert.equal((await client.send('/api/health','GET',undefined,{Host:'invalid.example.test'})).status,403);
    assert.equal((await client.send('/api/auth/session','GET',undefined,host)).data.setupKeyRequired,true);
    const details={name:'Admin',username:'admin',password};
    assert.equal((await client.send('/api/auth/setup','POST',details,host)).status,403);
    assert.equal((await client.send('/api/auth/setup','POST',details,origin)).status,403);
    assert.equal((await client.send('/api/auth/setup','POST',{...details,setupKey:'synthetic-setup-key-for-test-only'},{...host,Origin:'https://other.example.test'})).status,403);
    const setup=await client.send('/api/auth/setup','POST',{...details,setupKey:'synthetic-setup-key-for-test-only'},origin);
    assert.equal(setup.status,201);assert.match(setup.headers.get('set-cookie'),/; Secure/);
    assert.equal((await client.send('/api/auth/session','GET',undefined,host)).data.user.role,'admin');
    assert.equal((await client.send('/api/auth/logout','POST',{},origin)).status,200);
  } finally { await f.close(); }
});

test('first administrator, authentication, CSRF, password changes and session revocation', async () => {
  const f = await fixture();
  try {
    const admin = f.client(), anonymous = f.client();
    assert.equal((await anonymous.send('/api/auth/session')).data.setupRequired, true);
    assert.equal((await anonymous.send('/api/visitors')).status, 401);
    assert.equal((await admin.send('/api/auth/setup', 'POST', { name: 'A', username: 'admin', password: 'short' })).status, 400);
    const setup = await admin.setup();
    assert.equal(setup.user.role, 'admin'); assert.equal(setup.user.passwordHash, undefined);
    assert.equal((await anonymous.send('/api/auth/setup', 'POST', { name: 'B', username: 'other', password })).status, 409);
    assert.equal((await admin.send('/api/employees', 'POST', { name: 'Sam' }, { 'X-CSRF-Token': 'wrong' })).status, 403);
    assert.equal((await admin.send('/api/employees', 'POST', { name: 'Sam' }, { Origin: 'https://attacker.test' })).status, 403);
    assert.equal((await admin.send('/api/users')).data[0].passwordHash, undefined);
    const second = f.client(); await second.login('admin');
    assert.equal((await admin.send('/api/auth/password', 'POST', { currentPassword: 'wrong', password: 'New test password!' })).status, 400);
    assert.equal((await admin.send('/api/auth/password', 'POST', { currentPassword: password, password: 'New test password!' })).status, 200);
    assert.equal((await second.send('/api/users')).status, 401);
    assert.equal((await admin.send('/api/auth/logout', 'POST')).status, 200);
    assert.equal((await admin.send('/api/users')).status, 401);
    assert.equal((await anonymous.send('/api/auth/login', 'POST', { username: 'admin', password })).status, 401);
    assert.equal((await anonymous.send('/api/auth/login', 'POST', { username: 'ADMIN', password: 'New test password!' })).status, 200);
    const db = new DatabaseSync(path.join(f.dir, 'visitors.sqlite'));
    try { assert.notEqual(db.prepare('SELECT passwordHash FROM users').get().passwordHash, password); db.prepare('UPDATE sessions SET lastSeen=?').run(Date.now() - 31 * 60000); } finally { db.close(); }
    assert.equal((await anonymous.send('/api/users')).status, 401);
  } finally { await f.close(); }
});

test('directory, check-in retry, corrections, stale writes, check-out and audit history', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin);
    assert.equal((await admin.send('/api/visitors', 'POST', { name: 'Invalid', hostId: 'missing', purpose: 'Meeting', requestKey: randomUUID() })).status, 400);
    const key = randomUUID(), record = await visitor(admin, host.id, { requestKey: key });
    const duplicate = await admin.send('/api/visitors', 'POST', { ...record, requestKey: key });
    assert.equal(duplicate.status, 200); assert.equal(duplicate.data.id, record.id);
    assert.equal((await admin.send('/api/visitors', 'POST', { ...record, company: 'Changed retry', requestKey: key })).status, 409);
    assert.equal((await admin.send(`/api/visitors/${record.id}`)).status, 200);
    assert.equal((await admin.send(`/api/visitors/${record.id}`, 'PUT', { ...record, company: 'Corrected' })).status, 400);
    const corrected = await admin.send(`/api/visitors/${record.id}`, 'PUT', { ...record, company: 'Corrected', reason: 'Company supplied at reception' });
    assert.equal(corrected.status, 200); assert.equal(corrected.data.version, 2);
    assert.equal((await admin.send(`/api/visitors/${record.id}`, 'PUT', { ...record, reason: 'Stale save' })).status, 409);
    assert.equal((await admin.send(`/api/visitors/${record.id}/checkout`, 'POST', { version: 1 })).status, 409);
    const checkout = await admin.send(`/api/visitors/${record.id}/checkout`, 'POST', { version: 2 });
    assert.equal(checkout.status, 200); assert.ok(checkout.data.checkedOut);
    assert.equal((await admin.send(`/api/visitors/${record.id}/checkout`, 'POST', { version: 3 })).status, 409);
    const inactive = await admin.send(`/api/employees/${host.id}`, 'PUT', { ...host, name: 'Renamed Host', active: false });
    assert.equal(inactive.status, 200);
    assert.equal((await admin.send(`/api/employees/${host.id}`, 'PUT', { ...host, active: true })).status, 409);
    assert.equal((await admin.send('/api/visitors', 'POST', { ...record, requestKey: randomUUID() })).status, 400);
    assert.equal((await admin.send(`/api/visitors/${record.id}`)).data.host, 'Sam Host');
    const events = (await admin.send('/api/audit')).data.items;
    const correction = events.find(e => e.action === 'visitor.corrected');
    assert.equal(correction.actorName, 'Admin'); assert.equal(correction.details.reason, 'Company supplied at reception'); assert.deepEqual(correction.details.fields, ['company']);
    assert.ok(events.some(e => e.action === 'visitor.checked_out'));
    assert.ok(events.some(e => e.action === 'visitor.viewed'));
    assert.equal(JSON.stringify(events).includes('Private reception note'), false);
  } finally { await f.close(); }
});

test('roles prevent cross-host access, sensitive data exposure and unauthorised management', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const own = await employee(admin), other = await employee(admin, 'Other Host');
    const ownVisit = await visitor(admin, own.id), otherVisit = await visitor(admin, other.id, { company: 'Other company' });
    const hostAccount = await account(admin, 'host.user', 'host', own.id);
    await account(admin, 'security.user', 'security'); await account(admin, 'reception.user', 'receptionist');
    const host = f.client(), security = f.client(), receptionist = f.client(); await host.login('host.user'); await security.login('security.user'); await receptionist.login('reception.user');
    const list = await host.send('/api/visitors'); assert.equal(list.data.total, 1); assert.equal(list.data.items[0].id, ownVisit.id); assert.equal(list.data.items[0].notes, undefined);
    assert.equal((await host.send(`/api/visitors/${otherVisit.id}`)).status, 404);
    assert.equal((await host.send('/api/visitor-filters')).data.company.includes('Other company'), false);
    for (const role of [host, security]) {
      assert.equal((await role.send('/api/visitors/export')).status, 403);
      assert.equal((await role.send('/api/users')).status, 403);
      assert.equal((await role.send('/api/audit')).status, 403);
      assert.equal((await role.send('/api/backups')).status, 403);
      assert.equal((await role.send('/api/employees', 'POST', { name: 'Forbidden' })).status, 403);
      assert.equal((await role.send(`/api/visitors/${ownVisit.id}`, 'PUT', { ...ownVisit, reason: 'Forbidden' })).status, 403);
    }
    const limited = (await security.send(`/api/visitors/${ownVisit.id}`)).data;
    assert.equal(limited.email, undefined); assert.equal(limited.phone, undefined); assert.equal(limited.notes, undefined);
    assert.equal((await security.send('/api/visitors?q=alex%40example.test')).data.total, 0);
    assert.equal((await host.send(`/api/visitors/${ownVisit.id}/checkout`, 'POST', { version: 1 })).status, 403);
    assert.equal((await security.send(`/api/visitors/${ownVisit.id}/checkout`, 'POST', { version: 1 })).status, 200);
    assert.equal((await receptionist.send('/api/visitors/export')).status, 200);
    assert.equal((await receptionist.send('/api/users')).status, 403);
    assert.equal((await admin.send(`/api/users/${hostAccount.id}`, 'PUT', { ...hostAccount, active: false })).status, 200);
    assert.equal((await host.send('/api/visitors')).status, 401);
    const self = (await admin.send('/api/users')).data.find(u => u.role === 'admin');
    assert.equal((await admin.send(`/api/users/${self.id}`, 'PUT', { ...self, active: false })).status, 400);
    assert.equal((await admin.send('/api/users', 'POST', { name: 'No link', username: 'unlinked', role: 'host', password })).status, 400);
  } finally { await f.close(); }
});

test('history boundaries, scoped statistics, pagination, sorting and safe filtered CSV export', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin);
    const first = await visitor(admin, host.id, { name: '=SUM(1,2)', company: 'Boundary Co' });
    const last = await visitor(admin, host.id, { name: 'Zulu', purpose: 'Delivery' });
    const db = new DatabaseSync(path.join(f.dir, 'visitors.sqlite'));
    try {
      db.prepare('UPDATE visitors SET checkedIn=?,checkedOut=? WHERE id=?').run('2026-10-07T22:00:00.000Z', '2026-10-07T23:00:00.000Z', first.id);
      db.prepare('UPDATE visitors SET checkedIn=? WHERE id=?').run('2026-10-08T22:00:00.000Z', last.id);
    } finally { db.close(); }
    const bounds = 'from=2026-10-07T22%3A00%3A00Z&to=2026-10-08T22%3A00%3A00Z';
    const filtered = await admin.send(`/api/visitors?${bounds}&company=Boundary%20Co&purpose=Meeting&department=Operations&hostId=${host.id}`);
    assert.equal(filtered.data.total, 1); assert.equal(filtered.data.items[0].id, first.id);
    assert.equal((await admin.send('/api/visitors?from=2026-10-09&to=2026-10-08')).status, 400);
    const stats = (await admin.send(`/api/stats?${bounds}`)).data; assert.equal(stats.today, 1); assert.equal(stats.departed, 1); assert.equal(Math.round(stats.average), 60);
    const csv = await admin.send(`/api/visitors/export?${bounds}`); assert.equal(csv.status, 200); assert.ok(csv.data.toString().includes("'=SUM(1,2)")); assert.equal(csv.data.toString().includes('Zulu'), false);
    for (let index = 0; index < 22; index++) await visitor(admin, host.id, { name: `Visitor ${String(index).padStart(2, '0')}` });
    const page1 = (await admin.send('/api/visitors?sort=name')).data, page2 = (await admin.send('/api/visitors?sort=name&page=2')).data;
    assert.equal(page1.total, 24); assert.equal(page1.items.length, 20); assert.equal(page2.items.length, 4);
    assert.equal(new Set([...page1.items, ...page2.items].map(v => v.id)).size, 24);
    assert.equal((await admin.send('/api/visitors?sort=SQL')).status, 400);
    assert.equal((await admin.send('/api/visitors?page=0')).status, 400);
    assert.equal((await admin.send('/api/visitors?q=%27%20OR%201%3D1')).data.total, 0);
  } finally { await f.close(); }
});

test('legacy migration, overnight overview, restart persistence and verified restore', async () => {
  const id = randomUUID(), legacy = [{ id, name: 'Legacy Visitor', host: 'Old Host', purpose: 'Meeting', company: 'Legacy Co', email: '', phone: '', notes: 'Keep this note', checkedIn: '2026-10-06T12:00:00.000Z', checkedOut: null }];
  const f = await fixture(legacy);
  try {
    const admin = f.client(); await admin.setup();
    const migrated = (await admin.send('/api/visitors')).data.items;
    assert.equal(migrated.length, 1); assert.equal(migrated[0].id, id); assert.ok(migrated[0].hostId);
    assert.deepEqual(JSON.parse(await readFile(path.join(f.dir, 'visitors.json'), 'utf8')), legacy);
    const overview = await admin.send('/api/visitors?view=dashboard&from=2026-10-08T00%3A00%3A00Z&to=2026-10-09T00%3A00%3A00Z');
    assert.equal(overview.data.total, 1);
    const backup = await admin.send('/api/backups', 'POST'); assert.equal(backup.status, 201, JSON.stringify(backup.data));
    assert.equal((await admin.send(`/api/backups/${backup.data.name}`)).status, 200);
    const backupFile = path.join(f.dir, 'backups', backup.data.name), restoredDir = path.join(f.dir, 'restored');
    assert.equal(restoreBackup(backupFile, restoredDir), restoredDir);
    assert.throws(() => restoreBackup(backupFile, restoredDir), /new directory/);
    const restored = new DatabaseSync(path.join(restoredDir, 'visitors.sqlite'));
    try { assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM visitors').get().count, 1); assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 0); assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); } finally { restored.close(); }
    await f.stop(); await f.start(); await admin.login('admin');
    assert.equal((await admin.send('/api/visitors')).data.total, 1);
    assert.equal((await admin.send('/api/visitors')).data.items[0].notes, 'Keep this note');
    assert.equal((await admin.send('/data/visitors.sqlite')).status, 404);
    await f.stop(); await f.start(restoredDir); await admin.login('admin');
    assert.equal((await admin.send('/api/visitors')).data.items[0].id, id);
    assert.ok((await admin.send('/api/audit')).data.items.some(event => event.action === 'backup.restored'));
  } finally { await f.close(); }
});

test('simultaneous corrections accept one version and reject the stale update', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin), record = await visitor(admin, host.id);
    const results = await Promise.all(['First', 'Second'].map(company => admin.send(`/api/visitors/${record.id}`, 'PUT', { ...record, company, reason: 'Concurrent correction test' })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  } finally { await f.close(); }
});

test('failed login attempts are rate limited', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const attacker = f.client();
    for (let i = 0; i < 10; i++) assert.equal((await attacker.send('/api/auth/login', 'POST', { username: 'admin', password: 'wrong' })).status, 401);
    const response = await attacker.send('/api/auth/login', 'POST', { username: 'admin', password });
    assert.equal(response.status, 429); assert.ok(response.headers.get('retry-after'));
  } finally { await f.close(); }
});

test('automatic startup backups and failed transactions preserve valid records', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin);
    const db = new DatabaseSync(path.join(f.dir, 'visitors.sqlite'));
    try {
      db.exec("CREATE TRIGGER reject_test BEFORE INSERT ON audit WHEN NEW.action='visitor.checked_in' BEGIN SELECT RAISE(ABORT, 'simulated audit write failure'); END;");
      const result = await admin.send('/api/visitors', 'POST', { name: 'Rollback visitor', hostId: host.id, purpose: 'Meeting', requestKey: randomUUID() });
      assert.equal(result.status, 500);
      assert.equal((await admin.send('/api/visitors')).data.total, 0);
      db.exec('DROP TRIGGER reject_test');
    } finally { db.close(); }
    await visitor(admin, host.id, { name: 'ZoÃ« æŽ' });
    await f.stop(); await f.start(); await admin.login('admin');
    const backups = (await admin.send('/api/backups')).data;
    assert.ok(backups.length >= 1);
    assert.ok((await admin.send('/api/audit')).data.items.some(e => e.action === 'backup.created' && e.details.kind === 'automatic'));
    assert.equal((await admin.send('/api/visitors')).data.items[0].name, 'ZoÃ« æŽ');
  } finally { await f.close(); }
});

test('returning visitor profiles and pre-registered appointment lifecycle', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin);
    const first = await visitor(admin, host.id, { name: 'Returning Person', email: 'returning@example.test' });
    const profiles = await admin.send('/api/visitor-profiles?q=returning');
    assert.equal(profiles.status, 200); assert.equal(profiles.data.length, 1); assert.equal(profiles.data[0].visitCount, 1);
    const scheduledFor = new Date(Date.now() + 3600000).toISOString(), expectedEnd = new Date(Date.now() + 7200000).toISOString();
    const created = await admin.send('/api/appointments', 'POST', { profileId: profiles.data[0].id, name: 'Returning Person', company: 'Updated Company', email: 'returning@example.test', phone: '', hostId: host.id, purpose: 'Follow-up', notes: 'Expected visitor', scheduledFor, expectedEnd });
    assert.equal(created.status, 201, JSON.stringify(created.data)); assert.equal(created.data.status, 'expected');
    const expected = await admin.send(`/api/appointments?status=expected&from=${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86400000).toISOString())}`);
    assert.equal(expected.data.length, 1); assert.equal(expected.data[0].id, created.data.id);
    const edited = await admin.send(`/api/appointments/${created.data.id}`, 'PUT', { ...created.data, purpose: 'Planning meeting', reason: 'Agenda updated' });
    assert.equal(edited.status, 200); assert.equal(edited.data.version, 2);
    assert.equal((await admin.send(`/api/appointments/${created.data.id}`, 'PUT', { ...created.data, reason: 'Stale' })).status, 409);
    const arrived = await admin.send(`/api/appointments/${created.data.id}/arrive`, 'POST', { version: 2, requestKey: randomUUID() });
    assert.equal(arrived.status, 201); assert.equal(arrived.data.appointmentId, created.data.id); assert.equal(arrived.data.profileId, first.profileId);
    assert.equal((await admin.send(`/api/appointments/${created.data.id}/arrive`, 'POST', { version: 3, requestKey: randomUUID() })).status, 409);
    const updatedProfiles = await admin.send('/api/visitor-profiles?q=returning'); assert.equal(updatedProfiles.data[0].visitCount, 2);
    const second = await admin.send('/api/appointments', 'POST', { name: 'No Show', company: '', email: 'noshow@example.test', phone: '', hostId: host.id, purpose: 'Interview', notes: '', scheduledFor, expectedEnd: '' });
    const noShow = await admin.send(`/api/appointments/${second.data.id}/no-show`, 'POST', { version: 1, reason: 'Did not arrive' });
    assert.equal(noShow.status, 200); assert.equal(noShow.data.status, 'no_show');
    const third = await admin.send('/api/appointments', 'POST', { name: 'Cancelled Person', company: '', email: '', phone: '0123456789', hostId: host.id, purpose: 'Meeting', notes: '', scheduledFor, expectedEnd: '' });
    const cancelled = await admin.send(`/api/appointments/${third.data.id}/cancel`, 'POST', { version: 1, reason: 'Visitor requested cancellation' });
    assert.equal(cancelled.status, 200); assert.equal(cancelled.data.status, 'cancelled');
    const events = (await admin.send('/api/audit')).data.items;
    assert.ok(events.some(event => event.action === 'appointment.arrived'));
    assert.ok(events.some(event => event.action === 'appointment.no_show'));
    assert.ok(events.some(event => event.action === 'appointment.cancelled'));
  } finally { await f.close(); }
});

test('badges, safety fields, live occupancy and evacuation roll call', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const hostEmployee = await employee(admin);
    await account(admin, 'safety.user', 'security'); await account(admin, 'host.safety', 'host', hostEmployee.id);
    const expectedDeparture = new Date(Date.now() + 3600000).toISOString();
    const onsite = await visitor(admin, hostEmployee.id, { category: 'Contractor', vehicle: 'ABC 123 GP', destination: 'Workshop 2', expectedDeparture, escortRequired: true, escortName: 'Jordan', inductionAccepted: true, assistanceNotes: 'Uses the accessible assembly point' });
    assert.match(onsite.badgeCode, /^V-[A-F0-9]{8}$/); assert.equal(onsite.category, 'Contractor'); assert.ok(onsite.inductionAcceptedAt);
    const roster = await admin.send('/api/safety/onsite'); assert.equal(roster.status, 200); assert.equal(roster.data[0].assistanceNotes, 'Uses the accessible assembly point');
    const emergency = await admin.send('/api/emergencies', 'POST', { name: 'Fire drill' });
    assert.equal(emergency.status, 201); assert.equal(emergency.data.visitors.length, 1); assert.equal(emergency.data.visitors[0].status, 'unaccounted');
    assert.equal((await admin.send('/api/emergencies', 'POST', { name: 'Duplicate drill' })).status, 409);
    await visitor(admin, hostEmployee.id, { name: 'Arrived after alarm' });
    const snapshot = (await admin.send('/api/emergencies')).data[0]; assert.equal(snapshot.visitors.length, 1);
    const accounted = await admin.send(`/api/emergencies/${emergency.data.id}/visitors/${onsite.id}`, 'PUT', { status: 'accounted', notes: 'At assembly point A' });
    assert.equal(accounted.status, 200); assert.equal(accounted.data.accountedBy, 'Admin');
    const closed = await admin.send(`/api/emergencies/${emergency.data.id}/close`, 'POST', { confirmUnaccounted: false }); assert.equal(closed.status, 200); assert.equal(closed.data.status, 'closed');
    assert.equal((await admin.send(`/api/emergencies/${emergency.data.id}/visitors/${onsite.id}`, 'PUT', { status: 'left', notes: '' })).status, 409);
    const host = f.client(); await host.login('host.safety'); assert.equal((await host.send('/api/safety/onsite')).status, 403); assert.equal((await host.send('/api/emergencies')).status, 403);
    const security = f.client(); await security.login('safety.user'); assert.equal((await security.send('/api/safety/onsite')).status, 200); assert.equal((await security.send('/api/emergencies')).status, 200);
    const events = (await admin.send('/api/audit')).data.items; assert.ok(events.some(event => event.action === 'emergency.started')); assert.ok(events.some(event => event.action === 'emergency.closed'));
  } finally { await f.close(); }
});

test('workspace settings, required fields, capacity configuration and retention anonymisation', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin);
    const oldVisit = await visitor(admin, host.id, { name: 'Old Personal Record', email: 'old@example.test', company: 'Old Co', notes: 'Erase me' });
    await admin.send(`/api/visitors/${oldVisit.id}/checkout`, 'POST', { version: oldVisit.version });
    const db = new DatabaseSync(path.join(f.dir, 'visitors.sqlite'));
    try { db.prepare('UPDATE visitors SET checkedIn=?,checkedOut=? WHERE id=?').run('2020-01-01T08:00:00.000Z', '2020-01-01T09:00:00.000Z', oldVisit.id); } finally { db.close(); }
    const configuration = { organisationName: 'Acme Reception', siteName: 'Johannesburg HQ', privacyNotice: 'We use these details for access and safety.', categories: ['Guest', 'Vendor'], requiredFields: ['company', 'destination'], retentionDays: 30, kioskTimeoutSeconds:60, capacityLimit: 1 };
    const saved = await admin.send('/api/settings', 'PUT', configuration); assert.equal(saved.status, 200); assert.deepEqual(saved.data.categories, ['Guest', 'Vendor']);assert.equal(saved.data.kioskTimeoutSeconds,60);
    const publicSession = await f.client().send('/api/auth/session'); assert.equal(publicSession.data.settings.organisationName, 'Acme Reception'); assert.equal(publicSession.data.settings.retentionDays, undefined);
    assert.equal((await admin.send('/api/visitors', 'POST', { name: 'Missing fields', hostId: host.id, purpose: 'Meeting', category: 'Guest', requestKey: randomUUID() })).status, 400);
    const valid = await admin.send('/api/visitors', 'POST', { name: 'Configured Guest', company: 'New Co', destination: 'Floor 2', hostId: host.id, purpose: 'Meeting', category: 'Guest', requestKey: randomUUID() }); assert.equal(valid.status, 201);
    assert.equal((await admin.send('/api/visitors', 'POST', { name: 'Bad category', company: 'X', destination: 'Y', hostId: host.id, purpose: 'Meeting', category: 'Visitor', requestKey: randomUUID() })).status, 400);
    const preview = await admin.send('/api/retention/preview'); assert.equal(preview.data.visits, 1); assert.equal(preview.data.retentionDays, 30);
    assert.equal((await admin.send('/api/retention/run', 'POST', { confirm: false })).status, 400);
    const applied = await admin.send('/api/retention/run', 'POST', { confirm: true }); assert.equal(applied.data.anonymized, 1);
    const anonymized = (await admin.send(`/api/visitors/${oldVisit.id}`)).data; assert.equal(anonymized.name, 'Anonymised visitor'); assert.equal(anonymized.email, ''); assert.equal(anonymized.notes, ''); assert.ok(anonymized.anonymizedAt);
    assert.equal((await admin.send('/api/retention/preview')).data.visits, 0);
    assert.ok((await admin.send('/api/audit')).data.items.some(event => event.action === 'retention.applied' && event.details.count === 1));
  } finally { await f.close(); }
});

test('self-service queues protect identity data and enforce the ticket lifecycle', async () => {
  const f = await fixture();
  try {
    const admin=f.client(),kiosk=f.client();await admin.setup();
    const service=await admin.send('/api/queue/services','POST',{name:'Customer service',description:'General enquiries',prefix:'CS',active:true,acceptingTickets:true,maxWaiting:2,slaMinutes:1,estimatedMinutes:10,priorityEnabled:true});
    assert.equal(service.status,201,JSON.stringify(service.data));
    const config=await kiosk.send('/api/kiosk/config');assert.equal(config.status,200);assert.equal(config.data.services[0].name,'Customer service');assert.equal(config.data.biometricAvailable,false);assert.equal(config.data.notificationAvailable,false);assert.equal(config.data.kioskTimeoutSeconds,120);
    assert.equal((await kiosk.send('/api/kiosk/biometric/verify','POST',{image:'data:image/jpeg;base64,AA==',consent:true})).status,503);
    assert.equal((await kiosk.send('/api/queue/tickets')).status,401);
    const requestKey=randomUUID(),trackingToken=randomUUID(),joined=await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'Queue Visitor',phone:'0123456789',identification:'9001015009087',verificationMethod:'card',priority:true,requestKey,trackingToken});
    assert.equal(joined.status,201);assert.equal(joined.data.ticketNumber,'CS-001');assert.equal(joined.data.identificationLast4,'9087');assert.equal(joined.data.identificationHash,undefined);assert.equal(joined.data.requestKey,undefined);assert.equal(joined.data.estimatedWaitMinutes,0);
    const duplicate=await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'Queue Visitor',requestKey,trackingToken});assert.equal(duplicate.data.id,joined.data.id);assert.equal(duplicate.data.trackingToken,trackingToken);
    assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'No consent',verificationMethod:'biometric',requestKey:randomUUID()})).status,400);
    const camera=await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'Camera Visitor',verificationMethod:'camera',biometricConsent:true,requestKey:randomUUID(),trackingToken:randomUUID()});assert.equal(camera.status,201);assert.equal(camera.data.estimatedWaitMinutes,10);assert.match(camera.data.consentReceiptId,/^[a-f0-9-]{36}$/);
    const receipt=await kiosk.send(`/api/kiosk/consent/${camera.data.consentReceiptId}`);assert.equal(receipt.status,200);assert.equal(receipt.data.ticketNumber,'CS-002');assert.equal(receipt.data.verificationMethod,'camera');
    assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'Over capacity',requestKey:randomUUID(),trackingToken:randomUUID()})).status,409);
    const tracked=await kiosk.send(`/api/kiosk/tickets/${camera.data.id}/status?token=${camera.data.trackingToken}`);assert.equal(tracked.status,200);assert.equal(tracked.data.position,2);assert.equal(tracked.data.estimatedWaitMinutes,10);assert.equal((await kiosk.send(`/api/kiosk/tickets/${camera.data.id}/status?token=${randomUUID()}`)).status,404);const selfCancelled=await kiosk.send(`/api/kiosk/tickets/${camera.data.id}/status`,'POST',{token:camera.data.trackingToken});assert.equal(selfCancelled.data.status,'cancelled');assert.equal((await kiosk.send(`/api/kiosk/tickets/${camera.data.id}/status`,'POST',{token:camera.data.trackingToken})).status,409);
    const paused=await admin.send(`/api/queue/services/${service.data.id}/availability`,'POST',{version:service.data.version,acceptingTickets:false,reason:'Lunch break'});assert.equal(paused.status,200);assert.equal(paused.data.acceptingTickets,0);assert.equal((await kiosk.send('/api/kiosk/config')).data.services[0].pausedReason,'Lunch break');assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'Paused visitor',requestKey:randomUUID(),trackingToken:randomUUID()})).status,409);const resumed=await admin.send(`/api/queue/services/${service.data.id}/availability`,'POST',{version:paused.data.version,acceptingTickets:true});assert.equal(resumed.data.acceptingTickets,1);
    const agingDb=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));try{agingDb.prepare('UPDATE queue_tickets SET checkedInAt=? WHERE id=?').run(new Date(Date.now()-2*60000).toISOString(),joined.data.id);}finally{agingDb.close();}const activeTickets=await admin.send('/api/queue/tickets');assert.equal(activeTickets.data.find(item=>item.id===joined.data.id).slaBreached,1);assert.equal((await admin.send('/api/queue/stats')).data[0].breached,1);
    const called=await admin.send('/api/queue/next','POST',{serviceId:service.data.id,desk:'Desk 2'});assert.equal(called.status,200);assert.equal(called.data.status,'called');
    const display=await kiosk.send('/api/kiosk/display');assert.deepEqual(display.data[0],{ticketNumber:'CS-001',status:'called',desk:'Desk 2',service:'Customer service'});
    const started=await admin.send(`/api/queue/tickets/${joined.data.id}/start`,'POST',{version:2});assert.equal(started.data.status,'serving');
    const completed=await admin.send(`/api/queue/tickets/${joined.data.id}/complete`,'POST',{version:3});assert.equal(completed.data.status,'completed');assert.ok(completed.data.completedAt);
    assert.equal((await kiosk.send('/api/public/queue/tickets','POST',{serviceId:service.data.id,name:'Too early',phone:'0123456789',requestKey:randomUUID(),trackingToken:randomUUID()})).status,400);assert.equal((await kiosk.send('/api/public/queue/tickets','POST',{serviceId:service.data.id,name:'No phone',arrivalConfirmed:true,requestKey:randomUUID(),trackingToken:randomUUID()})).status,400);const remoteToken=randomUUID(),remote=await kiosk.send('/api/public/queue/tickets','POST',{serviceId:service.data.id,name:'Remote Visitor',phone:'0820000000',arrivalConfirmed:true,identification:'must-not-store',verificationMethod:'biometric',requestKey:randomUUID(),trackingToken:remoteToken});assert.equal(remote.status,201);assert.equal(remote.data.source,'remote');assert.equal(remote.data.verificationMethod,'manual');assert.equal(remote.data.identificationLast4,'');assert.equal((await kiosk.send(`/api/kiosk/tickets/${remote.data.id}/status?token=${remoteToken}`)).status,200);assert.equal((await admin.send('/api/queue/tickets')).data.find(item=>item.id===remote.data.id).source,'remote');
    const reportFrom=encodeURIComponent(new Date(Date.now()-86400000).toISOString()),reportTo=encodeURIComponent(new Date(Date.now()+86400000).toISOString()),report=await admin.send(`/api/queue/report?from=${reportFrom}&to=${reportTo}`);assert.equal(report.status,200);assert.equal(report.data.services[0].total,3);assert.equal(report.data.services[0].kiosk,2);assert.equal(report.data.services[0].remote,1);assert.equal(report.data.services[0].completed,1);assert.equal(report.data.services[0].cancelled,1);assert.equal(report.data.services[0].abandoned,1);assert.equal(report.data.services[0].terminal,2);assert.equal(report.data.services[0].abandonmentRate,50);assert.deepEqual(report.data.summary,{total:3,kiosk:2,remote:1,completed:1,cancelled:1,noShow:0,abandoned:1,terminal:2,abandonmentRate:50});assert.equal(report.data.daily[0].remote,1);assert.equal(report.data.daily[0].abandoned,1);assert.equal(report.data.daily[0].abandonmentRate,50);const exported=await admin.send(`/api/queue/report/export?from=${reportFrom}&to=${reportTo}`);assert.equal(exported.status,200);assert.match(exported.data.toString('utf8'),/ticketNumber,|"ticketNumber"/);assert.match(exported.data.toString('utf8'),/"source"/);assert.match(exported.data.toString('utf8'),/"remote"/);assert.match(exported.data.toString('utf8'),/"outcome"/);assert.match(exported.data.toString('utf8'),/"abandoned"/);assert.match(exported.headers.get('content-disposition'),/queue-report\.csv/);
    const db=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));try{const stored=db.prepare('SELECT identificationHash FROM queue_tickets WHERE id=?').get(joined.data.id);assert.match(stored.identificationHash,/^[a-f0-9]{64}$/);assert.equal(stored.identificationHash.includes('9001015009087'),false);db.prepare('UPDATE queue_tickets SET completedAt=? WHERE id=?').run('2020-01-01T00:00:00.000Z',joined.data.id);}finally{db.close();}
    const workspace=(await admin.send('/api/settings')).data;assert.equal((await admin.send('/api/settings','PUT',{...workspace,queueRetentionDays:1})).status,200);const retained=await admin.send('/api/retention/run','POST',{confirm:true});assert.equal(retained.data.queueAnonymized,1);const archived=(await admin.send('/api/queue/tickets?status=all')).data.find(item=>item.id===joined.data.id);assert.equal(archived.name,'Anonymised queue visitor');assert.equal(archived.identificationLast4,'');
    const auditItems=(await admin.send('/api/audit')).data.items;assert.ok(auditItems.some(event=>event.action==='queue.complete'));assert.ok(auditItems.some(event=>event.action==='queue.service_paused'));assert.ok(auditItems.some(event=>event.action==='queue.service_resumed'));
  } finally { await f.close(); }
});

test('opt-in queue messages use the durable notification outbox', async () => {
  const received=[];
  const provider=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({reference:`message-${received.length}`}));});
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  const port=provider.address().port,f=await fixture(undefined,{QUEUE_NOTIFICATION_PROVIDER_URL:`http://127.0.0.1:${port}/messages`});
  try{
    const admin=f.client(),kiosk=f.client();await admin.setup();
    const service=await admin.send('/api/queue/services','POST',{name:'Licensing',description:'Licence help',prefix:'LIC',active:true,estimatedMinutes:5,priorityEnabled:true});
    assert.equal((await kiosk.send('/api/kiosk/config')).data.notificationAvailable,true);
    assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'No phone',notificationConsent:true,requestKey:randomUUID(),trackingToken:randomUUID()})).status,400);
    const joined=await kiosk.send('/api/kiosk/tickets','POST',{serviceId:service.data.id,name:'Message Visitor',phone:'+27110001111',notificationConsent:true,requestKey:randomUUID(),trackingToken:randomUUID()});assert.equal(joined.status,201);assert.ok(joined.data.notificationConsentAt);
    await admin.send('/api/queue/next','POST',{serviceId:service.data.id,desk:'Desk 7'});
    const deadline=Date.now()+3000;while(received.length<2&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(received.length,2);assert.deepEqual(received.map(item=>item.event),['joined','called']);assert.ok(received.every(item=>item.destination==='+27110001111'));assert.ok(received.every(item=>!JSON.stringify(item).includes('Message Visitor')));
    const status=await admin.send('/api/queue/notifications');assert.equal(status.data.configured,true);assert.equal(status.data.sent,2);assert.equal(status.data.failed,0);
    const db=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));try{assert.equal(db.prepare('SELECT COUNT(*) count FROM queue_notifications WHERE status=?').get('sent').count,2);}finally{db.close();}
  } finally {await f.close();await new Promise(resolve=>provider.close(resolve));}
});

test('opt-in appointment messages use a durable privacy-limited outbox',async()=>{
 const received=[];let failConfirmation=false;const provider=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));res.writeHead(failConfirmation&&received.at(-1).event==='appointment.confirmed'?503:200,{'Content-Type':'application/json'});res.end(JSON.stringify({reference:`appointment-${received.length}`}));});
 await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));const port=provider.address().port,f=await fixture(undefined,{QUEUE_NOTIFICATION_PROVIDER_URL:`http://127.0.0.1:${port}/messages`,APPOINTMENT_VERIFICATION_KEY:Buffer.alloc(32,9).toString('base64')});
 try{
  const admin=f.client(),anonymous=f.client();await admin.setup();const configuration=(await admin.send('/api/settings')).data;await admin.send('/api/settings','PUT',{...configuration,institutionType:'healthcare',publicBookingEnabled:true,categories:[...new Set([...configuration.categories,'Patient'])]});
  const future=new Date(Date.now()+7*86400000),date=future.toISOString().slice(0,10),weekday=new Date(date+'T00:00:00Z').getUTCDay(),providerRecord=await admin.send('/api/employees','POST',{name:'Notification Provider',bookable:true,consultationRoom:'Room N',appointmentServices:['Consultation'],availability:{days:[{weekday,start:'08:00',end:'12:00',breakStart:'',breakEnd:''}],durationMinutes:30,bufferMinutes:0,capacity:1}});
  const slots=await anonymous.send('/api/public/booking/slots?'+new URLSearchParams({date,service:'Consultation',hostId:providerRecord.data.id})),requestKey=randomUUID(),payload={name:'Notification Patient',phone:'+27820000000',email:'demo@example.test',privacyAccepted:true,notificationConsent:true,hostId:providerRecord.data.id,service:'Consultation',scheduledFor:slots.data[0].scheduledFor,requestKey};
  const booked=await anonymous.send('/api/public/booking/create','POST',payload);assert.equal(booked.status,201,JSON.stringify(booked.data));
  assert.equal(received.length,0);
  const verify=async(reference,key,tryWrong=false)=>{
   const proof={reference,requestKey:key};
   const start=await anonymous.send('/api/public/booking/verify/start','POST',proof);assert.equal(start.status,200,JSON.stringify(start.data));assert.deepEqual(start.data,{verified:false});
   const message=received.at(-1);assert.equal(message.event,'appointment.verification');
   const code=message.message.match(/\b\d{6}\b/)[0];
   if(tryWrong){const denied=await anonymous.send('/api/public/booking/verify/confirm','POST',{...proof,code:code==='000000'?'000001':'000000'});assert.equal(denied.status,400);assert.equal((await anonymous.send('/api/public/booking/verify/start','POST',proof)).status,429);}
   const confirmed=await anonymous.send('/api/public/booking/verify/confirm','POST',{...proof,code});assert.equal(confirmed.status,200,JSON.stringify(confirmed.data));assert.equal(confirmed.data.verified,true);
  };
  await verify(booked.data.reference,requestKey,true);
  let deadline=Date.now()+3000;while(!received.some(x=>x.event==='appointment.confirmed')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
  const confirmation=received.find(x=>x.event==='appointment.confirmed');assert.ok(confirmation);assert.equal(confirmation.destination,'+27820000000');assert.doesNotMatch(JSON.stringify(confirmation),/Notification Patient|Consultation/);
  const appointment=(await admin.send('/api/appointments?status=expected')).data.find(item=>item.id===booked.data.reference);
  const db=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));try{
   const reminder=db.prepare("SELECT status,nextAttemptAt FROM appointment_notifications WHERE appointmentId=? AND event='appointment.reminder'").get(appointment.id);assert.equal(reminder.status,'pending');assert.equal(Date.parse(reminder.nextAttemptAt),Date.parse(appointment.scheduledFor)-86400000);
   assert.equal(db.prepare('SELECT codeHash FROM appointment_contact_verification WHERE appointmentId=?').get(appointment.id).codeHash,'');
   const rescheduled=await admin.send('/api/appointments/'+appointment.id,'PUT',{...appointment,scheduledFor:slots.data[1].scheduledFor,expectedEnd:slots.data[1].expectedEnd,reason:'Fictional time change'});assert.equal(rescheduled.status,200,JSON.stringify(rescheduled.data));
   const updated=db.prepare("SELECT nextAttemptAt FROM appointment_notifications WHERE appointmentId=? AND event='appointment.reminder'").get(appointment.id);
   assert.equal(Date.parse(updated.nextAttemptAt),Date.parse(rescheduled.data.scheduledFor)-86400000);
   db.prepare("UPDATE appointment_notifications SET nextAttemptAt=? WHERE appointmentId=? AND event='appointment.reminder'").run(new Date(Date.now()-60000).toISOString(),appointment.id);
   const refreshed=await admin.send('/api/appointments/'+appointment.id,'PUT',{...rescheduled.data,reason:'Flush fictional due reminder'});assert.equal(refreshed.status,200);
   deadline=Date.now()+3000;while(!received.some(x=>x.event==='appointment.reminder')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
   assert.ok(received.some(x=>x.event==='appointment.reminder'));
   const cancelled=await admin.send('/api/appointments/'+appointment.id+'/cancel','POST',{version:refreshed.data.version,reason:'Fictional cancellation'});assert.equal(cancelled.status,200);
   deadline=Date.now()+3000;while(!received.some(x=>x.event==='appointment.cancelled')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
   assert.ok(received.some(x=>x.event==='appointment.cancelled'));assert.ok(received.some(x=>x.event==='appointment.rescheduled'));
   failConfirmation=true;const nextKey=randomUUID();
   const rebook=await anonymous.send('/api/public/booking/create','POST',{...payload,requestKey:nextKey});assert.equal(rebook.status,201);
   await verify(rebook.data.reference,nextKey);
   const until=Date.now()+3000;let row;while(Date.now()<until){row=db.prepare("SELECT status,attempts,nextAttemptAt FROM appointment_notifications WHERE appointmentId=? AND event='appointment.confirmed'").get(rebook.data.reference);if(row?.attempts===1)break;await new Promise(resolve=>setTimeout(resolve,25));}
   assert.equal(row?.attempts,1);assert.equal(row.status,'pending');assert.ok(Date.parse(row.nextAttemptAt)>Date.now());
  }finally{db.close();}
 }finally{await f.close();await new Promise(resolve=>provider.close(resolve));}
});


test('appointment arrival issues a linked staff queue ticket atomically', async () => {
  const f = await fixture();
  try {
    const admin = f.client(); await admin.setup(); const host = await employee(admin);
    const service = await admin.send('/api/queue/services','POST',{name:'Reception',description:'General arrivals',prefix:'RX',active:true,acceptingTickets:true,maxWaiting:1,slaMinutes:15,estimatedMinutes:10,priorityEnabled:false});
    assert.equal(service.status,201);
    async function book(name) {
      const booked=await admin.send('/api/appointments','POST',{name,hostId:host.id,purpose:'Appointment',scheduledFor:new Date(Date.now()+3600000).toISOString()});
      assert.equal(booked.status,201,JSON.stringify(booked.data));return booked.data;
    }
    const first=await book('Demo Patient One'), second=await book('Demo Patient Two');
    const old=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));
    try{old.prepare('UPDATE appointments SET slotManaged=1,scheduledFor=? WHERE id=?').run(new Date(Date.now()-3*3600000).toISOString(),first.id);}finally{old.close();}
    const arrive=(item,reason=item.id===first.id?'Late fictional arrival':'')=>admin.send(`/api/appointments/${item.id}/arrive`,'POST',{version:item.version,requestKey:randomUUID(),queueServiceId:service.data.id,arrivalOverrideReason:reason});
    assert.equal((await arrive(first,'')).status,400);
    const paused=await admin.send(`/api/queue/services/${service.data.id}/availability`,'POST',{version:service.data.version,acceptingTickets:false,reason:'Demo pause'});
    assert.equal(paused.status,200,JSON.stringify(paused.data));
    assert.equal((await arrive(first)).status,409);
    assert.ok(!(await admin.send('/api/audit')).data.items.some(e=>e.action==='appointment.arrival_override'&&e.entityId===first.id));
    const stillExpected=await admin.send('/api/appointments?status=expected');
    assert.ok(stillExpected.data.some(x=>x.id===first.id));
    assert.equal((await admin.send('/api/queue/tickets')).data.length,0);
    const before=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));
    try{assert.equal(before.prepare('SELECT COUNT(*) count FROM visitors WHERE appointmentId=?').get(first.id).count,0);}finally{before.close();}
    const resumed=await admin.send(`/api/queue/services/${service.data.id}/availability`,'POST',{version:paused.data.version,acceptingTickets:true});
    assert.equal(resumed.status,200,JSON.stringify(resumed.data));
    await account(admin,'appointment.host','host',host.id);
    const hostUser=f.client();await hostUser.login('appointment.host');
    assert.equal((await hostUser.send(`/api/appointments/${first.id}/arrive`,'POST',{version:first.version,requestKey:randomUUID(),queueServiceId:service.data.id})).status,403);
    const simultaneous=await Promise.all([arrive(first),arrive(first)]);
    assert.deepEqual(simultaneous.map(r=>r.status).sort((a,b)=>a-b),[201,409]);
    const accepted=simultaneous.find(r=>r.status===201);
    assert.equal(accepted.data.queueTicketNumber,'RX-001');
    assert.equal((await admin.send('/api/audit')).data.items.filter(e=>e.action==='appointment.arrival_override'&&e.entityId===first.id).length,1);
    const tickets=await admin.send('/api/queue/tickets');assert.equal(tickets.data.length,1);assert.equal(tickets.data[0].visitorId,accepted.data.id);assert.equal(tickets.data[0].source,'staff');
    assert.equal((await arrive(first)).status,409);
    const blocked=await arrive(second);assert.equal(blocked.status,409);
    const expected=await admin.send('/api/appointments?status=expected');assert.ok(expected.data.some(x=>x.id===second.id));
    const db=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));
    try{assert.equal(db.prepare('SELECT COUNT(*) count FROM visitors WHERE appointmentId=?').get(second.id).count,0);}finally{db.close();}
    const anonymous=f.client();assert.equal((await anonymous.send(`/api/appointments/${second.id}/arrive`,'POST',{version:second.version,requestKey:randomUUID(),queueServiceId:service.data.id})).status,401);
  } finally { await f.close(); }
});


test('institution classification defaults, validation, authorisation and persistence', async () => {
  const f=await fixture();
  try {
    const admin=f.client();await admin.setup();
    const initial=(await admin.send('/api/settings')).data;
    assert.equal(initial.institutionType,'corporate');
    assert.equal((await admin.send('/api/settings','PUT',{...initial,institutionType:'invalid'})).status,400);
    const saved=await admin.send('/api/settings','PUT',{...initial,institutionType:'healthcare',categories:[...initial.categories,'Patient']});
    assert.equal(saved.status,200);assert.equal(saved.data.institutionType,'healthcare');
    const publicSession=await f.client().send('/api/auth/session');
    assert.equal(publicSession.data.settings.institutionType,'healthcare');
    assert.ok(publicSession.data.settings.categories.includes('Patient'));
    await account(admin,'reception.test','receptionist');const receptionist=f.client();await receptionist.login('reception.test');
    assert.equal((await receptionist.send('/api/settings','PUT',{...initial,institutionType:'banking'})).status,403);
    const {institutionType,...legacyPayload}=saved.data;
    assert.equal((await admin.send('/api/settings','PUT',legacyPayload)).data.institutionType,'healthcare');
    await f.stop();await f.start();const restarted=f.client();await restarted.login('admin');
    assert.equal((await restarted.send('/api/settings')).data.institutionType,'healthcare');
  } finally {await f.close();}
});


test('workspace modules are independently configurable and disabled endpoints are denied', async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const host=await employee(admin);const initial=(await admin.send('/api/settings')).data;
 assert.deepEqual([initial.visitorsEnabled,initial.appointmentsEnabled,initial.queueEnabled],[true,true,true]);
 assert.equal((await admin.send('/api/settings','PUT',{...initial,queueEnabled:'false'})).status,400);
 const saved=await admin.send('/api/settings','PUT',{...initial,visitorsEnabled:false,queueEnabled:false,institutionType:'healthcare'});assert.equal(saved.status,200);assert.ok(saved.data.categories.includes('Patient'));
 assert.equal((await admin.send('/api/visitors')).status,403);assert.equal((await admin.send('/api/visitors','POST',{})).status,403);assert.equal((await admin.send('/api/visitors/export')).status,403);assert.equal((await admin.send('/api/stats')).status,403);
 assert.equal((await admin.send('/api/queue/services')).status,403);assert.equal((await f.client().send('/api/kiosk/config')).status,403);assert.equal((await f.client().send('/api/public/queue/tickets','POST',{})).status,403);
 const booking=await admin.send('/api/appointments','POST',{name:'Module Demo',hostId:host.id,purpose:'Appointment',category:'Patient',scheduledFor:new Date(Date.now()+3600000).toISOString()});assert.equal(booking.status,201,JSON.stringify(booking.data));
 assert.equal((await admin.send('/api/settings','PUT',{...saved.data,appointmentsEnabled:false})).status,409);
 const arrive=await admin.send('/api/appointments/'+booking.data.id+'/arrive','POST',{version:booking.data.version,requestKey:randomUUID()});assert.equal(arrive.status,201,JSON.stringify(arrive.data));
 const roster=await admin.send('/api/safety/onsite');assert.equal(roster.status,200);assert.ok(roster.data.some(x=>x.id===arrive.data.id));
 assert.equal((await admin.send('/api/visitors/'+arrive.data.id+'/checkout','POST',{version:arrive.data.version})).status,200);
 const disabled=await admin.send('/api/settings','PUT',{...saved.data,appointmentsEnabled:false});assert.equal(disabled.status,200);assert.equal((await admin.send('/api/appointments')).status,403);assert.equal((await admin.send('/api/visitor-profiles')).status,403);
 const {visitorsEnabled,appointmentsEnabled,queueEnabled,...oldClient}=disabled.data;
 const preserved=await admin.send('/api/settings','PUT',oldClient);assert.equal(preserved.status,200);
 await f.stop();await f.start();await admin.login('admin');
 const persisted=(await admin.send('/api/settings')).data;
 assert.deepEqual([persisted.visitorsEnabled,persisted.appointmentsEnabled,persisted.queueEnabled],[false,false,false]);
 assert.equal(persisted.institutionType,'healthcare');
 const restored=await admin.send('/api/settings','PUT',{...persisted,queueEnabled:true,visitorsEnabled:true,appointmentsEnabled:true});assert.equal(restored.status,200);assert.equal((await admin.send('/api/appointments')).status,200);
 }finally{await f.close();}
});


test('public branding is validated and persists in session and kiosk configuration',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const defaults=(await admin.send('/api/settings')).data;
 assert.equal(defaults.publicTheme,'classic');assert.equal(defaults.brandMark,'w.');
 assert.equal((await admin.send('/api/settings','PUT',{...defaults,publicTheme:'invalid'})).status,400);
 assert.equal((await admin.send('/api/settings','PUT',{...defaults,brandMark:'123456789'})).status,400);
 const logo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lL8AAAAASUVORK5CYII=';
 assert.equal((await admin.send('/api/settings','PUT',{...defaults,publicLogo:'data:image/svg+xml;base64,PHN2Zz4='})).status,400);
 assert.equal((await admin.send('/api/settings','PUT',{...defaults,publicLogo:'data:image/png;base64,SGVsbG8='})).status,400);
 const saved=await admin.send('/api/settings','PUT',{...defaults,brandMark:'LM',publicTheme:'blue',publicLogo:logo,publicDeskLabel:'Welcome desk',welcomeText:'Welcome to our demo centre.'});assert.equal(saved.status,200,JSON.stringify(saved.data));
 const anon=f.client();const config=(await anon.send('/api/kiosk/config')).data;assert.equal(config.brandMark,'LM');assert.equal(config.publicLogo,logo);assert.equal(config.publicDeskLabel,'Welcome desk');assert.equal(config.publicTheme,'blue');assert.equal(config.welcomeText,'Welcome to our demo centre.');
 const session=(await anon.send('/api/auth/session')).data.settings;assert.equal(session.brandMark,'LM');assert.equal(session.publicTheme,'blue');
 const {brandMark,publicTheme,welcomeText,...legacy}=saved.data;const preserved=await admin.send('/api/settings','PUT',legacy);assert.equal(preserved.data.brandMark,'LM');assert.equal(preserved.data.publicTheme,'blue');
 }finally{await f.close();}
});


test('practitioner service assignments are validated and preserved across schema upgrades and older updates',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const existing=await employee(admin,'Existing corporate employee');
 assert.equal(existing.bookable,0);assert.deepEqual(existing.appointmentServices,[]);
 await f.stop();const old=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));
 try{old.exec('DROP TABLE appointment_notifications; ALTER TABLE appointments DROP COLUMN notificationConsentAt; DROP INDEX appointment_public_request; ALTER TABLE appointments DROP COLUMN bookingPayloadHash; ALTER TABLE appointments DROP COLUMN bookingRequestHash; ALTER TABLE appointments DROP COLUMN slotBuffer; ALTER TABLE appointments DROP COLUMN slotManaged; ALTER TABLE employees DROP COLUMN availability; ALTER TABLE employees DROP COLUMN bookable; ALTER TABLE employees DROP COLUMN consultationRoom; ALTER TABLE employees DROP COLUMN appointmentServices; PRAGMA user_version=10;');}finally{old.close();}
 await f.start();const operator=f.client();await operator.login('admin');
 const employees=await operator.send('/api/employees');assert.equal(employees.status,200);const migrated=employees.data.find(x=>x.id===existing.id);assert.equal(migrated.name,existing.name);assert.equal(migrated.bookable,0);assert.deepEqual(migrated.appointmentServices,[]);
 const invalid=await operator.send('/api/employees','POST',{name:'Demo Practitioner',bookable:true});assert.equal(invalid.status,400);
 const created=await operator.send('/api/employees','POST',{name:'Demo Practitioner',bookable:true,consultationRoom:'Room 2',appointmentServices:['General consultation','Follow-up',' general consultation ']});assert.equal(created.status,201,JSON.stringify(created.data));assert.equal(created.data.bookable,1);assert.deepEqual(created.data.appointmentServices,['General consultation','Follow-up']);
 const {bookable,consultationRoom,appointmentServices,...legacy}=created.data;
 const updated=await operator.send('/api/employees/'+created.data.id,'PUT',{...legacy,active:true,department:'Demo services'});assert.equal(updated.status,200,JSON.stringify(updated.data));assert.equal(updated.data.consultationRoom,'Room 2');assert.deepEqual(updated.data.appointmentServices,appointmentServices);
 const bad=await operator.send('/api/employees/'+created.data.id,'PUT',{...updated.data,active:true,appointmentServices:[]});assert.equal(bad.status,400);
 await f.stop();await f.start();const reopened=f.client();await reopened.login('admin');const found=(await reopened.send('/api/employees')).data.find(x=>x.id===created.data.id);assert.equal(found.bookable,1);assert.deepEqual(found.appointmentServices,appointmentServices);
 }finally{await f.close();}
});


test('recurring practitioner availability is validated and retained in legacy updates',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const payload={name:'Schedule Demo',bookable:true,consultationRoom:'Room 1',appointmentServices:['Consultation']};
 const availability={days:[{weekday:1,start:'08:00',end:'17:00',breakStart:'12:00',breakEnd:'13:00'}],durationMinutes:30,bufferMinutes:10,capacity:1};
 const saved=await admin.send('/api/employees','POST',{...payload,availability});assert.equal(saved.status,201,JSON.stringify(saved.data));assert.deepEqual(saved.data.availability,availability);
 for(const invalid of [{...availability,durationMinutes:0},{...availability,capacity:0},{...availability,bufferMinutes:-1},{...availability,days:[...availability.days,...availability.days]},{...availability,days:[{...availability.days[0],breakStart:'07:00'}]},{...availability,days:[{...availability.days[0],end:'07:00'}]},{...availability,days:[{weekday:1,start:'08:00',end:'08:10'}]}]) assert.equal((await admin.send('/api/employees','POST',{...payload,availability:invalid})).status,400);
 const {availability:ignored,...legacy}=saved.data;const updated=await admin.send('/api/employees/'+saved.data.id,'PUT',{...legacy,active:true});assert.equal(updated.status,200);assert.deepEqual(updated.data.availability,availability);
 await f.stop();await f.start();const reopened=f.client();await reopened.login('admin');assert.deepEqual((await reopened.send('/api/employees')).data.find(x=>x.id===saved.data.id).availability,availability);
 }finally{await f.close();}
});


test('institution closure dates and practitioner date exceptions are validated and preserve legacy updates',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const settings=(await admin.send('/api/settings')).data;
 assert.deepEqual(settings.closureDates,[]);
 const saved=await admin.send('/api/settings','PUT',{...settings,closureDates:['2027-12-25','2027-01-01','2027-01-01']});assert.equal(saved.status,200);assert.deepEqual(saved.data.closureDates,['2027-01-01','2027-12-25']);
 assert.equal((await admin.send('/api/settings','PUT',{...saved.data,closureDates:['2027-02-29']})).status,400);
 const {closureDates,...legacySettings}=saved.data;assert.deepEqual((await admin.send('/api/settings','PUT',legacySettings)).data.closureDates,closureDates);
 const availability={days:[],durationMinutes:30,bufferMinutes:10,capacity:1,overrides:[{date:'2027-03-01',closed:true},{date:'2027-03-06',closed:false,start:'09:00',end:'12:00'}]};
 const payload={name:'Calendar Demo',bookable:true,consultationRoom:'Room 1',appointmentServices:['Consultation'],availability};
 const created=await admin.send('/api/employees','POST',payload);assert.equal(created.status,201,JSON.stringify(created.data));assert.deepEqual(created.data.availability.overrides,[availability.overrides[0],{...availability.overrides[1],breakStart:'',breakEnd:''}]);
 for(const overrides of [[{date:'2027-02-30',closed:true}],[{date:'2027-03-01',closed:true},{date:'2027-03-01',closed:false,start:'09:00',end:'10:00'}],[{date:'2027-03-01',closed:false,start:'12:00',end:'09:00'}],[{date:'2027-03-01',closed:'true'}]])assert.equal((await admin.send('/api/employees','POST',{...payload,availability:{...availability,overrides}})).status,400);
 const {overrides,...legacyAvailability}=created.data.availability;const updated=await admin.send('/api/employees/'+created.data.id,'PUT',{...created.data,active:true,availability:legacyAvailability});assert.equal(updated.status,200);assert.deepEqual(updated.data.availability.overrides,overrides);
 await f.stop();await f.start();const reopened=f.client();await reopened.login('admin');assert.deepEqual((await reopened.send('/api/settings')).data.closureDates,closureDates);assert.deepEqual((await reopened.send('/api/employees')).data.find(x=>x.id===created.data.id).availability.overrides,overrides);
 }finally{await f.close();}
});


test('public and staff appointments share slot protection, closure rules and safe idempotency',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const config=(await admin.send('/api/settings')).data;const anonymous=f.client();
 assert.equal((await anonymous.send('/api/public/booking/config')).status,403);
 const future=new Date(Date.now()+7*86400000),date=future.toISOString().slice(0,10),weekday=new Date(date+'T00:00:00Z').getUTCDay();
 const enabled=await admin.send('/api/settings','PUT',{...config,institutionType:'healthcare',publicBookingEnabled:true});assert.equal(enabled.status,200);
 const availability={days:[{weekday,start:'08:00',end:'11:00',breakStart:'09:00',breakEnd:'09:30'}],durationMinutes:30,bufferMinutes:0,capacity:1};
 const provider=await admin.send('/api/employees','POST',{name:'Demo Provider',bookable:true,consultationRoom:'Room 1',appointmentServices:['Consultation'],availability});assert.equal(provider.status,201);
 const query=new URLSearchParams({date,service:'Consultation',hostId:provider.data.id});
 const available=await anonymous.send('/api/public/booking/slots?'+query);assert.equal(available.status,200);assert.equal(available.data.length,5);assert.ok(available.data.every(x=>!('name'in x)&&!('phone'in x)));
 assert.deepEqual(available.data.map(slot=>slot.scheduledFor.slice(11,16)),['06:00','06:30','07:30','08:00','08:30']);
 const yesterday=new Date(Date.now()+2*3600000-86400000).toISOString().slice(0,10);
 const past=await anonymous.send('/api/public/booking/slots?'+new URLSearchParams({date:yesterday,service:'Consultation',hostId:provider.data.id}));
 assert.equal(past.status,400);
 const first=available.data[0],payload={name:'Demo Patient',phone:'0123456789',privacyAccepted:true,hostId:provider.data.id,service:'Consultation',scheduledFor:first.scheduledFor,requestKey:randomUUID()};
 const simultaneous=await Promise.all([anonymous.send('/api/public/booking/create','POST',payload),anonymous.send('/api/public/booking/create','POST',{...payload,requestKey:randomUUID()})]);assert.deepEqual(simultaneous.map(x=>x.status).sort(),[201,409]);
 const winner=simultaneous.find(x=>x.status===201);assert.ok(winner.data.reference);assert.equal(winner.data.name,undefined);
 // Same key is idempotent when it was the successful request.
 const retry=await anonymous.send('/api/public/booking/create','POST',payload);assert.ok([200,409].includes(retry.status));
 const staff=await admin.send('/api/appointments','POST',{name:'Staff Demo',hostId:provider.data.id,purpose:'Consultation',category:'Patient',scheduledFor:first.scheduledFor});assert.equal(staff.status,409);
 const list=await admin.send('/api/appointments?status=all');const created=list.data.find(x=>x.id===winner.data.reference);assert.equal(created.slotManaged,1);assert.equal(created.bookingRequestHash,undefined);
 const peer=await admin.send('/api/employees','POST',{name:'Shared Room Provider',bookable:true,consultationRoom:'room 1',appointmentServices:['Consultation'],availability});assert.equal(peer.status,201);
 const staffInput={name:'Staff Demo',hostId:peer.data.id,purpose:'Consultation',category:'Patient'};
 assert.equal((await admin.send('/api/appointments','POST',{...staffInput,scheduledFor:first.scheduledFor})).status,409);
 const second=available.data[1];
 const occupied=await admin.send('/api/appointments','POST',{...staffInput,scheduledFor:second.scheduledFor});assert.equal(occupied.status,201,JSON.stringify(occupied.data));
 const edit=await admin.send('/api/appointments/'+created.id,'PUT',{...created,version:created.version,scheduledFor:second.scheduledFor,expectedEnd:second.expectedEnd,reason:'Demo reschedule'});
 assert.equal(edit.status,409);
 const after=(await admin.send('/api/appointments?status=all')).data.find(x=>x.id===created.id);
 assert.equal(after.scheduledFor,first.scheduledFor);assert.equal(after.version,created.version);
 assert.equal((await admin.send('/api/appointments/'+occupied.data.id+'/cancel','POST',{version:occupied.data.version,reason:'Demo cancellation'})).status,200);
 const moved=await admin.send('/api/appointments/'+created.id,'PUT',{...created,scheduledFor:second.scheduledFor,expectedEnd:second.expectedEnd,reason:'Verified managed reschedule'});
 assert.equal(moved.status,200,JSON.stringify(moved.data));assert.equal(moved.data.scheduledFor,second.scheduledFor);assert.equal(moved.data.version,created.version+1);
 assert.ok((await admin.send('/api/audit')).data.items.some(e=>e.action==='appointment.updated'&&e.entityId===created.id&&e.details.reason==='Verified managed reschedule'));
 const cancelled=await admin.send('/api/appointments/'+created.id+'/cancel','POST',{version:moved.data.version,reason:'Demo cancellation'});assert.equal(cancelled.status,200);
 assert.equal((await anonymous.send('/api/public/booking/slots?'+query)).data.length,5);
 const settings=(await admin.send('/api/settings')).data;
 assert.equal(settings.appointmentTimeZone,'Africa/Johannesburg');
 assert.equal((await admin.send('/api/settings','PUT',{...settings,appointmentTimeZone:'Europe/London'})).status,400);
 const switched=await admin.send('/api/settings','PUT',{...settings,appointmentTimeZone:'Africa/Nairobi'});assert.equal(switched.status,200);assert.equal(switched.data.appointmentUtcOffsetMinutes,180);
 const config2=await anonymous.send('/api/public/booking/config');assert.equal(config2.data.timezone,'Africa/Nairobi');
 const shifted=await anonymous.send('/api/public/booking/slots?'+query);
 assert.deepEqual(shifted.data.map(slot=>slot.scheduledFor.slice(11,16)),['05:00','05:30','06:30','07:00','07:30']);
 const booked2=await anonymous.send('/api/public/booking/create','POST',{...payload,requestKey:randomUUID(),scheduledFor:shifted.data[0].scheduledFor});assert.equal(booked2.status,201);
 assert.equal((await admin.send('/api/settings','PUT',{...switched.data,appointmentTimeZone:'UTC'})).status,409);
 await f.stop();await f.start();await admin.login('admin');
 assert.equal((await admin.send('/api/settings')).data.appointmentTimeZone,'Africa/Nairobi');
 await account(admin,'visitor-security','security');
 const security=f.client();await security.login('visitor-security');
 assert.equal((await security.send('/api/appointments?status=all')).status,403);
 assert.equal((await security.send('/api/settings','PUT',{...switched.data,appointmentTimeZone:'UTC'})).status,403);
 assert.equal((await admin.send('/api/settings','PUT',{...switched.data,closureDates:[date]})).status,200);
 assert.deepEqual((await anonymous.send('/api/public/booking/slots?'+query)).data,[]);
 }finally{await f.close();}
});


test('medical reception reference and walk-in journeys enforce privacy, queue capacity and checkout',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const config=(await admin.send('/api/settings')).data;
 assert.equal((await admin.send('/api/settings','PUT',{...config,institutionType:'healthcare'})).status,200);
 const host=await employee(admin,'Reception Host');
 const service=await admin.send('/api/queue/services','POST',{name:'Reception',prefix:'RX',active:true,estimatedMinutes:10,maxWaiting:1,priorityEnabled:true});assert.equal(service.status,201,JSON.stringify(service.data));
 const input={name:'Demo Walk In',hostId:host.id,queueServiceId:service.data.id,requestKey:randomUUID(),priority:true,priorityReason:'Staff assistance'};
 const created=await admin.send('/api/appointments/walk-in','POST',input);assert.equal(created.status,201,JSON.stringify(created.data));assert.ok(created.data.queueTicketNumber);
 const repeated=await admin.send('/api/appointments/walk-in','POST',input);assert.equal(repeated.status,200);assert.equal(repeated.data.id,created.data.id);
 const secondService=await admin.send('/api/queue/services','POST',{name:'Assessment',prefix:'AS',active:true,estimatedMinutes:10,maxWaiting:1,priorityEnabled:false});assert.equal(secondService.status,201);
 assert.equal((await admin.send('/api/appointments/walk-in','POST',{...input,queueServiceId:secondService.data.id})).status,409);
 const rejected=await admin.send('/api/appointments/walk-in','POST',{...input,name:'Full Queue',requestKey:randomUUID()});assert.equal(rejected.status,409);
 const journeys=await admin.send('/api/appointments/journeys');assert.equal(journeys.status,200);assert.equal(journeys.data.length,1);assert.equal(journeys.data[0].id,created.data.id);
 assert.equal((await admin.send('/api/visitors/'+created.data.id+'/checkout','POST',{version:created.data.version})).status,409);
 const ticket=(await admin.send('/api/queue/tickets')).data.find(x=>x.ticketNumber===created.data.queueTicketNumber);assert.equal(ticket.priority,10);
 assert.equal((await admin.send('/api/queue/tickets/'+ticket.id+'/cancel','POST',{version:ticket.version})).status,200);
 assert.equal((await admin.send('/api/visitors/'+created.data.id+'/checkout','POST',{version:created.data.version})).status,200);
 const anon=f.client(),queue={serviceId:service.data.id,name:'Public Demo',requestKey:randomUUID(),verificationMethod:'manual'};
 assert.equal((await anon.send('/api/kiosk/tickets','POST',{...queue,priority:true})).status,403);
 assert.equal((await anon.send('/api/kiosk/tickets','POST',{...queue,identification:'demo-id'})).status,400);
 assert.equal((await anon.send('/api/kiosk/biometric/verify','POST',{})).status,403);
 const booking=await admin.send('/api/appointments','POST',{name:'Reference Demo',hostId:host.id,purpose:'Consultation',category:'Patient',scheduledFor:new Date(Date.now()+3600000).toISOString()});assert.equal(booking.status,201);
 assert.equal((await anon.send('/api/appointments/reference','POST',{reference:booking.data.id})).status,401);
 assert.equal((await admin.send('/api/appointments/reference','POST',{reference:booking.data.id})).data.id,booking.data.id);
 }finally{await f.close();}
});

test('healthcare kiosk securely checks an appointment into its queue',async()=>{
 const f=await fixture();try{
  const admin=f.client(),kiosk=f.client();await admin.setup();const host=await employee(admin);
  const current=(await admin.send('/api/settings')).data;await admin.send('/api/settings','PUT',{...current,institutionType:'healthcare',categories:[...new Set([...current.categories,'Patient'])]});
  const service=await admin.send('/api/queue/services','POST',{name:'Reception',description:'Arrivals',prefix:'RX',active:true,acceptingTickets:true,maxWaiting:5,slaMinutes:15,estimatedMinutes:5,priorityEnabled:false});
  const booking=await admin.send('/api/appointments','POST',{name:'Private Kiosk Patient',phone:'0821234567',hostId:host.id,purpose:'Appointment',category:'Patient',scheduledFor:new Date(Date.now()+30*60000).toISOString()});
  const payload={reference:booking.data.id,phoneLast4:'4567',queueServiceId:service.data.id,requestKey:randomUUID(),trackingToken:randomUUID()};
  assert.equal((await kiosk.send('/api/kiosk/appointments/arrive','POST',{...payload,phoneLast4:'0000'})).status,404);
  const late=await admin.send('/api/appointments','POST',{name:'Fictional Expired Arrival',phone:'0821234567',hostId:host.id,purpose:'Appointment',category:'Patient',scheduledFor:new Date(Date.now()-3*3600000).toISOString()});assert.equal(late.status,201);
  assert.equal((await kiosk.send('/api/kiosk/appointments/arrive','POST',{...payload,reference:late.data.id})).status,409);
  const arrived=await kiosk.send('/api/kiosk/appointments/arrive','POST',payload);assert.equal(arrived.status,201);assert.equal(arrived.data.ticketNumber,'RX-001');assert.equal(arrived.data.name,undefined);assert.equal(arrived.data.phone,undefined);assert.ok(arrived.data.trackingToken);
  const tracked=await kiosk.send(`/api/kiosk/tickets/${arrived.data.id}/status?token=${arrived.data.trackingToken}`);assert.equal(tracked.status,200);
  assert.equal((await kiosk.send('/api/kiosk/appointments/arrive','POST',{...payload,requestKey:randomUUID(),trackingToken:randomUUID()})).status,409);
  const stored=(await admin.send('/api/appointments?status=arrived')).data.find(item=>item.id===booking.data.id);assert.ok(stored.visitorId);
  const events=(await admin.send('/api/audit')).data.items;assert.ok(events.some(event=>event.action==='appointment.kiosk_arrived'&&event.entityId===booking.data.id));
 }finally{await f.close();}
});


test('generic institution booking shares resource capacity and uses private time-limited confirmations',async()=>{
 const f=await fixture();try{
 const admin=f.client(),anon=f.client();await admin.setup();const defaults=(await admin.send('/api/settings')).data;
 assert.equal((await anon.send('/api/public/booking/config')).status,403);
 const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10),weekday=new Date(date+'T00:00:00Z').getUTCDay();
 const resource=await admin.send('/api/employees','POST',{name:'Fictional Desk Resource',bookable:true,consultationRoom:'Room 2',appointmentServices:['Document appointment'],availability:{days:[{weekday,start:'08:00',end:'12:00'}],durationMinutes:30,bufferMinutes:0,capacity:1}});assert.equal(resource.status,201,JSON.stringify(resource.data));
 const query=new URLSearchParams({date,service:'Document appointment',hostId:resource.data.id});
 for(const institutionType of ['banking','government','corporate','education','other']){
   const changed=await admin.send('/api/settings','PUT',{...defaults,institutionType,publicBookingEnabled:true,categories:['Guest','Patient']});assert.equal(changed.status,200);
   const config=await anon.send('/api/public/booking/config');assert.equal(config.data.institutionType,institutionType);
 }
 const slots=await anon.send('/api/public/booking/slots?'+query);assert.equal(slots.status,200);assert.ok(slots.data.length);
 const slot=slots.data[0],requestKey=randomUUID(),body={name:'Fictional General Client',phone:'0100000000',privacyAccepted:true,service:'Document appointment',hostId:resource.data.id,scheduledFor:slot.scheduledFor,requestKey};
 const made=await anon.send('/api/public/booking/create','POST',body);assert.equal(made.status,201,JSON.stringify(made.data));assert.equal(made.data.name,undefined);
 const repeat=await anon.send('/api/public/booking/create','POST',body);assert.equal(repeat.status,200);assert.equal(repeat.data.reference,made.data.reference);
 assert.equal((await anon.send('/api/public/booking/create','POST',{...body,name:'Other Fictional Client'})).status,409);
 const lookup={reference:made.data.reference,requestKey};
 assert.equal((await anon.send('/api/public/booking/lookup','POST',{...lookup,requestKey:randomUUID()})).status,404);
 const confirmation=await anon.send('/api/public/booking/lookup','POST',lookup);assert.equal(confirmation.status,200);assert.equal(confirmation.data.phone,undefined);
 const staff=await admin.send('/api/appointments','POST',{name:'Fictional Staff Client',hostId:resource.data.id,purpose:'Document appointment',category:'Guest',scheduledFor:slot.scheduledFor});assert.equal(staff.status,409,JSON.stringify(staff.data));
 const expected=(await admin.send('/api/appointments?status=expected')).data;assert.equal(expected.length,1);assert.equal(expected[0].category,'Guest');
 const db=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));try{db.prepare('UPDATE appointments SET createdAt=? WHERE id=?').run(new Date(Date.now()-31*60000).toISOString(),made.data.reference);}finally{db.close();}
 assert.equal((await anon.send('/api/public/booking/lookup','POST',lookup)).status,404);
 assert.equal((await anon.send('/api/public/booking/create','POST',body)).status,409);
 assert.equal((await admin.send('/api/appointments?status=expected')).data.length,1);
 }finally{await f.close();}
});

test('deployment capability caps block disabled features without changing saved workspace preferences',async()=>{
 const f=await fixture(undefined,{WORKSPACE_ENTITLEMENTS:'appointments'});
 try{
 const admin=f.client(),anon=f.client();await admin.setup();
 const prefs=(await admin.send('/api/settings')).data;assert.equal(prefs.visitorsEnabled,true);assert.equal(prefs.queueEnabled,true);
 assert.deepEqual(prefs.workspaceEntitlements,['appointments']);
 const session=(await admin.send('/api/auth/session')).data.settings;
 assert.equal(session.visitorsEnabled,false);assert.equal(session.queueEnabled,false);assert.equal(session.appointmentsEnabled,true);
 assert.equal((await admin.send('/api/visitors')).status,403);
 assert.equal((await admin.send('/api/queue/services')).status,403);
 assert.equal((await anon.send('/api/kiosk/config')).status,403);
 assert.equal((await admin.send('/api/appointments')).status,200);
 assert.equal((await admin.send('/api/settings','PUT',{...prefs,publicBookingEnabled:true})).status,403);
 const updated=await admin.send('/api/settings','PUT',{...prefs,welcomeText:'Fictional limited workspace',workspaceEntitlements:['visitors','queues']});
 assert.equal(updated.status,200);assert.deepEqual(updated.data.workspaceEntitlements,['appointments']);assert.equal(updated.data.visitorsEnabled,false);
 const unchanged=(await admin.send('/api/settings')).data;assert.equal(unchanged.visitorsEnabled,true);assert.equal(unchanged.welcomeText,'Fictional limited workspace');
 }finally{await f.close();}
});

test('patient retention pilot requires opt-in and scrubs only eligible records while preserving a shared active profile',async()=>{
 const f=await fixture(undefined,{PATIENT_RETENTION_PILOT_ENABLED:'1'}),disabled=await fixture(undefined,{PATIENT_RETENTION_PILOT_ENABLED:''});
 try{
 const admin=f.client(),off=disabled.client();await admin.setup();await off.setup();
 const request={confirm:true,scope:'patient-appointments'};
 assert.equal((await off.send('/api/retention/appointments/run','POST',request)).status,403);
 assert.equal((await f.client().send('/api/retention/appointments/run','POST',request)).status,401);
 assert.equal((await admin.send('/api/retention/appointments/run','POST',{confirm:true})).status,400);
 const settings=(await admin.send('/api/settings')).data;
 assert.equal((await admin.send('/api/settings','PUT',{...settings,institutionType:'healthcare',retentionDays:30})).status,200);
 const host=await employee(admin,'Fictional Intake Host'),contact={name:'Fictional Patient Retention',email:'retention@example.test',phone:'0100000000',hostId:host.id,category:'Patient',purpose:'Consultation'};
 const at=(days)=>new Date(Date.now()+days*86400000).toISOString();
 const book=async(days)=>{const result=await admin.send('/api/appointments','POST',{...contact,scheduledFor:at(days),notes:'Fictional note'});assert.equal(result.status,201,JSON.stringify(result.data));return result.data;};
 const old=await book(-45),active=await book(7),recent=await book(-1);assert.equal(old.profileId,active.profileId);
 const visitorRecord=await visitor(admin,host.id,{...contact});
 const db=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));
 try{
   db.prepare("UPDATE appointments SET status='cancelled',updatedAt=? WHERE id=?").run(at(-44),old.id);
   db.prepare("UPDATE appointments SET status='cancelled',updatedAt=? WHERE id=?").run(at(-1),recent.id);
   db.prepare('UPDATE visitors SET checkedIn=?,checkedOut=? WHERE id=?').run(at(-45),at(-44),visitorRecord.id);
   const preview=await admin.send('/api/retention/preview');assert.equal(preview.data.appointmentReviewCount,1);assert.equal(preview.data.patientRetentionPilotEnabled,true);
   assert.equal((await admin.send('/api/retention/run','POST',{confirm:true})).status,200);
   const lookup=()=>db.prepare('SELECT name,email FROM visitor_profiles WHERE id=?').get(active.profileId);
   assert.equal(lookup().email,contact.email);
   const applied=await admin.send('/api/retention/appointments/run','POST',request);assert.equal(applied.status,200,JSON.stringify(applied.data));assert.equal(applied.data.anonymized,1);
   const rows=db.prepare('SELECT * FROM appointments ORDER BY scheduledFor').all(),archived=rows.find(row=>row.id===old.id);assert.ok(archived.anonymizedAt);assert.equal(archived.name,'Anonymised appointment');assert.equal(archived.notes,'');assert.equal(archived.phone,'');assert.equal(archived.profileId,null);
   for(const id of [active.id,recent.id])assert.equal(rows.find(row=>row.id===id).email,contact.email);
   assert.equal(lookup().email,contact.email);
   assert.equal((await admin.send('/api/retention/appointments/run','POST',request)).data.anonymized,0);
   const audit=(await admin.send('/api/audit')).data.items;assert.ok(audit.some(row=>row.action==='retention.appointments_applied'));assert.doesNotMatch(JSON.stringify(audit.filter(row=>row.action==='retention.appointments_applied')),/retention@example.test|Fictional Patient Retention/);
 }finally{db.close();}
 }finally{await disabled.close();await f.close();}
});

test('independent disposable workspaces keep sessions, visitors and exported reports separate',async()=>{
 const a=await fixture(),b=await fixture();try{
 const adminA=a.client(),adminB=b.client();await adminA.setup();await adminB.setup();
 const hostA=await employee(adminA,'Fictional Site A Staff'),hostB=await employee(adminB,'Fictional Site B Staff');
 const loginA=await adminA.send('/api/auth/login','POST',{username:'admin',password});assert.equal(loginA.status,200);
 const cookie=loginA.headers.get('set-cookie').split(';')[0];assert.equal((await b.client().send('/api/visitors','GET',undefined,{Cookie:cookie})).status,401);
 const pulses=await Promise.all(Array.from({length:16},(_,i)=>(i%2?a:b).client().send('/api/health')));assert.ok(pulses.every(p=>p.status===200&&p.data.status==='ok'));
 const visitA=await visitor(adminA,hostA.id,{name:'Fictional Site A Visitor'});await visitor(adminB,hostB.id,{name:'Fictional Site B Visitor'});
 assert.equal((await adminB.send('/api/visitors/'+visitA.id)).status,404);
 const listA=(await adminA.send('/api/visitors')).data, listB=(await adminB.send('/api/visitors')).data;
 assert.deepEqual(listA.items.map(x=>x.name),['Fictional Site A Visitor']);
 assert.deepEqual(listB.items.map(x=>x.name),['Fictional Site B Visitor']);
 const exported=await adminB.send('/api/visitors/export');assert.equal(exported.status,200);assert.doesNotMatch(exported.data.toString('utf8'),/Fictional Site A Visitor/);
 }finally{await b.close();await a.close();}
});

test('practitioner-only host permission denies corporate workspace APIs without changing regular hosts',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const config=(await admin.send('/api/settings')).data;assert.equal((await admin.send('/api/settings','PUT',{...config,institutionType:'healthcare'})).status,200);
 const regular=await employee(admin,'Regular Host'),clinical=(await admin.send('/api/employees','POST',{name:'Fictional Practitioner',bookable:true,consultationRoom:'Room 1',appointmentServices:['Consultation']})).data;
 const make=(username,role,employeeId)=>admin.send('/api/users','POST',{name:username,username,role,employeeId,clinicalOnly:true,password});
 assert.equal((await make('invalid.regular','host',regular.id)).status,400);
 assert.equal((await make('invalid.staff','receptionist',clinical.id)).status,400);
 const created=await make('practitioner.only','host',clinical.id);assert.equal(created.status,201,JSON.stringify(created.data));assert.equal(created.data.clinicalOnly,true);
 await account(admin,'regular.host','host',regular.id);
 const normal=f.client(),limited=f.client();await normal.login('regular.host');assert.equal((await normal.send('/api/employees')).status,200);
 const signedIn=await limited.login('practitioner.only');assert.equal(signedIn.user.clinicalOnly,true);
 for(const route of ['/api/employees','/api/appointments','/api/visitors','/api/operations/readiness','/api/queue/tickets'])assert.equal((await limited.send(route)).status,403,route);
 assert.equal((await limited.send('/api/appointments/dashboard')).status,200);
 assert.equal((await limited.send('/api/appointments/journey-history?id='+randomUUID())).status,404);
 const legacy={...created.data,name:'Updated practitioner'};delete legacy.clinicalOnly;
 const updated=await admin.send('/api/users/'+created.data.id,'PUT',legacy);assert.equal(updated.status,200);assert.equal(updated.data.clinicalOnly,true);
 assert.equal((await limited.send('/api/appointments/dashboard')).status,401);
 await limited.login('practitioner.only');assert.equal((await limited.send('/api/employees')).status,403);
 }finally{await f.close();}
});

test('optional ancillary queues transfer only the operational ticket',async()=>{
 const f=await fixture();try{
 const admin=f.client(),anon=f.client();await admin.setup();const settings=(await admin.send('/api/settings')).data;
 assert.equal((await admin.send('/api/settings','PUT',{...settings,institutionType:'healthcare'})).status,200);
 const host=await employee(admin,'Fictional Reception');
 const stages=[];
 for(const [name,prefix,desk] of [['Reception','RCP','Desk 1'],['Pharmacy','PHA','Desk 2'],['Laboratory','LAB','Room 3'],['Payments','PAY','Counter 4']]){
   const made=await admin.send('/api/queue/services','POST',{name,prefix,active:true,priorityEnabled:false,maxWaiting:2,estimatedMinutes:5});assert.equal(made.status,201);stages.push({...made.data,desk});
 }
 const visit=await admin.send('/api/appointments/walk-in','POST',{name:'Fictional Ancillary Visitor',hostId:host.id,queueServiceId:stages[0].id,requestKey:randomUUID()});assert.equal(visit.status,201);
 let original;
 for(let i=0;i<stages.length;i++){
   const stage=stages[i],called=await admin.send('/api/queue/next','POST',{serviceId:stage.id,desk:stage.desk});assert.equal(called.status,200);original??=called.data.id;assert.equal(called.data.id,original);
   const display=(await anon.send('/api/kiosk/display')).data;assert.ok(display.find(x=>x.ticketNumber===called.data.ticketNumber&&x.desk===stage.desk));assert.doesNotMatch(JSON.stringify(display),/Fictional|Pharmacy|Laboratory|Payments/);
   const started=await admin.send('/api/queue/tickets/'+original+'/start','POST',{version:called.data.version});assert.equal(started.status,200);
   const destination=stages[i+1];
   const next=await admin.send('/api/queue/tickets/'+original+(destination?'/transfer':'/complete'),'POST',{version:started.data.version,...(destination?{serviceId:destination.id}:{})});
   assert.equal(next.status,200);assert.equal(next.data.id,original);
 }
 assert.equal((await admin.send('/api/visitors/'+visit.data.id+'/checkout','POST',{version:visit.data.version})).status,200);
 const history=(await admin.send('/api/appointments/journey-history?id='+visit.data.id)).data;assert.equal(history.filter(e=>e.action==='queue.transfer').length,3);
 }finally{await f.close();}
});

test('administrator-only operational readiness and anonymous booking rate limits',async()=>{
 const f=await fixture();try{
 const admin=f.client(),anon=f.client();await admin.setup();
 await account(admin,'readiness.reception','receptionist');const employee=f.client();await employee.login('readiness.reception');
 assert.equal((await anon.send('/api/operations/readiness')).status,401);
 assert.equal((await employee.send('/api/operations/readiness')).status,403);
 const status=await admin.send('/api/operations/readiness');assert.equal(status.status,200);assert.equal(status.headers.get('cache-control'),'no-store');
 assert.match(status.headers.get('permissions-policy'),/camera=\(self\)/);
 assert.equal(status.data.productionReady,false);assert.deepEqual(status.data.outbox,{pending:0,failed:0});
 assert.equal(status.data.checks.notificationProviderConfigured,false);
 assert.ok(!JSON.stringify(status.data).includes(f.dir));
 const settings=(await admin.send('/api/settings')).data;
 assert.equal((await admin.send('/api/settings','PUT',{...settings,institutionType:'healthcare',publicBookingEnabled:true})).status,200);
 for(let i=0;i<12;i++)assert.equal((await anon.send('/api/public/booking/create','POST',{phone:'Fictional-only'})).status,400);
 const denied=await anon.send('/api/public/booking/create','POST',{phone:'Fictional-only'});
 assert.equal(denied.status,429);assert.ok(Number(denied.headers.get('retry-after'))>0);assert.doesNotMatch(JSON.stringify(denied.data),/Fictional-only/);
 }finally{await f.close();}
});

test('scheduled queue intake guards administrative changes and public joins',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const kiosk=f.client();
 const time=minutes=>new Date(Date.now()+minutes*60000).toISOString().slice(11,16);
 const initial=(await admin.send('/api/settings')).data;assert.equal((await admin.send('/api/settings','PUT',{...initial,appointmentTimeZone:'UTC'})).status,200);
 const common={name:'Scheduled reception',prefix:'SR',active:true,estimatedMinutes:10,maxWaiting:5,priorityEnabled:false};
 assert.equal((await admin.send('/api/queue/services','POST',{...common,opensAt:'22:00'})).status,400);
 const created=await admin.send('/api/queue/services','POST',{...common,opensAt:time(10),closesAt:time(20)});assert.equal(created.status,201,JSON.stringify(created.data));
 const payload={name:'Fictional Off-Hours Visit',serviceId:created.data.id,requestKey:randomUUID(),trackingToken:randomUUID()};
 assert.equal((await kiosk.send('/api/kiosk/config')).data.services.find(q=>q.id===created.data.id).acceptingTickets,0);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',payload)).status,409);
 const updated=await admin.send('/api/queue/services/'+created.data.id,'PUT',{...common,version:created.data.version,opensAt:time(-10),closesAt:time(10)});assert.equal(updated.status,200);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',payload)).status,201);
 const preview=await admin.send('/api/retention/preview');assert.equal(preview.data.appointmentReviewCount,0);
 assert.equal((await kiosk.send('/api/retention/preview')).status,401);
 }finally{await f.close();}
});

test('healthcare kiosk routes walk-ins to one linked private ticket and fails closed on mismatched queues',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const config=(await admin.send('/api/settings')).data,host=await employee(admin,'Intake Host');
 const queue=(name,prefix)=>admin.send('/api/queue/services','POST',{name,prefix,active:true,estimatedMinutes:10,maxWaiting:1,priorityEnabled:true});
 const walk=await queue('Walk-in Reception','WI'),arrivals=await queue('Booked Reception','BR');assert.equal(walk.status,201);assert.equal(arrivals.status,201);
 assert.equal((await admin.send('/api/settings','PUT',{...config,institutionType:'healthcare',kioskWalkInHostId:host.id})).status,400);
 assert.equal((await admin.send('/api/settings','PUT',{...config,institutionType:'healthcare',kioskWalkInHostId:host.id,kioskWalkInQueueId:walk.data.id,kioskAppointmentQueueId:arrivals.data.id})).status,200);
 const kiosk=f.client(),payload={name:'Fictional Kiosk Walk-In',serviceId:walk.data.id,requestKey:randomUUID(),trackingToken:randomUUID()};
 const settings=await kiosk.send('/api/kiosk/config');assert.equal(settings.data.kioskWalkInQueueId,walk.data.id);assert.equal(settings.data.kioskAppointmentQueueId,arrivals.data.id);assert.equal(settings.data.kioskWalkInHostId,undefined);
 assert.equal((await kiosk.send('/api/kiosk/appointments/arrive','POST',{reference:randomUUID(),phoneLast4:'0000',queueServiceId:walk.data.id,requestKey:randomUUID(),trackingToken:randomUUID()})).status,400);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{...payload,serviceId:arrivals.data.id})).status,400);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{...payload,priority:true})).status,403);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{...payload,identification:'demo-only'})).status,400);
 const first=await kiosk.send('/api/kiosk/tickets','POST',payload);assert.equal(first.status,201,JSON.stringify(first.data));assert.equal(first.data.ticketNumber,'WI-001');assert.equal(first.data.name,undefined);assert.ok(first.data.trackingToken);
 const retry=await kiosk.send('/api/kiosk/tickets','POST',payload);assert.equal(retry.status,200);assert.equal(retry.data.id,first.data.id);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{...payload,name:'Fictional Second',requestKey:randomUUID()})).status,409);
 assert.equal((await kiosk.send('/api/kiosk/tickets','POST',{...payload,trackingToken:randomUUID()})).status,409);
 const current=(await admin.send('/api/appointments/journeys')).data;assert.equal(current.length,1);assert.equal(current[0].ticketId,first.data.id);
 const storage=new DatabaseSync(path.join(f.dir,'visitors.sqlite'));try{const persisted=storage.prepare('SELECT profileId,phone,email FROM visitors WHERE id=?').get(current[0].id);assert.equal(persisted.profileId,null);assert.equal(persisted.phone,'');assert.equal(persisted.email,'');}finally{storage.close();}
 assert.equal((await admin.send('/api/visitors/'+current[0].id+'/checkout','POST',{version:current[0].version})).status,409);
 }finally{await f.close();}
});

test('medical dashboard scopes practitioners, preserves journey history and hides public service descriptions',async()=>{
 const f=await fixture();try{
 const admin=f.client();await admin.setup();const initial=(await admin.send('/api/settings')).data;assert.equal((await admin.send('/api/settings','PUT',{...initial,institutionType:'healthcare'})).status,200);
 const provider=await admin.send('/api/employees','POST',{name:'Demo Practitioner',bookable:true,consultationRoom:'Room 1',appointmentServices:['Consultation','Follow-up']});assert.equal(provider.status,201);
 const other=await employee(admin,'Other Provider');await account(admin,'doctor','host',provider.data.id);const host=f.client();await host.login('doctor');
 const service=await admin.send('/api/queue/services','POST',{name:'Consultation',prefix:'CON',active:true,estimatedMinutes:10,priorityEnabled:false});assert.equal(service.status,201);
 const followUp=await admin.send('/api/queue/services','POST',{name:'Follow-up',prefix:'FUP',active:true,estimatedMinutes:10,priorityEnabled:false});assert.equal(followUp.status,201);
 const walk=async(name,hostId)=>admin.send('/api/appointments/walk-in','POST',{name,hostId,queueServiceId:service.data.id,requestKey:randomUUID()});
 const own=await walk('Assigned Demo',provider.data.id),unassigned=await walk('Other Demo',other.id);assert.equal(own.status,201);assert.equal(unassigned.status,201);
 const all=(await admin.send('/api/appointments/dashboard')).data;assert.equal(all.stats.walkIns,2);const mine=(await host.send('/api/appointments/dashboard')).data;assert.equal(mine.stats.walkIns,1);assert.equal(mine.journeys[0].name,'Assigned Demo');assert.equal(mine.services.length,0);
 const otherTicket=all.journeys.find(j=>j.id===unassigned.data.id);assert.equal((await host.send('/api/appointments/practitioner-action','POST',{ticketId:otherTicket.ticketId,version:otherTicket.ticketVersion,action:'call'})).status,404);
 assert.equal((await host.send('/api/appointments/journey-history?id='+unassigned.data.id)).status,404);
 const ticket=mine.journeys[0];const called=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:ticket.ticketVersion,action:'call'});assert.equal(called.status,200,JSON.stringify(called.data));
 const recalled=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:called.data.version,action:'recall'});assert.equal(recalled.status,200);
 const display=(await f.client().send('/api/kiosk/display')).data;assert.equal(display[0].service,'');assert.equal(display[0].name,undefined);
 assert.ok(mine.transferServices.some(q=>q.id===followUp.data.id));
 const started=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:recalled.data.version,action:'start'});assert.equal(started.status,200);
 assert.equal((await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:started.data.version,action:'transfer',serviceId:service.data.id})).status,403);
 const moved=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:started.data.version,action:'transfer',serviceId:followUp.data.id});assert.equal(moved.status,200,JSON.stringify(moved.data));assert.equal(moved.data.status,'waiting');assert.equal(moved.data.assignedUserId,null);
 const calledAgain=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:moved.data.version,action:'call'});assert.equal(calledAgain.status,200);
 const resumed=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:calledAgain.data.version,action:'start'});assert.equal(resumed.status,200);
 const completed=await host.send('/api/appointments/practitioner-action','POST',{ticketId:ticket.ticketId,version:resumed.data.version,action:'complete'});assert.equal(completed.status,200);
 const checkedOut=await admin.send('/api/visitors/'+own.data.id+'/checkout','POST',{version:own.data.version});assert.equal(checkedOut.status,200);
 const noShow=await admin.send('/api/queue/next','POST',{serviceId:service.data.id,desk:'Private Patient Name'});assert.equal(noShow.status,200);
 const neutral=(await f.client().send('/api/kiosk/display')).data;assert.ok(neutral.some(item=>item.ticketNumber===noShow.data.ticketNumber&&item.desk==='Reception'&&!item.service));assert.doesNotMatch(JSON.stringify(neutral),/Private Patient Name|Other Demo|Consultation/);
 assert.equal((await admin.send('/api/queue/tickets/'+noShow.data.id+'/no-show','POST',{version:noShow.data.version})).status,200);
 const summary=(await admin.send('/api/appointments/dashboard')).data;
 assert.equal(summary.stats.abandoned,1);assert.equal(summary.stats.abandonmentRate,50);assert.equal(summary.stats.onSite,1);
 assert.ok(summary.stats.averageWaitMinutes!==null&&summary.stats.averageServiceMinutes!==null);
 const history=(await host.send('/api/appointments/journey-history?id='+own.data.id)).data;
 assert.deepEqual(history.map(x=>x.action),['visitor.checked_in','queue.joined','queue.call','queue.recall','queue.start','queue.transfer','queue.call','queue.start','queue.complete','visitor.checked_out']);assert.equal((await f.client().send('/api/appointments/dashboard')).status,401);
 }finally{await f.close();}
});
