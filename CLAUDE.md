# Premier League Predictor

A family Premier League prediction game. Family members predict scores, the app makes its own picks, and a leaderboard keeps score. It's an installable web app (PWA) hosted on GitHub Pages, with Supabase for sign-in and data, and a GitHub Actions job that fetches scores from football-data.org.

Live site: https://pabloharper.github.io/pl-predictor-app/
Supabase project: ruxhiwlurceegbatibfn (https://ruxhiwlurceegbatibfn.supabase.co)

## How it fits together

| File | Role |
|---|---|
| `index.html` | The whole app: UI, prediction model, tabs, leaderboard. One big file with inline CSS and JS. |
| `app-adapter.js` | Sign-in screen (email + 6-digit code) and a small adapter that gives the page a Firestore-like `db` and a `user` API on top of Supabase, exposed as `window.claude.use("db" / "user")`. The page was first written as a Claude artifact, which is why it uses that interface. Keep the interface stable rather than rewriting the page's data calls. |
| `config.js` | Supabase URL and **publishable** key (public by design). Never put the secret key here. |
| `supabase.js` | Vendored supabase-js UMD build (v2.120.0). |
| `sw.js` | Service worker, network-first. **Bump `VERSION` whenever any app file changes**, or phones keep the old copy. |
| `manifest.webmanifest`, `icons/` | Installability. |
| `supabase/schema.sql` | Tables, row-level security, kick-off lock trigger, reveal function. Safe to re-run. |
| `supabase/reveal-picks.sql` | Same reveal rules as section 7 of schema.sql, for applying on its own. |
| `scripts/update-scores.mjs` | Fetches PL matches from football-data.org, works out the table, writes to Supabase via REST with the secret key. Supports `--dry-run` and `--from-file sample.json`. |
| `.github/workflows/update-scores.yml` | Runs the updater every 30 min, 11:00 to 23:30 UTC, plus a manual Run workflow button. |

## Data model

Everything lives in one table, `public.docs (collection, id, data jsonb)`:
- `fixtures/<id>`: `{home, away, ko, when}`
- `results/<id>`: `{home, away, hg, ag, status: "final"|"live", scorers[], ko, updated}`
- `table/current`: `{teams: [[name, P, W, D, L, GF, GA, form]], updated}`, with form newest first
- `meta/status`: `{updated, note}`
- `preds/<id>`: the app's own prediction, frozen before kick-off. Only the owner's browser writes these.
- `picks/<user uuid>`: `{p: {<fixture id>: {hg, ag, at}}}`, one document per person.

Other tables: `profiles (user_id, name)` for leaderboard names, and `owners (user_id)`.

Fixture id = UTC kick-off date `YYYY-MM-DD` + `_` + slug(home) + `_` + slug(away). Slug = lowercase, accents removed, runs of other characters replaced with `-`. Team names must match the app's names exactly (Arsenal, Aston Villa, Bournemouth, Brentford, Brighton, Chelsea, Coventry, Crystal Palace, Everton, Fulham, Hull City, Ipswich, Leeds, Liverpool, Manchester City, Manchester United, Newcastle, Nottingham Forest, Sunderland, Tottenham). The updater maps football-data.org names in `TEAM_NAMES`.

## Security rules (enforced in the database, not just the UI)

- Only signed-in, invited users can read anything. Sign-ups are disabled, so people are invited from the Supabase dashboard.
- Each person can only write their own `picks/<their uuid>` document.
- Trigger `lock_picks` ignores changes to picks for games that have kicked off, and stamps each pick with server time.
- Other people's picks are hidden until kick-off: the docs select policy only returns your own picks document, and `revealed_picks()` (security definer) returns everyone's picks for started games only. The page merges both (`OWN`, `REV` → `ALL`).
- `service_role` needs explicit table grants on newer Supabase projects (already in schema.sql).

## Working on it

- Deploy = commit and push to `main`. GitHub Pages republishes in about a minute. Remember to bump `VERSION` in `sw.js`.
- Database changes = SQL run by hand in the Supabase SQL Editor. Keep `schema.sql` up to date and re-runnable.
- Test the updater locally without writing anything: `FOOTBALL_DATA_TOKEN=... node scripts/update-scores.mjs --dry-run`.
- Test UI changes with Playwright against a local copy, stubbing `supabase.js` with a fake client, rather than against the live project.
- Sign-in emails go through Brevo SMTP (configured in Supabase). Brevo's authorised-IP blocking for SMTP must stay switched off.
- Secrets live only in GitHub Actions secrets: `FOOTBALL_DATA_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (holds the `sb_secret_` key).

## Known limits

- Team ratings and player data inside `index.html` are a snapshot from 25 Nov 2026. The table, form, fixtures and results update automatically, but ratings need refreshing for next season, and promoted clubs need adding to `TEAM_NAMES`.
- football-data.org's free plan can lag live scores, and may not include goalscorers.

## Owner's preferences

Paul (owner) prefers plain, warm language in anything user-facing: no em dashes, nothing that sounds robotic.
