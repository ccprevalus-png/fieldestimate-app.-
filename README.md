# FieldEstimate — working prototype

A functional prototype of the three MVP screens from the product spec: estimate builder, takeoff (plan upload + scaling + measuring), and client proposal view. It's a real backend, not a mockup — data persists in a local SQLite file.

## Requirements

Node.js 22.5 or newer (uses the built-in `node:sqlite` module, so there is nothing to `npm install`).

## Run it

```
node server.js
```

Then open http://localhost:3000 in a browser. You'll land on the login page.

A demo account is seeded automatically on first run:
- Email: `demo@fieldestimate.test`
- Password: `demo1234`

It comes with one seeded project ("Maple St. kitchen remodel"). Or click "Create one" on the login page to sign up your own company account — each company only ever sees its own projects.

Data is stored in `data/fieldestimate.db` and uploaded plans in `data/uploads/`, both created automatically next to `server.js`. Delete the `data/` folder to reset everything, including all accounts, to a clean slate.

## What's real vs. stubbed

Real: account signup/login/logout with hashed passwords and cookie sessions, per-company data isolation (verified: one company can never see or fetch another's projects, even by guessing an ID), project CRUD, line items, live subtotal/markup/tax/total calculation, plan upload (PDF via pdf.js, or PNG/JPG), click-to-set scale, linear and count measurement tools, sending measurements to the estimate as line items, and the proposal view pulling live totals.

Stubbed for this prototype: e-signature capture (Accept and sign just flips a status flag), password reset / email verification, and billing (no Stripe yet — that's a Phase 2 roadmap item).

## Known limitations (by design, for this pass)

- One active plan per project — uploading a new plan replaces the old one and clears its measurements.
- Measurement markers on the takeoff canvas aren't re-drawn on page reload (only the logical measurement records persist, not their on-plan coordinates); the measurements list on the right is the source of truth.
- Sessions are simple cookie tokens stored in SQLite (30-day expiry) — solid for a single-server prototype, but a production deploy behind HTTPS should also set the `Secure` cookie flag (not set here since local dev is plain HTTP).
- Uploaded plan files under `/uploads/` are served without an auth check in this pass — fine for local/private use, but should be locked down before any public deployment.
- pdf.js is loaded from a CDN for PDF rendering, so PDF plan upload requires an internet connection; PNG/JPG plans work fully offline.
- This is a single Node process with a local SQLite file — it runs wherever you start it, but isn't deployed anywhere public. To make it reachable on the internet you'd host it (Render, Railway, Fly.io, a VPS, etc.) behind HTTPS.

## Next steps toward the full MVP

Add the `Secure` cookie flag and an auth check on `/uploads/`, replace the CDN pdf.js include with a bundled copy if offline use matters, persist measurement coordinates so the takeoff canvas redraws prior work on reload, and add Stripe billing per the product spec's subscription tiers.
