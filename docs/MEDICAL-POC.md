# LunaMay Flow medical centre demonstration

**Fictional data only. Do not use real patients or clinical records.**

## Setup
Requires Node.js 24.13+. Install dependencies and build:
```sh
npm ci --prefix client
npm --prefix client run build
```
Set two distinct strong passwords in the local shell as DEMO_ADMIN_PASSWORD and DEMO_HOST_PASSWORD (12 characters minimum). Run `npm run demo:seed`. The utility creates a fresh unique directory beneath data/medical-demo-runs, never modifies an existing database, and prints the directory and expected booking reference. Use your configured passwords for demo.admin and demo.practitioner. Do not commit passwords.

Set DATA_DIR to the printed path, ensure external queue notification and biometric providers are disabled, and run `npm run serve`. Open http://localhost:3000. Re-run the seed to obtain a fresh isolated demo; there is no destructive reset endpoint.

## Upgrading an existing demo

Back up the existing workspace first. Old settings without module flags keep corporate behaviour: Visitors, Appointments and Queue are enabled by default. Explicit switches and institution type persist across restarts; an older settings client that omits flags does not turn those modules back on. Disable modules only after resolving active bookings or tickets. The appointment timezone defaults to Africa/Johannesburg. Settings also supports Lagos, Nairobi, Mauritius and UTC. These are fixed-offset scheduling zones; daylight-saving regions are not supported. Existing appointment timestamps remain in UTC. Resolve future managed bookings first because changing the zone alters the local calendar and calculation for newly available slots.

## Walkthrough
1. Open Settings: inspect healthcare mode, branding, public demo booking and configured calendar.
2. Open /book: select a service, practitioner, date and time. Enter fictional details and acknowledge privacy. Save reference.
3. Reception: use the daily calendar to preview the filtered schedule and switch back to the appointment list to edit or check in. Select Reception queue, locate the reference, confirm identity in person and check in. If outside the arrival window record a fictional demonstration reason.
4. Register a fictional walk-in in Appointments.
5. Call and start the reception ticket, then transfer to Assessment. Call, start and transfer to Consultation.
6. Sign in as demo.practitioner. Open My consultations; call next, start and complete the assigned ticket.
7. Reception: check out the completed patient. Review journey history, dashboard and anonymous aggregate CSV.
8. Show /queue-display: ticket numbers and desk only. Use /kiosk for either manual walk-in queue entry or appointment check-in with the booking reference and last four digits of the fictional mobile number. Use a booking QR or type the reference if the camera is unavailable. Kiosk appointment arrival requires the booking to be within its arrival window; use the reasoned staff override for a scheduled demo outside that window. Use neutral destination labels such as Desk 2 or Room A; other free text appears as Reception on the public display. Settings supports a small PNG institution logo and neutral desk label. Each queue can also define daily or overnight intake hours in the institution timezone; outside hours, the kiosk stops accepting new arrivals and reception can still finish already-open tickets. The voice toggle is keyboard-operable; public calls also update a screen-reader status. Keep the tracking link private. Estimated waits can change when staff prioritise urgent cases.

The seed leaves one future booking, a walk-in waiting and a completed patient journey. Queue service names must match practitioner service labels. The emergency workflow is human-controlled, not an automated clinical decision.

## Quick-start and feedback recording

- Reception: find the reference, verify identity in person, choose the correct queue, then tell the visitor their ticket number. Use Reception → Assessment → Consultation; check out only after the ticket is closed.
- Practitioner: use My consultations, call the next assigned ticket, start and complete it. Use Transfer only for another service assigned to your account; the ticket is returned to that service’s waiting queue. For other destinations contact reception. Do not enter clinical notes.
- Record the scenario, expected/actual outcome, PASS/FAIL, defect or question, owner and agreed follow-up. Keep feedback fictional and confirm workflow and fallback with the medical centre before considering real use.

## Kiosk handover and failure rehearsal

