# LunaMay Flow medical centre demonstration

**Fictional data only. Do not use real patients or clinical records.**

## Setup
Requires Node.js 24.13+. Install dependencies and build:
```sh
npm install --prefix client
npm --prefix client run build
```
Set two distinct strong passwords in the local shell as DEMO_ADMIN_PASSWORD and DEMO_HOST_PASSWORD (12 characters minimum). Run `npm run demo:seed`. The utility creates a fresh unique directory beneath data/medical-demo-runs, never modifies an existing database, and prints the directory and expected booking reference. Use your configured passwords for demo.admin and demo.practitioner. Do not commit passwords.

Set DATA_DIR to the printed path, ensure external queue notification and biometric providers are disabled, and run `npm run serve`. Open http://localhost:3000. Re-run the seed to obtain a fresh isolated demo; there is no destructive reset endpoint.

## Walkthrough
1. Open Settings: inspect healthcare mode, branding, public demo booking and configured calendar.
2. Open /book: select a service, practitioner, date and time. Enter fictional details and acknowledge privacy. Save reference.
3. Reception: select Reception queue, locate the reference, confirm identity in person and check in. If outside the arrival window record a fictional demonstration reason.
4. Register a fictional walk-in in Appointments.
5. Call and start the reception ticket, then transfer to Assessment. Call, start and transfer to Consultation.
6. Sign in as demo.practitioner. Open My consultations; call next, start and complete the assigned ticket.
7. Reception: check out the completed patient. Review journey history, dashboard and anonymous aggregate CSV.
8. Show /queue-display: ticket numbers and desk only. Use /kiosk and /join-queue for manual queue entry; QR reference check-in remains outstanding.

The seed leaves one future booking, a walk-in waiting and a completed patient journey. Queue service names must match practitioner service labels. The emergency workflow is human-controlled, not an automated clinical decision.

## Acceptance checklist
- Verify slot conflicts, cancellation, queue pause/full rollback and duplicate arrivals.
- Verify practitioner access restrictions, privacy of TV and public tracking, and aggregate reports.
- Demonstrate staff-controlled priority, manual fallback and emergency routing.
- Review reception PC/tablet usability, languages and accessibility.
- Confirm retention, consent, contact verification, notifications and responsibility with the institution.
- Record acceptance, defects and owners; do not enable real patient processing before approval.

## Deployment gates
The server binds to loopback and rejects non-local Host/Origin headers. Public HTTPS is not deployed. Before hosting, configure and verify TLS, allowed origins, secure session cookies, authenticated staff access, network restrictions, persistent protected storage, backup restoration, health monitoring, provider secrets, rollback and load testing. Keep real notifications disabled pending verified contact ownership, consent and durable appointment delivery controls. Consult the institution about applicable POPIA and healthcare confidentiality obligations.

Run `npm run demo:verify` to exercise the journey in a temporary store with no external messaging. CI also verifies backend tests, Angular build and browser smoke. Confirm all checks before presentation.
