# CarAdventure website and dashboard

Needs Node 24 or newer. Nothing to install.

| Command | What it does |
| --- | --- |
| `npm start` | Website at http://localhost:5180/ and dashboard at http://localhost:5180/admin/. On the first run it prints a set-up link for choosing the staff sign-in. |
| `npm run demo` | The same with made-up data at http://localhost:5181/admin/. Nothing is saved. |
| `npm run reset-login` | Forgets the staff sign-in so it can be set up again. Stop the server first. Reservations and cars are kept. |
| `npm test` | Checks the booking rules, sign-in and privacy. |

Real data is in `data/fleet.db`, with a daily copy in `data/backups` (last 14 days). It holds customer details: keep it private.

Customers can add their date of birth, address and driver's licence details, with a photo, when they book. Photos are files in `data/licences`. Only signed-in staff can open them. They are not in the daily backups, so copy that folder too if you need them kept, and staff can delete each one from its reservation. Nothing is deleted automatically: agree with the client how long to keep them. If the site is hosted without this server, typed driver details are sent by email with the booking, and the customer is asked to attach the licence photo to that email themselves.

## Moving from another system or spreadsheet

Use **Import** in the dashboard. Each list is checked first and nothing is saved until you press the button. Rows already brought over are skipped, so the same file can be imported again.

1. Do a trial run: export cars, customers and bookings from the old system as CSV (in Excel: Save As, "CSV UTF-8") and import them in that order. Keep taking bookings in the old system.
2. Set a daily rate under Prices for each new model, and compare a few bookings and amounts due with the old system.
3. Choose a quiet time to switch. Stop using the old system, then start from an empty dashboard: stop the server, move `data/fleet.db` (and any `fleet.db-wal` and `fleet.db-shm`) somewhere safe, start it again and set up the sign-in. This matters because a second import adds new rows but does not update ones that changed there since the trial.
4. Export the three lists again, import them, and compare the Daily list with the old system for today and tomorrow.
5. Keep the old system readable until the client is happy, then close it. Delete the exported files, which hold customer details.

A copy of the data is saved in `data/backups` as `before-import-….db` just before every import. To undo one, stop the server and put that copy in place of `data/fleet.db` (removing `fleet.db-wal` and `fleet.db-shm` if they are there). These copies are not deleted automatically.

Not brought over: payment history (only the total paid per booking), files such as licences, and invoices.

## Going live

GitHub-linked hosts that only serve pages, such as Vercel, show the website but not the dashboard, saved bookings or stored licence photos. Those need this server.

### On Render

`render.yaml` holds the settings: a paid web service with a 1 GB permanent disk at `/var/data`.

1. Create the Render account, ideally in the client's name, and add a payment method.
2. Choose New, then Blueprint, connect GitHub and pick this repo. Check the price shown, then apply.
3. When the service is live, open its Logs, find the line starting `Dashboard:` and open that link to choose the staff sign-in. Do this straight away and keep the link private. It stops working once the sign-in is set up.
4. Make a test booking with a made-up licence picture, check it in the dashboard, then press Restart service in Render and check it is still there.
5. Point the client's web address at Render, and retire the old copy so customers don't book there.

Each push to `main` runs the tests and then updates the live site, which is offline for a few seconds. Render saves a copy of the disk every day and keeps it for seven days. The copy includes licence photos, so a deleted photo can remain there until that copy expires.

Never run this on a free plan or without the disk: everything would be lost at each restart.

### On another host

The dashboard needs a host that runs Node and keeps files between restarts, behind HTTPS. Set `HOST`, `PORT`, `DATA_DIR` (a permanent folder) and `TRUST_PROXY=1` (only when a web server in front adds HTTPS and sets `X-Forwarded-For` and `X-Forwarded-Proto`).