1. In Settings → Healthcare kiosk routing, set a walk-in reception host and active queue together. Set an appointment arrival queue separately. Never point either lane at a production service during the rehearsal.
2. Join as a fictional walk-in. Reception must see one linked visit and ticket. Retry the same request and verify it does not add occupancy. Pause the configured queue and verify the kiosk directs people to reception without silently switching lanes.
3. Check in a fictional booked arrival using the reference and last four mobile digits. Verify the receipt and waiting-room display carry no patient name or contact details. If starting the wrong workflow, return to the kiosk menu before entering data.
4. From My consultations, attempt a transfer first to a service not assigned to the account, then to an assigned service. The first must fail without moving the ticket; the second must leave one waiting ticket.
5. If the kiosk or queue is unavailable, reception manages arrivals directly with the centre’s approved manual procedure. Do not collect medical details or place an urgent case into a routine automated queue. Reconcile the manual counts and open tickets once service is restored. This procedure still requires the centre’s approval.

## Isolated recovery and approval rehearsal

- Run `npm run demo:verify` to repeat the local health and medical backup/restore smoke test. It uses a fresh disposable directory and never opens a configured database. It checks record counts, cleared restored sessions and SQLite integrity, then boots the restored loopback API and confirms fresh login, role gating and matching operational dashboard totals. Export a backup, validate and restore it into a new disposable directory with the existing restore command, start the API on loopback, and sign in again. Verify that the original directory is unchanged, sessions did not carry over, and the sample appointment and ticket totals match. Record duration, defects and recovery owner.
- Do not turn on real notifications or publish the demo as part of recovery testing. If the restore or authentication check fails, leave the original directory untouched and escalate to the nominated operator. Load/failover, provider and live HTTPS acceptance are separate.
- Before enabling patient use, require the institution owner and technical operator to sign off on role training, data/backup handling, manual fallback, deployment settings, recovery ownership and rollback criteria. A passing rehearsal is not approval.

## Acceptance checklist
- Verify slot conflicts, cancellation, queue pause/full rollback and duplicate arrivals.
- Verify practitioner access restrictions, privacy of TV and public tracking, and aggregate reports.
- Demonstrate staff-controlled priority, manual fallback and emergency routing.
- Review reception PC/tablet usability, languages and accessibility.
- Confirm retention, consent, contact verification, notifications and responsibility with the institution.
- Record acceptance, defects and owners; do not enable real patient processing before approval.

## Local readiness and incident checklist

- Verify `GET /api/health` responds locally. For a signed-in administrator, `GET /api/operations/readiness` gives aggregate signals only: secure-cookie configuration, backup and retention age, route configuration, and pending/failed notification counts. It deliberately never returns “production ready.” No request body, credentials, mobile number, booking reference or filesystem path belongs in support evidence.
- In the fictional browser rehearsal use only the keyboard to choose a slot, acknowledge privacy, confirm, and locate the focused confirmation title. Enter a fictional reference and last four at the kiosk; switch modes and verify both values are blank on return. Confirm the three existing languages with local reviewers, recording corrections separately; do not publish unreviewed Tshivenda medical wording.
- If a check is red, stop the demo, direct arrivals to authorised reception and record the timestamp, failed check and owner. Verify the latest disposable restore before resuming. If a privacy incident is suspected, preserve only necessary logs in restricted storage and escalate to the organisation’s privacy owner. Do not include visitor details in issue titles or public screenshots.
- For a later authorised HTTPS environment, verify the cookie has Secure, HttpOnly and SameSite=Strict; validate role revocation and review camera permissions. No admin status response grants a TLS, storage encryption, legal or clinical sign-off.

## Optional generic scheduling and ancillary destinations

- For a fictional banking, government, corporate, education, or other service scenario, choose the institution type, enable appointments, create a bookable staff member or resource with service hours and capacity, then explicitly enable public demo booking. Staff and public bookings share conflict protection. Healthcare kiosk and clinical features stay healthcare-only.
- The public form can recheck a confirmation for 30 minutes using its original in-memory request key; the visible reference alone cannot open a booking. After expiry or leaving the page, use authorised reception instead. Limiters protect the app locally; any hosted gateway still needs a separate abuse review.
- Pharmacy, laboratory and payment desks can be configured as optional queue destinations. Use neutral desk/room labels on the public display. Transfer tickets only; this is not a prescription, lab-result, payment-processing, clinical or accounting system.

