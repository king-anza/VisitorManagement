# Visitor Management System â€” improvement backlog

This file tracks every improvement proposed in the product review. A checked box means the feature is implemented and verified; an unchecked box remains planned. Scope notes distinguish a foundation from the more advanced work that still remains.

## Medical centre POC — LunaMay Flow (single-site demo)

**Product goal:** one configurable Visitor, Appointment & Queue Management System for healthcare, corporate, government, banking, education and other service organisations. Keep the existing Angular, Node.js and SQLite architecture for the single-site POC and the existing main branch. Healthcare is an optional operating mode, not a replacement for general visitor management.

**Scope boundary:** no clinical records, diagnosis, prescriptions, medical-aid claims, automated clinical triage or biometric identification in the healthcare POC. Use fictional demo identities only. Clinical priority and emergency escalation are directed by authorised clinical staff, not by an algorithm. Real patient use is blocked until deployment, privacy and security readiness are reviewed.

### P0 — Working medical centre demonstration

#### M01 — Configuration and shared architecture
- [x] M01.1 Configure institution type and independent visitor, appointment and queue module switches; preserve existing corporate defaults. Chromium toggled all module controls and verified navigation hides and returns; backend independently exercised enabled/disabled endpoints and corporate defaults. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M01.2 Configure institution name, logo, welcome text, neutral terminology, branding and kiosk/display theme. Added a bounded, validated institution PNG logo and selectable neutral public desk label to existing name, welcome text and theme settings. Backend verifies validation and persistence; Chromium uploads and renders the logo on the public waiting-room display. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812).
- [x] M01.3 Add healthcare navigation, patient category and role-aware module visibility with server-side enforcement. Healthcare navigation and Patient defaults use existing staff roles and independent module gates; the appointment API now matches the UI role boundaries. Backend verified unauthorised Security reads are rejected; practitioner/clinical roles remain separate under M05.4. [CI 50455117261](https://github.com/king-anza/VisitorManagement/actions/runs/50455117261).
- [x] M01.4 Document and test migration/defaults for existing databases and institution settings. Backend verified legacy settings payload does not re-enable modules and settings survive restart. Migration/defaults are documented in the medical runbook. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).

