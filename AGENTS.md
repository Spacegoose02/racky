# Agents working on Racky

Start with [Handoff.md](Handoff.md): decisions, layout, status and what to do next.

- `npm test` must pass before you hand back work. Add tests in `server/test/` for new endpoints.
- Logic goes in `server/src/services/`; routes in `server/src/app.ts` stay thin.
- Schema changes: append a migration in `server/src/db.ts`. Never edit an old one.
- Update the Status and Next up sections of Handoff.md when you finish something.