## Optional appointment mobile updates

Disabled by default. Only in an authorised test environment, configure the isolated SMS adapter and a private `APPOINTMENT_VERIFICATION_KEY` (32 random bytes, base64). Never commit the key or provider credentials. Explicit opt-in and a successful 10-minute code challenge are required before an appointment update is queued. Verification codes are not stored in plaintext by the app. Changing the phone removes consent and verification. Future reminders are due 24 hours before the appointment when possible, and a pending old reminder is replaced on reschedule or cleared on cancellation. Do not send test traffic to real numbers as part of the local demo; the automated regression uses a loopback fake provider.

## Practitioner-only access

A workspace administrator can opt in for an account with the existing Host role and an active bookable employee. The account opens My consultations only and cannot access corporate visitor registers, the directory, queue administration or other workspace APIs. Existing Host accounts are unchanged unless you set the option; saving an account revokes its current sessions. This is role scoping inside one workspace, not tenant or site isolation.

## Controlled retention rehearsal

Patient appointment anonymisation is off by default and is never part of the automated visitor-retention job. For a disposable fictional pilot only, set `PATIENT_RETENTION_PILOT_ENABLED=1` and use Settings → Safety and privacy → Anonymise eligible patient appointments. An administrator must explicitly confirm appointment scope. Verify eligibility in the preview first; future bookings, recently closed appointments and arrived patients without completed checkout are excluded. The app keeps counts and workflow dates but removes direct identifiers, private notes, receipt tokens, pending messages and contact-verification records. A shared profile stays readable when another eligible active record still uses it. Confirm backup expiry, preservation requirements and correction/access policy with the owner before any real use.

## Optional capability caps

A deployment operator may set `WORKSPACE_ENTITLEMENTS` to an allowlist of `visitors`, `appointments`, `queues`, and `public-booking` (comma separated), or `none`; leaving it unset preserves existing module behaviour. Public booking requires appointments. The server intersects that list with workspace preferences, the UI shows available capabilities, and a less restrictive ceiling can later restore still-saved preferences. No billing, checkout, pricing, automatic onboarding or commercial plan selection is configured.

## Workspace boundary

Use separate disposable data directories and processes for separate fictional institutions. The automated regression verifies that each workspace lists and exports only its own records. This is process-level separation, not shared multi-tenant operation. For a fictional seed only, run `node scripts/inspect-workspace-boundary.js <fictional-demo-directory>` before planning the ownership backfill. It reads aggregate counts and relationship gaps, checks foreign keys and emits no identities or paths. To validate fictional site boundaries and required migration choices without applying anything, include a local plan file: `node scripts/inspect-workspace-boundary.js <fictional-demo-directory> <fictional-plan.json>`. The `lib/workspace-plan.js` contract checks institution/site ownership, administrators, explicit history/staff/queue decisions and memberships; the tests in `test/workspace-plan.test.js` contain a complete fictional example. Such validation is not approval of real data ownership. An approved migration still needs the default workspace and its owner, memberships and site access rules, public lookup/routing, background-job scope, and backup ownership. Do not create a fictional marker on an existing work or production folder.

## Deployment gates
The server binds to loopback and rejects non-local Host/Origin headers. Public HTTPS is not deployed. Before hosting, configure and verify TLS, allowed origins, secure session cookies, authenticated staff access, network restrictions, persistent protected storage, backup restoration, health monitoring, provider secrets, rollback and load testing. Keep real notifications disabled pending verified contact ownership, consent and durable appointment delivery controls. Consult the institution about applicable POPIA and healthcare confidentiality obligations.

Run `npm run demo:verify` to exercise the journey in a temporary store with no external messaging. CI also verifies backend tests, Angular build and browser smoke. Confirm all checks before presentation.