#### M02 — Practitioners and availability
- [x] M02.1 Extend employee directory with bookable practitioner/service assignments and consultation room. Verified by CI 49319182130 (backend, build, browser).
- [x] M02.2 Configure recurring working hours, breaks, appointment durations, buffers and slot capacity. Verified by CI 49319182130 (backend, build, browser).
- [x] M02.3 Configure leave, closures, holidays and one-off schedule overrides. Verified by CI 49319182130 (backend, build, browser).
- [x] M02.4 Calculate available time slots using the institution timezone (Africa/Johannesburg default for demo); exclude past and unavailable slots. Configured institution timezone now drives slot windows, staff schedule, dashboard and public confirmation. Johannesburg defaults, with four fixed-offset alternatives. CI verified Nairobi conversion, saved-setting persistence, past dates, closure/breaks, and safe rejection of a timezone change with future bookings. DST zones are not offered. [CI 50455117261](https://github.com/king-anza/VisitorManagement/actions/runs/50455117261).
- [x] M02.5 Enforce transactional overlap and capacity checks across staff and public booking, rescheduling and concurrent requests. Backend integration in [CI 50449070116](https://github.com/king-anza/VisitorManagement/actions/runs/50449070116) verified concurrent public booking capacity, shared-room conflicts across staff and public bookings, and no time/version changes after a rejected reschedule.

#### M03 — Appointment booking
- [x] M03.1 Build mobile-first public booking page: service, practitioner (or any available), date and time. Mobile Chromium completed /book at 390 px without overflow: selected service, “any available” practitioner, date and slot. [CI 50450634721](https://github.com/king-anza/VisitorManagement/actions/runs/50450634721).
- [x] M03.2 Collect minimum necessary patient contact details and privacy acknowledgement; provide a staff-assisted alternative. Chromium verified name and phone suffice, privacy acknowledgement gates submit, notification consent defaults off and staff assistance is signposted; backend integration verifies staff booking. [CI 50450634721](https://github.com/king-anza/VisitorManagement/actions/runs/50450634721).
- [x] M03.3 Generate opaque booking reference and secure confirmation; never expose other bookings or patient identity in availability results. Chromium verified a UUID confirmation with no patient name or phone and an explicit public availability field allowlist; backend regression verifies safe duplicate handling. [CI 50450634721](https://github.com/king-anza/VisitorManagement/actions/runs/50450634721).
- [x] M03.4 Support receptionist-created bookings, daily calendar/list, search and filters by practitioner/service/status. Added a daily SAST calendar using existing date/status/practitioner/service and reference filters. Chromium verified staff creation, calendar display and search filtering. [CI 50454626618](https://github.com/king-anza/VisitorManagement/actions/runs/50454626618).
- [x] M03.5 Support authorised cancellation and rescheduling, no-show and late-arrival handling, with audit history. Backend verified successful managed reschedule with audit and released original slot, conflicting reschedule rollback, cancellation, no-show and reasoned late-arrival handling. [CI 50454626618](https://github.com/king-anza/VisitorManagement/actions/runs/50454626618).
- [x] M03.6 Protect public booking and lookup with validation, rate limiting, idempotency, expiry and abuse controls. Demo app validates requests, limits anonymous reads/writes, restricts confirmation lookup to the original proof with a 30-minute expiry, and rejects changed or expired retries without creating duplicates. Backend and Chromium verified; hosted gateway abuse review stays under M08.4. [CI 50506357396](https://github.com/king-anza/VisitorManagement/actions/runs/50506357396).
- [x] M03.7 Show booking confirmation, arrival instructions and change/cancellation process. Chromium verified confirmation, reception reference instructions and the change/cancellation guidance. [CI 50450634721](https://github.com/king-anza/VisitorManagement/actions/runs/50450634721).

#### M04 — Appointment arrival and queue integration
- [x] M04.1 Staff appointment arrival plus queue issuance in one transaction, linked visit and ticket number, duplicate prevention and rollback if queue full or paused. Verified by CI 49309915782 (commit c533c3f76315d922738763232e312c4ee63d97db).
- [x] M04.2 Verify M04.1 backend regression, paused/full service rollback, permissions, repeat submission, stale/concurrent arrival and Angular browser workflow. All CI steps passed in 49309915782 (commit c533c3f76315d922738763232e312c4ee63d97db).
- [x] M04.3 Secure reference/QR check-in for existing appointments on kiosk and reception; protect identity and validate arrival window. Authenticated reception lookup plus public kiosk reference/mobile-last-four verification, camera QR/deep-link reference extraction, rate limiting, strict arrival window and identity-safe response verified by 24 backend tests, 8 Angular tests, production build and browser CI in run 50352388716 on 2026-12-18.
- [x] M04.4 Support walk-ins via staff or self-service kiosk; no compulsory ID scan/biometrics for the healthcare POC. Optional kiosk routing now creates a linked walk-in and private tracking ticket without biometric/ID collection. Backend verified replay, capacity rollback and no duplicated visit; Chromium exercised the kiosk entry point. [CI 50457652762](https://github.com/king-anza/VisitorManagement/actions/runs/50457652762).
- [x] M04.5 Configure reception, nurse assessment and consultation queues, desk/room destinations, intake capacity and hours. Configured service stages and desk/room routing now support daily or overnight local intake hours in addition to waiting capacity. Backend verifies closed and open intervals; the kiosk reports closed intake and new joins/transfers respect it. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812).
- [x] M04.6 Link booked and walk-in patient journeys to existing queue lifecycle and transfers; avoid duplicate visits/tickets. The scripted journey kept one appointment visit and one ticket through transfers; staff walk-in replay remains idempotent; patient history includes check-in and checkout. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M04.7 Configure appointment versus walk-in routing, staff-authorised priority, documented emergency bypass and disable public priority selection for medical demo services. Settings has separate appointment/walk-in queues; backend rejects wrong lanes and public priority. Staff priority and the documented emergency bypass remain human-controlled. [CI 50457652762](https://github.com/king-anza/VisitorManagement/actions/runs/50457652762).
- [x] M04.8 Support recall, no-show, cancel, transfer and completion; preserve service history and explicitly reconcile checkout/occupancy. Backend and demo verified recall, no-show, cancellation, transfers, completion, journey history and active-ticket checkout guard. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M04.9 Provide private ticket tracking and estimated wait; explain that estimates can change, especially for clinical priority. Backend verified token-required tracking with wait estimate and no patient contact fields. Chromium verified dynamic-wait warning on the tracking page. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).

#### M05 — Interfaces and operational dashboards
- [x] M05.1 Healthcare kiosk home: check in for appointment, walk-in, book and track queue. Chromium exercised the healthcare kiosk home, booking/remote navigation and appointment versus walk-in modes without an ID field; kiosk API tests verified private appointment entry and ticket tracking. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M05.2 Reception dashboard: today's appointments, arrivals, patients waiting/serving, wait times and service availability. Dashboard integration verified operational appointment and journey counts, service availability and wait/service timings; Chromium loaded the reception screen. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M05.3 Practitioner workspace: own appointments/queue, call next, start, recall, transfer and complete; no clinical notes. Assigned practitioners can call, start, recall, transfer to another assigned active service and complete without recording clinical notes. Backend verified same ticket identity and role restrictions. [CI 50457652762](https://github.com/king-anza/VisitorManagement/actions/runs/50457652762).
- [ ] M05.4 Add practitioner/clinical operator roles, assigned-service and site access restrictions; verify unauthorised access is rejected by API. **PARTIAL — TEST PENDING**: Dedicated practitioner action API with employee/service checks; no new clinical role or site schema. **This batch:** Transfers require ownership, version, patient assignment and explicit target-service permission. New site-scoped roles still require the site model. [CI 50457652762](https://github.com/king-anza/VisitorManagement/actions/runs/50457652762). **This batch:** Clinical dashboards and history now require an active bookable practitioner when a host signs in. Distinct clinical roles and tenant/site scoping remain. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **Verified practitioner-only permission:** Administrators can opt an active, bookable Host into the clinical workspace without modifying normal Host behavior. Backend verifies API denials and session revocation; Chromium verifies restricted navigation and redirected corporate routes. [CI 50506898473](https://github.com/king-anza/VisitorManagement/actions/runs/50506898473). Dedicated site-scoped clinical roles remain open. **This batch:** Fictional migration-plan validation now rejects a membership pointed at another institution's site. This does not enforce site scope in the running application. [CI 50591729841](https://github.com/king-anza/VisitorManagement/actions/runs/50591729841).
- [x] M05.5 Waiting-room TV: neutral ticket numbers and room/desk only, voice announcement and accessible fallback; no patient names or sensitive service descriptions. Public healthcare display suppresses service descriptions and substitutes Reception for non-neutral desk text. Chromium verified keyboard announcement controls, the polite text fallback and tablet layout. [CI 50454626618](https://github.com/king-anza/VisitorManagement/actions/runs/50454626618).
- [x] M05.6 Mobile and tablet layouts, clear empty/loading/error states, touch targets and keyboard accessibility. Responsive mobile/tablet layouts, minimum touch targets, visible focus, keyboard slot selection, named scroll regions and loading/empty/error feedback are in place. Chromium verified keyboard interaction and confirmation focus. Manual assistive-technology acceptance remains separate. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).
- [ ] M05.7 Use existing English/Afrikaans/isiZulu public language support; extend healthcare wording and add Tshivenda where translations are reviewed. **This batch:** Common healthcare kiosk actions and identity-match labels now use English, Afrikaans and isiZulu; Chromium verified the language switch. Reviewed Tshivenda and remaining clinical wording are open. [CI 50454626618](https://github.com/king-anza/VisitorManagement/actions/runs/50454626618). **This batch:** Localised common booking state, slot, phone and arrival-window prompts in English, Afrikaans and isiZulu. Human review and Tshivenda remain. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).

#### M06 — Notifications and reporting
- [x] M06.1 Generic appointment confirmations, reminders, cancellation/rescheduling notifications with consent and contact verification; do not include clinical details. Contact verification requires opt-in and booking proof; expiring codes, restricted resends and verified contacts gate the durable queue. Fake provider verifies generic confirmation, due reminder, reschedule, cancellation and delivery retry. No live provider verified. [CI 50506643683](https://github.com/king-anza/VisitorManagement/actions/runs/50506643683).
- [x] M06.2 Reuse durable notification delivery/retry adapter; provider configuration, delivery status and safe failure handling. Appointment notifications share the configured HTTPS provider, durable outbox, exponential retry, failure state and privacy-limited payload. Verified by 25 backend tests, 8 Angular tests, production build and browser CI in run 50355070055 on 2026-12-18.
- [x] M06.3 Reports: scheduled versus arrived, no-shows, walk-ins, queue wait/service times, abandonment and practitioner/service demand. Healthcare daily dashboard and aggregate summary now include abandonment counts/rate. Backend verified one no-show out of two terminal tickets, alongside the existing metrics and demand breakdown. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M06.4 Privacy-limited report exports and dashboard filters; restrict access to authorised staff. Role-scoped dashboard already restricts practitioner records; Chromium verified an aggregate CSV download without patient fields. Export is disabled while a new date is loading. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).

#### M07 — Demo preparation and acceptance
- [x] M07.1 Seed isolated fictional institution, practitioners, schedules, services, appointments and queue tickets; provide safe demo reset. [CI 49627257810](https://github.com/king-anza/VisitorManagement/actions/runs/49627257810) verified the demo in a disposable store. Starting over creates a new store without deleting an existing one.
- [x] M07.2 Prepare demo walkthrough: online booking → reception/kiosk arrival → ticket → nurse/doctor transfer → consultation completion. Updated reception/kiosk and practitioner walkthrough; isolated demo verified public booking, reception arrival, one ticket across assessment/consultation, and checkout. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M07.3 Test concurrent bookings, rescheduling, cancellations, late arrivals, walk-ins, queue full/paused, duplicate check-in, transfers and notification failures. Backend and isolated demo verified concurrent capacity, rejected reschedule, cancellation, late arrival, walk-in, full/paused queues, duplicate check-in, transfers and fake-provider failure/backoff. [CI 50452007273](https://github.com/king-anza/VisitorManagement/actions/runs/50452007273).
- [x] M07.4 Test permissions, public privacy, kiosk inactivity reset, mobile accessibility and original corporate visitor/queue regressions. Backend and Chromium covered authorised access, public privacy and rate limits, original corporate visitor/queue flows, kiosk inactivity and sensitive draft clearing, and keyboard booking on a compact viewport. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).
- [x] M07.5 Run and record Angular build/unit tests, backend integration tests and browser smoke tests; add CI/repeatable commands where needed. All steps passed in [CI 49627257810](https://github.com/king-anza/VisitorManagement/actions/runs/49627257810) (cb4cd68, using npm install). The workflow now requires a clean npm ci; see the new run for evidence on that change.
- [ ] M07.6 Deploy isolated fictional-data demo over HTTPS; configure persistent storage, protected staff access, backups and health checks. **This batch:** Local synthetic CI now checks API health and backup integrity together; hosted HTTPS, persistent storage and access remain unverified. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **This batch:** Added an administrator-only aggregate readiness endpoint for protected-cookie configuration, recent backup and kiosk routing; hosting remains unverified. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).
- [ ] M07.7 Prepare reception/practitioner quick-start guide and POC feedback checklist; confirm workflow with the medical centre before real use. **GUIDE UPDATED:** Role-specific quick starts and a structured pass/fail feedback record are in the medical runbook; confirmation from the medical centre is still pending. **This batch:** Reception guide now covers switching between daily calendar/list, privacy-safe display directions and accessible announcement fallback. Medical centre acceptance remains. [CI 50454626618](https://github.com/king-anza/VisitorManagement/actions/runs/50454626618). **This batch:** Added scenario-by-scenario kiosk and practitioner handover checks; the medical centre still needs to accept the flow. **This batch:** Added the keyboard-only booking and kiosk draft-clearing steps to the staff rehearsal checklist. Medical centre workflow confirmation is outstanding. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).

### P1 — Production readiness (required before real patient use)
- [ ] M08.1 Review lawful processing, POPIA and applicable health confidentiality obligations with institution; agree responsibilities and privacy notice.
- [ ] M08.2 Implement data minimisation, patient-specific retention/anonymisation (including appointment records), access/correction procedures and backup retention. **This batch:** Linked kiosk walk-ins do not create longitudinal patient profiles or copy contact data into the visit; tested using disposable SQLite. Retention and access/correction policy remain open. [CI 50457652762](https://github.com/king-anza/VisitorManagement/actions/runs/50457652762). **This batch:** Admin can now see a read-only count of patient appointments requiring retention review without exposing patient identities or changing records. Policy, anonymisation and correction procedures remain. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **This batch:** Kiosk now clears identity/reference drafts when switching modes or timing out and ignores late responses from a cleared session. Stored-record retention and correction procedures remain. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911). **This batch:** Added a disabled-by-default manual admin appointment anonymisation pilot. Tests prove that historical eligibility, scope confirmation, contact/receipt scrubbing, future/recent records and shared active profiles behave correctly. Policy, past backups, access/correction and live acceptance remain. [CI 50587390709](https://github.com/king-anza/VisitorManagement/actions/runs/50587390709).
- [ ] M08.3 Enforce TLS, secure sessions, MFA where appropriate, encryption/access protection at rest, secret management and least privilege. **This batch:** Permissions Policy allows the same-origin kiosk camera but disables microphone and geolocation; readiness exposes only the Secure-cookie flag to administrators. TLS, MFA and storage verification remain. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).
- [ ] M08.4 Verify cross-role isolation, public endpoint abuse resistance, no identity leakage through TV/tracking/logs/exports and security incident procedures. **This batch:** Backend verified the public healthcare TV suppresses arbitrary patient-identifying desk text as well as service descriptions. Production security and incident-response review remain. [CI 50454626618](https://github.com/king-anza/VisitorManagement/actions/runs/50454626618). Appointment API now rejects the Security role, as verified by [CI 50455117261](https://github.com/king-anza/VisitorManagement/actions/runs/50455117261); broader production review is still open. **This batch:** Healthcare kiosk receipt exposes only ticket state and private token, not patient identity. Backend verifies wrong routes and tracking context; production security review remains. [CI 50457652762](https://github.com/king-anza/VisitorManagement/actions/runs/50457652762). **This batch:** Public PNG upload rejects markup and malformed input; expired arrivals and inactive practitioner access are gated. Production abuse and incident-response review remain. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **This batch:** Readiness endpoint denies unauthenticated and non-admin requests, returns aggregate data only, and is no-store. Added rate-limit and private incident escalation checks. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911). **This batch:** Added unauthenticated and disabled retention denial and account-session separation between independent disposable databases. Shared tenancy and hosted policy/incident checks remain. [CI 50587390709](https://github.com/king-anza/VisitorManagement/actions/runs/50587390709).
- [ ] M08.5 Define operational recovery, monitoring, tested restore, service continuity and support escalation; perform load and failure tests. **This batch:** Added a disposable-data restore and fallback rehearsal with original-store, session-clear and data-count checks. Hosted recovery and load drills remain open. **This batch:** Fictional healthcare restore rehearsal runs in CI: operational counts match, integrity passes and sessions are absent from the restored copy. Hosted failover and load testing remain. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **This batch:** Readiness now reports backup/retention age and aggregate pending/failed notifications. Added local triage prerequisites; hosted alerts and load testing remain. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911). **This batch:** Ran a bounded concurrent health check against two disposable workspace processes. This is not a production load or failover rehearsal. [CI 50587390709](https://github.com/king-anza/VisitorManagement/actions/runs/50587390709). **This batch:** The recovery rehearsal now boots the restored disposable API, tests unauthenticated denial and fresh login, and compares dashboard totals; hosted failover/load gates remain. [CI 50591729841](https://github.com/king-anza/VisitorManagement/actions/runs/50591729841).
- [ ] M08.6 Validate staff-controlled emergency/priority policy and acceptance with medical centre staff; provide manual fallback when system is unavailable. **This batch:** Documented what reception should rehearse when an urgent visitor arrives or the queue is unavailable, including manual reconciliation. Institution approval remains open.
- [ ] M08.7 Document go-live approval, staff training, deployment configuration, operational ownership and rollback plan. **This batch:** Added an owner/operator sign-off gate covering role training, data, fallback, deployment settings, recovery and rollback. No operational approval has been given. **This batch:** The local readiness command now generates repeatable health and restore evidence for the operator handover; actual approval, deployment and rollback drill remain. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **This batch:** Added red-check stop criteria, escalation owner, and Secure/HttpOnly/SameSite before-release checks. Deployment approval remains outstanding. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).

### P2 — Commercial expansion (after POC)
- [ ] M09.1 Multi-institution/branch data isolation, site-scoped staff permissions and central administration; verify tenant separation. **Prerequisites:** Define institution/site ownership and staff memberships, map existing records to an expressly approved default workspace, then migrate and enforce scope on public lookup, queues, appointments, reports, sessions, backups and integrator jobs. Verify cross-site isolation with two fictional institutions before enabling; current single-workspace records are unchanged. **This batch:** Two independently provisioned fictional SQLite workspaces are now verified to isolate sessions, direct lookups, lists and reports. No shared-tenant mode or metadata migration has been implemented. [CI 50587390709](https://github.com/king-anza/VisitorManagement/actions/runs/50587390709). A read-only fictional-workspace inventory now counts resource types, unlinked relationships and foreign-key errors without exposing identifiers or assigning owners. The isolated demo passed this check in [CI 50587580277](https://github.com/king-anza/VisitorManagement/actions/runs/50587580277). **This batch:** A no-write fictional migration-plan validator checks default owner/site, separate site memberships and explicit sharing/history decisions before any migration can be considered. [CI 50591729841](https://github.com/king-anza/VisitorManagement/actions/runs/50591729841).
- [x] M09.2 Generic appointment/resource scheduling for banking, government, corporate, education and other service providers. Opt-in booking now works in banking, government, corporate, education and other modes using the same bookable resources, service capacity and timezone. Backend verified each mode plus shared staff/public conflicts and non-patient categorisation; healthcare-only kiosk boundaries are unchanged. [CI 50506357396](https://github.com/king-anza/VisitorManagement/actions/runs/50506357396).
- [ ] M09.3 Subscription plans, configurable feature entitlements, onboarding and per-institution settings; validate pricing before launch. **Verified non-billing foundation:** An optional deployment allowlist caps workspace capabilities without writing saved preferences. Backend verifies direct/API denial, safe configuration and legacy defaults; Angular displays available capabilities. Pricing, subscription/billing and customer onboarding remain open. [CI 50591847959](https://github.com/king-anza/VisitorManagement/actions/runs/50591847959).
- [ ] M09.4 Optional external calendars, approved practice-system integrations, messaging providers and ticket printers; no clinical data integration without separate review.
- [x] M09.5 Optional pharmacy/laboratory/payment service queues as operational destinations only; no prescriptions, results or financial records in core POC. Verified one operational ticket through configurable reception, pharmacy, laboratory and payment lanes and checkout without storing clinical or financial records. Public display shows neutral desk labels. [CI 50506357396](https://github.com/king-anza/VisitorManagement/actions/runs/50506357396).
- [ ] M09.6 Product documentation, installation/support process and commercial pilot feedback. **This batch:** Medical runbook now documents local health and recovery verification, logo controls and institution-time intake setup. Commercial pilot feedback is outstanding. [CI 50462752812](https://github.com/king-anza/VisitorManagement/actions/runs/50462752812). **This batch:** Support documentation now identifies the diagnostics endpoint, the exact operator preflight and what to exclude from incident evidence. Commercial feedback is outstanding. [CI 50466831911](https://github.com/king-anza/VisitorManagement/actions/runs/50466831911).

### Remaining work, grouped by dependency (15 open)

- **Internal engineering (2):** M05.4 dedicated clinical roles and site-scoped authorisation; M09.1 tenant/site isolation and administration.
- **Engineering plus decisions or environment (7):** M05.7 reviewed Tshivenda/public wording; M08.2 approved retention/correction rules and appointment anonymisation; M08.3 approved TLS/storage/MFA; M08.4 hosted security, abuse and incident checks; M08.5 monitoring and realistic load/failure rehearsal; M09.3 entitlement/pricing sign-off; M09.4 approved external services and integration scope.
- **External acceptance or deployment (6):** M07.6 isolated HTTPS hosting and backup/access acceptance; M07.7 medical-centre walkthrough acceptance; M08.1 privacy/legal responsibilities; M08.6 institutional emergency workflow and fallback approval; M08.7 go-live approval and ownership; M09.6 commercial pilot feedback.

### Inputs required to take the remaining work live

1. **Workspace and clinical ownership (M05.4, M09.1):** designate the institution/site that owns existing records; choose whether the historical store migrates or becomes read-only, whether sites share personnel and queues, and who can see each site's patients and administer it. Engineering still needs shared-tenant migration, query/job scoping and cross-site verification.
2. **Preview infrastructure (M07.6, M08.3–M08.5, M08.7):** approve the isolated HTTPS frontend/API host, budget, persistent storage and backup destination, responsible operator and allowed test users. Provide the MFA, incident ownership, retention and expected traffic/failure targets. Hosted deployment, TLS/MFA, restore/failover, and load/security acceptance are still engineering work.
3. **Medical centre and privacy (M07.7, M08.1–M08.2, M08.6–M08.7):** identify the site and approvers, give approved patient/appointment/backup retention and access/correction rules, approve manual priority/emergency procedures, and designate staff for rehearsal and go-live. No clinical or legal sign-off is inferred from tests.
4. **Language and pilot scope (M05.7, M09.3–M09.4, M09.6):** designate a qualified reviewer for Tshivenda and healthcare copy; choose whether subscriptions and optional external integrations are in this release, then give approved feature tiers, terms/provider/test accounts where in scope. Nominate a pilot and feedback owner. No paid service is needed to keep working on the fictional app.

### Implementation tracking and low-credit workflow

- This file is the single source of truth. Retain the original backlog below; overlapping existing features are reused, not rebuilt. M01–M09 identify the additional acceptance requirements for this product extension.
- `[ ]` = outstanding; use **IMPLEMENTED — TEST PENDING** for code committed but not verified, or **BLOCKED** with the specific reason. `[x]` = implementation plus relevant tests verified; record test command/result or evidence and commit reference. Historical checked entries are retained as documented, not re-certified.
- **Next batch:** scope site/clinical roles and tenant data isolation first. Do not count deployment, policy, institution approval, or commercial feedback as code completion.
- Work in small related batches. Read only this section, affected files and required tests; avoid repeating full repository scans, previous chat history and already documented requirements. Re-read the current version before modifying a file and use the current SHA. Update checkboxes and notes in the same batch as code/test changes. Keep responses to completed IDs, failed/pending tests, blockers, commit and next IDs.
- Count POC items by unique M-identifiers separately from the original backlog; never represent implemented-but-untested items as verified or checklist completion as production readiness.

## Current milestone â€” reception and administration foundations

- [x] Visitor detail and correction screens, with a correction reason and conflict detection.
- [x] Employee directory and host selection.
- [x] History date, host, company, department, purpose and status filters; sorting and pagination.
- [x] SQLite storage with migration from the original JSON records.
- [x] First-administrator setup, login/logout and administrator/receptionist/host/security permissions.
- [x] Audit trail for changes, authentication, detail access and exports.
- [x] Automatic and manual database backups, verification and documented restore procedure.
- [x] Automated tests and updated operating instructions.

## 1. Accounts and access

- [x] Login and logout.
- [x] Administrator, receptionist, host and security roles.
- [ ] Visitor-facing accounts and permissions.
- [x] Server-enforced permissions for viewing, editing, exporting and administration; deletion permission when deletion is introduced.
- [x] Separate staff accounts.
- [x] Administrator-assisted password reset and own-password changes.
- [ ] Self-service password recovery.
- [ ] Multifactor authentication.
- [ ] Organisation single sign-on.
- [x] Automatic logout after inactivity.
- [x] Suspend departed employees' accounts.
- [x] Login history.
- [ ] Suspicious login alerts.

## 2. Visitor records

- [x] Detail screen showing contact details and notes according to permissions.
- [x] Edit incorrect visitor information.
- [x] Record the operator, correction reason and changed fields.
- [x] Returning visitor profiles and reusable details.
- [ ] Duplicate visitor detection.
- [ ] Optional visitor photographs.
- [x] Vehicle registration. Parking allocation remains planned.
- [x] Configurable visitor categories.
- [ ] Group visitors by company or booking.
- [ ] Custom visitor fields.
- [x] Configurable required contact, destination, expected-departure and vehicle fields.
- [ ] Document attachments.
- [ ] Cancellation, refused-entry and accidental-check-in records.
- [x] Link repeat visits to a visitor profile.

## 3. Check-in and check-out

- [x] Pre-registration.
- [ ] Visitor invitation links.
- [ ] QR check-in.
- [ ] Booking reference lookup.
- [ ] Group check-in and check-out.
- [ ] Delivery, contractor and interview workflows.
- [x] Expected departure time.
- [x] Overdue visit labels in visitor and safety rosters. Proactive notifications remain planned.
- [ ] Highlight overnight visitors.
- [ ] Controlled missed-check-out corrections.
- [ ] Re-entry tracking.
- [ ] Self-service check-out.
- [ ] Host approval before entry.
- [x] Separate expected, arrived, cancelled and no-show appointment states. Awaiting approval and admitted entry states remain planned.
- [x] Visitor destination. Configurable arrival instructions remain planned.

## 4. Employee and host directory

- [x] Employee directory.
- [x] Departments, office locations and contact details.
- [x] Searchable directory-backed host selection.
- [ ] Host availability and backup contacts.
- [ ] Host delegates.
- [x] Hosts can view only their own visitor history.
- [ ] Hosts manage expected visitors.
- [ ] Employee spreadsheet import.
- [ ] Company directory synchronisation.

## 5. Invitations and appointments

- [x] Future appointments.
- [x] Expected-today dashboard.
- [ ] Recurring appointments.
- [ ] Multi-visitor invitations.
- [ ] Appointment approvals.
- [x] Appointment rescheduling and cancellation with reasons and audit history.
- [ ] Arrival reminders.
- [ ] Invitation directions, parking and reception instructions.
- [ ] Invitation delivery and response tracking.
- [x] No-show status. Automatic late-arrival labels remain planned.
- [ ] Appointment capacity limits.
- [ ] Meeting room reservations.

## 6. Notifications

- [ ] Notify hosts of arrivals.
- [ ] Notify reception of host acknowledgement.
- [ ] Escalation to backup contacts.
- [ ] Email, SMS and workplace messaging channels.
- [ ] Departure notifications.
- [ ] Appointment change notifications.
- [ ] Message templates.
- [ ] Preferences and quiet hours.
- [ ] Delivery status and failed-delivery retries.
- [ ] Minimise sensitive information in notifications.
- [x] Optional queue lifecycle SMS/webhook adapter with explicit visitor opt-in.
- [x] Durable queue-notification outbox, delivery state, bounded retry and staff retry control.
- [x] Queue messages exclude visitor names and are deleted by queue retention.

## 7. Reception interface

- [x] Server-side pagination.
- [x] Sort by visitor, host, arrival, departure and duration.
- [x] Date-range filtering.
- [x] Company, host, department and purpose filters.
- [ ] Saved filter views.
- [x] Visit duration in table.
- [x] Quick visitor details.
- [x] Loading indicators.
- [x] Connection status and last refresh time.
- [x] Retry after load failures.
- [x] Informative errors.
- [x] In-app confirmation dialogs.
- [x] Preserve filters during navigation.
- [ ] Reception keyboard shortcuts.
- [x] Improved tablet and phone layouts.
- [ ] Dark mode.
- [ ] Configurable logo and welcome text. Organisation and site names are configurable.

## 8. Self-service kiosk

- [x] Dedicated public kiosk screen.
- [x] Touch-friendly controls.
- [x] English, Afrikaans and isiZulu on the self-service kiosk and private ticket-tracking page, with a persisted visitor preference and language-aware links.
- [x] Translated visitor instructions and assistance prompts for the kiosk flow. Site-configured privacy and biometric notices remain administrator-authored text.
- [x] Configurable inactivity reset with a visible final countdown.
- [x] Clear personal information after every completed session.
- [x] Prevent kiosk access to history through server-enforced unauthenticated routes.
- [x] Native camera QR/barcode scanning when the browser supports BarcodeDetector, with keyboard/manual fallback.
- [x] Optional consent-gated camera capture.
- [x] Accessible labelled kiosk interactions and status messages. Formal assistive-technology testing remains planned.
- [ ] Attendant override.
- [x] Online/offline and server-availability indicators, recovery action and automatic service refresh. Offline ticket buffering remains planned.

## 8A. Queue management

- [x] Configurable services, ticket prefixes, estimated service times and priority support.
- [x] Self-queuing by manual entry or keyboard-wedge USB/Bluetooth ID scanner.
- [x] Dedicated scanner-input adapter for Enter-terminated and pasted keyboard-wedge payloads, with WebHID/WebUSB capability detection for future vendor drivers.
- [x] Store only an ID hash and final four characters; never expose identity data on public displays.
- [x] Consent-aware camera capture and a pluggable external biometric-verification adapter.
- [x] Disable automated biometric claims when no provider is configured.
- [x] Staff call-next, recall, start, complete, cancel, no-show and transfer actions.
- [x] Desk assignment and a privacy-safe public queue display.
- [x] Waiting counts and average-wait analytics foundation.
- [x] Per-ticket wait estimates captured at joining time.
- [x] Private ticket tracking with live position and recalculated wait estimate.
- [x] Token-authorised visitor self-cancellation while waiting.
- [x] Date-bounded service reports covering totals, completion, cancellation, no-shows, wait and service times.
- [x] Camera/biometric consent receipts with notice fingerprints and expiring public receipt lookup.
- [x] Separate configurable queue retention with automatic personal-data anonymisation.
- [x] Queue lifecycle audit events and role-enforced operations.
- [x] Idempotent kiosk submission and kiosk request rate limiting.
- [x] Reuse idempotency and private tracking keys after interrupted or response-lost kiosk submissions.
- [x] Operational pause/resume with visitor-facing reasons and audit events.
- [x] Per-service maximum waiting capacity enforced transactionally.
- [x] Configurable waiting-time SLA thresholds and staff breach indicators.
- [x] Kiosk availability handling for paused and full queues.
- [x] Optional mobile updates for join, call, recall, transfer, cancellation and no-show events.
- [x] Staff visibility into pending, sent and failed queue updates.
- [ ] Vendor-specific smart-card/chip readers through WebHID, WebUSB or native device middleware.
- [ ] Vendor-specific magnetic-stripe and national-ID parsers. Native camera detection supports QR, PDF417, Code 128, Code 39, EAN-13 and Data Matrix where the browser exposes those formats.
- [ ] Production biometric provider certification, liveness detection, accuracy thresholds and human review.
- [ ] Cryptographically signed consent receipts and consent-withdrawal workflow. Receipt identifiers, notice fingerprints and biometric-specific retention automation are implemented.
- [x] Advance remote ticket issuance with arrival confirmation, required mobile contact, private live tracking, idempotent retries, rate limits and kiosk-versus-remote reporting.
- [ ] Queue appointments, scheduled arrival windows and arrival geofencing.
- [ ] Multiple branches, cross-branch routing and central queue supervision.
- [ ] Offline kiosk ticket buffering and printer integration.
- [x] Opt-in browser voice announcements and ARIA live announcements on the public display. SMS updates remain planned.
- [x] Abandonment reporting and accessible graphical daily trends, with date-bounded service rates, outcome summaries, tabular equivalents and CSV outcome classification.

## 9. Visitor badges

- [x] Printable badges.
- [x] Company branding and visitor name.
- [x] Host, destination and visit date.
- [x] Badge expiry time when an expected departure is recorded.
- [ ] Controlled QR lookup/check-out.
- [ ] Category-specific badge designs.
- [ ] Optional visitor photograph.
- [ ] Badge printer integration.
- [ ] Reprint audit history.
- [ ] Physical badge issuance and return tracking.
- [ ] Lost-badge records.
- [x] Minimise sensitive badge information.

## 10. Safety and on-site accountability

- [x] Dedicated live occupancy list.
- [ ] Building/floor occupancy.
- [x] Emergency evacuation roll call with a fixed occupancy snapshot.
- [x] Mark visitors accounted for, left site, or unaccounted.
- [x] Printable emergency roster.
- [x] Restricted assistance-needs information.
- [x] Escort requirements.
- [x] Assigned escorts.
- [x] Safety induction acknowledgements.
- [ ] Visit-linked incident reports.
- [x] Configurable on-site capacity alert.
- [ ] Distinguish reception records from verified physical entry.

## 11. Contractor management

- [ ] Contractor company profiles.
- [ ] Approved work dates and hours.
- [ ] Assigned work locations.
- [ ] Site induction completion.
- [ ] Documents and qualifications.
- [ ] Document expiry reminders.
- [ ] Permit-to-work references.
- [ ] Supervisor information.
- [ ] Equipment brought on-site.
- [ ] Contractor-specific approvals.
- [ ] Separate contractor reporting.

## 12. Privacy and record handling

- [x] Configurable registration privacy notice.
- [ ] Review data collection for necessity.
- [x] Configurable retention periods.
- [x] Automatic and administrator-triggered anonymisation with preview. Deletion remains intentionally unsupported.
- [x] Role-based restriction of visitor contact details and internal notes.
- [x] Export permissions.
- [x] Detail access and export audit events.
- [ ] Formal data access, correction and deletion procedures.
- [ ] HTTPS for shared deployment.
- [ ] Encryption and access protection for stored data and backups.
- [ ] Visitor-visible information separate from internal notes.
- [ ] Review applicable regional privacy requirements before deployment.

## 13. Database and reliability

- [x] Transactional database replacing JSON storage.
- [x] Search indexes.
- [x] Versioned schema and JSON migration.
- [x] Visit-state consistency rules.
- [x] Idempotent check-in retry handling.
- [x] Concurrent-edit conflict handling.
- [x] Automatic backups.
- [x] Tested restoration.
- [x] Corruption detection and recovery documentation.
- [ ] Disk-full and write-failure fault testing.
- [x] Health endpoint.
- [x] Graceful shutdown.
- [x] Error logs without visitor payloads or credentials.
- [ ] Automatic startup after machine restart.

## 14. Security hardening

- [x] Server-side authorisation on each operation.
- [x] Authentication rate limiting.
- [ ] General API rate limiting.
- [x] Request-size limits and strict input validation.
- [x] Secure session handling.
- [x] Forged-request protection for authenticated writes.
- [ ] Upload security when attachments are introduced.
- [x] Password hashing and credential handling.
- [x] Administrative and visitor audit events.
- [x] Access-control and data-exposure tests.
- [ ] Runtime/dependency update procedure.
- [ ] Shared-service secure deployment configuration.
- [ ] Separate development, test and production environments.

## 15. Reporting and analytics

- [ ] Daily, weekly and monthly totals.
- [ ] Busiest arrival times.
- [ ] Duration by purpose/department.
- [ ] Most-visited hosts.
- [ ] New/returning visitor reporting.
- [ ] Expected versus actual arrivals.
- [x] No-show, cancellation and combined queue-abandonment rates.
- [x] Queue waiting time before service, by service and exported ticket.
- [ ] Overdue visit reports.
- [ ] Occupancy trends.
- [ ] Location/category reports.
- [x] Downloadable CSV queue reports. Printable visitor-management reports remain planned.
- [ ] Scheduled reports.
- [ ] Dashboard widgets.
- [x] Metric definitions.

## 16. CSV import and export

- [ ] Visitor import.
- [ ] Import preview.
- [ ] Row validation and clear errors.
- [ ] Duplicate detection during import.
- [ ] Choose export fields.
- [x] Permission-aware server-side export.
- [x] Consistent timezone/date formats.
- [x] Export audit events.
- [ ] Streaming/background exports for very large datasets.
- [ ] Employee and appointment import/export.

## 17. Multiple sites and offices

- [ ] Locations, buildings and reception desks.
- [ ] Location-scoped permissions.
- [ ] Opening hours and holidays.
- [ ] Location timezones.
- [ ] Site-specific forms and policies.
- [ ] Central multi-site dashboard.
- [ ] Shared/separate visitor directories.
- [ ] Inter-site movement tracking.
- [ ] Site-specific badges and notifications.

## 18. Integrations

- [ ] Company calendars.
- [ ] Employee directories.
- [ ] Email services.
- [ ] SMS providers.
- [ ] Workplace messaging.
- [ ] Room booking systems.
- [ ] Access control/turnstiles.
- [ ] Parking systems.
- [ ] Badge printers and scanners.
- [ ] CRM systems.
- [ ] Documented integration API.
- [ ] Arrival/approval/departure webhooks.
- [ ] Integration monitoring and retries.

## 19. Accessibility and localisation

- [ ] Screen-reader testing.
- [ ] Full keyboard navigation review.
- [ ] Visible keyboard focus review.
- [x] Status labels independent of colour.
- [ ] Contrast audit.
- [ ] Accessible validation errors.
- [ ] Zoom and large-text testing.
- [ ] Reduced motion preference.
- [ ] Multiple interface languages. English, Afrikaans and isiZulu are implemented for the public kiosk and private tracking flow; staff workspace localisation remains planned.
- [ ] Local date, time and phone formatting.
- [x] Explicit timezone label.
- [ ] Long-name and international-character testing.

## 20. Testing and operations

- [x] Automated browser reception workflow tests.
- [x] Search, filter and export tests.
- [x] Overnight and timezone-boundary tests.
- [x] Simultaneous-user tests.
- [ ] Failed-save and interrupted-server tests.
- [x] Authentication and permission tests.
- [ ] Automated accessibility checks.
- [ ] Large-history performance testing.
- [x] Backup restoration tests.
- [ ] Release automation/CI.
- [x] Installation and deployment instructions.
- [x] Administrator settings page.
- [ ] Operational monitoring and alerts.
- [x] Reception training guide.
- [ ] Clearly fictional demo mode.

## Implementation notes

- [x] Split the Angular-bundled workspace controller into typed Angular feature components, reactive forms, routes and API services. Angular owns the production interface; no runtime legacy endpoint remains.
  - [x] Typed Angular HTTP API and session services.
  - [x] Angular-owned application startup and session restoration.
  - [x] Guarded, lazy-loaded authentication and workspace routes.
  - [x] Reactive first-administrator setup and sign-in form with accessible validation.
  - [x] Typed visitor data service for lists, statistics, facets, detail, check-in, correction, checkout and export.
  - [x] Typed Angular operations service for appointments, profiles, employees, accounts, safety, audit, backups, settings and retention.
  - [x] Native Angular visitor list foundation with signals, filters, statistics, pagination and checkout.
  - [x] Native reactive visitor check-in/detail/correction form with profiles, host selection and configured required fields.
  - [x] Native Angular workspace shell and role-aware navigation foundation.
  - [x] Native employee directory and reactive create/edit form.
  - [x] Native expected-visitor list, reactive scheduling/edit form and arrival/cancellation/no-show lifecycle.
  - [x] Native administrator account list and reactive create/edit/password-reset form.
  - [x] Native live safety roster and evacuation roll-call workflow.
  - [x] Native audit log with search and pagination.
  - [x] Native backup creation, listing and authenticated download.
  - [x] Native reactive workspace settings and retention workflow.
  - [x] Angular password-change dialog, session polling and administrator route guards.
  - [x] Angular workspace navigation and layout component.
  - [x] Angular visitor dashboard, history, filters and pagination.
  - [x] Angular visitor check-in, detail, correction, checkout and badge components.
  - [x] Angular appointments and returning-visitor components.
  - [x] Angular employee and account administration components.
  - [x] Angular safety roster and evacuation components.
  - [x] Angular audit, backup and settings components.
  - [x] Remove the compatibility HTML loader and bundled DOM controller after feature parity.
- Angular migration completed on 2026-10-08. Production now uses standalone lazy-loaded components, typed services, signals and reactive forms only. Validation: production build, Angular unit tests, eleven backend integration suites, and the native Angular browser workflow across desktop/mobile and administrator/host permissions.
- Foundation milestone completed on 2026-10-08. The current combined suite has nine backend integration tests and a real Chrome browser workflow, including mobile overflow and role visibility checks.
- Visitor profiles and expected-arrival milestone completed on 2026-10-08. Validation: nine backend integration tests plus the browser workflow for pre-registration and arrival conversion.
- On-site safety and badge milestone completed on 2026-10-08. Validation: ten backend integration tests and browser coverage for badge preview, the live roster, and evacuation roll call.
- Privacy and workspace-settings milestone completed on 2026-10-08. Validation: eleven backend integration tests and browser coverage for branding/settings updates.
- Permissions cover implemented operations. Visitor deletion is still planned and has no API.
- Login history is recorded in the administrator audit log; suspicious-login notifications remain planned.
- Basic local installation and recovery are documented; shared deployment hardening remains planned.
- Transaction rollback is tested using an injected audit write failure. Full disk-exhaustion and mid-write power-loss fault testing remain planned.
- SQLite indexes cover arrival, departure, host, company and department; free-text search is substring-based rather than a full-text index.

- Biometric verification uses a disabled-by-default provider adapter. It contacts only the explicitly configured HTTPS endpoint; provider selection, credentials and production assessment remain deployment responsibilities.
- Completed foundation items do not imply production certification or completion of unchecked follow-on work.
- The original check-in/check-out, overview, text search, status filters and CSV export form the existing baseline.

CI 49320187661: backend failure in synthetic v10 migration fixture (v13 columns remained after downgrade); fixture corrected in reception batch. New workflow verification pending.

CI 49321137981: 21/22 backend tests passed; walk-in fixture lacked required active flag on queue service. Fixed in dashboard batch. New CI pending. No appointment notification sending implemented.

CI 49322027076 passed backend, unit and production build; browser selected the newly added filter instead of the arrival queue dropdown. Stable selector added. Demo journey CI added. Public HTTPS and appointment notification delivery remain outstanding.
