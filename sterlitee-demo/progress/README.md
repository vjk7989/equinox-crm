# Client progress site (https://sterlitee-progress.web.app)
1. Edit `progress/data/*.json` (checklist statuses, blockers, a new dated entry in updates.json; bump `updated` in checklist.json).
2. Run `node progress/build.mjs` (validates, copies to `public/data/`), then deploy: `firebase deploy --only hosting:progress`.
3. Read-only: static files, no forms, no analytics. Preview: `npx http-server progress/public -p 5090 -s`.
