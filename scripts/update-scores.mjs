// Fetches Premier League fixtures and results from football-data.org and
// saves them to Supabase for the app. Runs on a schedule in GitHub Actions
// (see .github/workflows/update-scores.yml). Needs Node 18 or newer.
//
//   node scripts/update-scores.mjs            fetch and save
//   node scripts/update-scores.mjs --dry-run  fetch and print, save nothing
//   node scripts/update-scores.mjs --from-file sample.json --dry-run
//
// Environment variables (GitHub repository secrets):
//   FOOTBALL_DATA_TOKEN        your football-data.org API token
//   SUPABASE_URL               https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY  the secret key, sb_secret_... (never in the app)

import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const FROM_FILE = args.includes("--from-file") ? args[args.indexOf("--from-file") + 1] : null;
const { FOOTBALL_DATA_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const NOW = process.env.NOW ? new Date(process.env.NOW) : new Date();
const DAY = 864e5;
const PAST_DAYS = 10, AHEAD_DAYS = 21;

// The app's team names, and how football-data.org spells them.
const TEAM_NAMES = {
  "Arsenal": "Arsenal", "Aston Villa": "Aston Villa", "Bournemouth": "Bournemouth", "AFC Bournemouth": "Bournemouth",
  "Brentford": "Brentford", "Brighton & Hove Albion": "Brighton", "Brighton Hove": "Brighton", "Brighton": "Brighton",
  "Burnley": "Burnley", "Chelsea": "Chelsea", "Coventry City": "Coventry", "Coventry": "Coventry",
  "Crystal Palace": "Crystal Palace", "Everton": "Everton", "Fulham": "Fulham", "Hull City": "Hull City", "Hull": "Hull City",
  "Ipswich Town": "Ipswich", "Ipswich": "Ipswich", "Leeds United": "Leeds", "Leeds": "Leeds",
  "Leicester City": "Leicester", "Liverpool": "Liverpool", "Manchester City": "Manchester City", "Man City": "Manchester City",
  "Manchester United": "Manchester United", "Man United": "Manchester United", "Newcastle United": "Newcastle", "Newcastle": "Newcastle",
  "Nottingham Forest": "Nottingham Forest", "Nottingham": "Nottingham Forest", "Southampton": "Southampton",
  "Sunderland": "Sunderland", "Tottenham Hotspur": "Tottenham", "Tottenham": "Tottenham",
  "West Ham United": "West Ham", "West Ham": "West Ham", "Wolverhampton Wanderers": "Wolves", "Wolverhampton": "Wolves", "Wolves": "Wolves",
};
const STADIUMS = {
  "Arsenal": "Emirates Stadium", "Aston Villa": "Villa Park", "Bournemouth": "Vitality Stadium", "Brentford": "Gtech Community Stadium",
  "Brighton": "Amex Stadium", "Chelsea": "Stamford Bridge", "Coventry": "Coventry Building Society Arena", "Crystal Palace": "Selhurst Park",
  "Everton": "Hill Dickinson Stadium", "Fulham": "Craven Cottage", "Hull City": "MKM Stadium", "Ipswich": "Portman Road",
  "Leeds": "Elland Road", "Liverpool": "Anfield", "Manchester City": "Etihad Stadium", "Manchester United": "Old Trafford",
  "Newcastle": "St James' Park", "Nottingham Forest": "City Ground", "Sunderland": "Stadium of Light", "Tottenham": "Tottenham Hotspur Stadium",
};
const warned = new Set();
function teamName(t) {
  const raw = String((t && (t.name || t.shortName)) || "").replace(/\s+(A\.?F\.?C\.?|F\.?C\.?)$/i, "").replace(/^AFC\s+/i, "AFC ").trim();
  for (const cand of [raw, raw.replace(/^AFC\s+/, ""), String((t && t.shortName) || "").trim()]) if (TEAM_NAMES[cand]) return TEAM_NAMES[cand];
  if (!warned.has(raw)) { warned.add(raw); console.warn(`Unknown team "${raw}": add it to TEAM_NAMES in scripts/update-scores.mjs`); }
  return raw;
}
const slug = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const fixtureId = (ko, home, away) => `${ko.slice(0, 10)}_${slug(home)}_${slug(away)}`;
const isoZ = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "Z");
function whenText(ko, home, venue) {
  const d = new Date(ko);
  const day = d.toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" }).replace(",", "");
  const time = d.toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
  const place = venue || STADIUMS[home];
  return `${day}, ${time}${place ? " · " + place : ""}`;
}

async function getMatches() {
  if (FROM_FILE) return JSON.parse(readFileSync(FROM_FILE, "utf8"));
  if (!FOOTBALL_DATA_TOKEN) throw new Error("FOOTBALL_DATA_TOKEN is not set");
  const res = await fetch("https://api.football-data.org/v4/competitions/PL/matches", { headers: { "X-Auth-Token": FOOTBALL_DATA_TOKEN } });
  if (!res.ok) throw new Error(`football-data.org answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

// ---- Supabase REST helpers (service key, bypasses the app's security rules) ----
// New-style secret keys (sb_secret_...) go only in the apikey header;
// older service_role keys also need the Authorization header.
const sbHeaders = () => (String(SUPABASE_SERVICE_ROLE_KEY).startsWith("sb_")
  ? { apikey: SUPABASE_SERVICE_ROLE_KEY, "Content-Type": "application/json" }
  : { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" });
async function sbGet(collection) {
  const out = {};
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/docs?select=id,data&collection=eq.${encodeURIComponent(collection)}`, { headers: { ...sbHeaders(), Range: `${from}-${from + 999}` } });
    if (!res.ok) throw new Error(`Supabase read failed (${res.status}): ${await res.text()}`);
    const rows = await res.json();
    for (const r of rows) out[r.id] = r.data;
    if (rows.length < 1000) return out;
  }
}
async function sbUpsert(rows) {
  for (let i = 0; i < rows.length; i += 200) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/docs?on_conflict=collection,id`, {
      method: "POST", headers: { ...sbHeaders(), Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows.slice(i, i + 200)),
    });
    if (!res.ok) throw new Error(`Supabase write failed (${res.status}): ${await res.text()}`);
  }
}
async function sbDelete(collection, ids) {
  for (const id of ids) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/docs?collection=eq.${collection}&id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: sbHeaders() });
    if (!res.ok) throw new Error(`Supabase delete failed (${res.status}): ${await res.text()}`);
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const json = await getMatches();
  const matches = (json.matches || []).map((m) => {
    const home = teamName(m.homeTeam), away = teamName(m.awayTeam), ko = isoZ(m.utcDate);
    const ft = (m.score && m.score.fullTime) || {};
    const scorers = Array.isArray(m.goals) ? m.goals.filter((g) => !/own/i.test(g.type || "")).map((g) => g.scorer && g.scorer.name).filter(Boolean) : [];
    return { id: fixtureId(ko, home, away), home, away, ko, status: m.status, hg: ft.home, ag: ft.away, venue: m.venue || null, scorers };
  });
  if (!matches.length) throw new Error("No matches came back from football-data.org");

  const t = NOW.getTime();
  const inWindow = (m) => Date.parse(m.ko) >= t - PAST_DAYS * DAY && Date.parse(m.ko) <= t + AHEAD_DAYS * DAY;
  const dropped = new Set(["POSTPONED", "CANCELLED", "SUSPENDED", "AWARDED"]);
  const live = new Set(["IN_PLAY", "PAUSED", "LIVE"]);

  const fixtures = {}, results = {}, removeFixtures = [];
  for (const m of matches.filter(inWindow)) {
    if (dropped.has(m.status)) { removeFixtures.push(m.id); continue; }
    fixtures[m.id] = { home: m.home, away: m.away, ko: m.ko, when: whenText(m.ko, m.home, m.venue) };
    if ((m.status === "FINISHED" || live.has(m.status)) && m.hg != null && m.ag != null)
      results[m.id] = { home: m.home, away: m.away, hg: m.hg, ag: m.ag, status: m.status === "FINISHED" ? "final" : "live", scorers: m.scorers, ko: m.ko };
  }

  // League table worked out from every finished game this season
  const tab = {};
  const row = (n) => (tab[n] ||= { n, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, form: [] });
  for (const m of matches) { row(m.home); row(m.away); }
  for (const m of matches.filter((x) => x.status === "FINISHED" && x.hg != null).sort((a, b) => Date.parse(a.ko) - Date.parse(b.ko))) {
    const h = row(m.home), a = row(m.away);
    h.p++; a.p++; h.gf += m.hg; h.ga += m.ag; a.gf += m.ag; a.ga += m.hg;
    if (m.hg > m.ag) { h.w++; a.l++; h.form.unshift("W"); a.form.unshift("L"); }
    else if (m.hg < m.ag) { a.w++; h.l++; h.form.unshift("L"); a.form.unshift("W"); }
    else { h.d++; a.d++; h.form.unshift("D"); a.form.unshift("D"); }
  }
  const teams = Object.values(tab)
    .sort((x, y) => (y.w * 3 + y.d) - (x.w * 3 + x.d) || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || x.n.localeCompare(y.n))
    .map((r) => [r.n, r.p, r.w, r.d, r.l, r.gf, r.ga, r.form.slice(0, 5).join("")]);

  if (DRY && !SUPABASE_URL) {
    console.log(JSON.stringify({ fixtures, results, removeFixtures, table: teams }, null, 2));
    return;
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");

  // Only write what changed, so phones aren't told to refresh for nothing
  const [oldFx, oldRes, oldTable] = await Promise.all([sbGet("fixtures"), sbGet("results"), sbGet("table")]);
  const stamp = isoZ(NOW);
  const writes = [];
  for (const [id, d] of Object.entries(fixtures)) if (!same(oldFx[id], d)) writes.push({ collection: "fixtures", id, data: d, updated_at: stamp });
  const changedResults = [];
  for (const [id, d] of Object.entries(results)) {
    const o = oldRes[id];
    if (!o || o.hg !== d.hg || o.ag !== d.ag || o.status !== d.status || !same(o.scorers, d.scorers)) {
      writes.push({ collection: "results", id, data: { ...d, updated: stamp }, updated_at: stamp });
      changedResults.push(`${d.home} ${d.hg}-${d.ag} ${d.away}${d.status === "live" ? " (live)" : ""}`);
    }
  }
  const prevTeams = oldTable.current && oldTable.current.teams;
  const tableChanged = !same(prevTeams, teams);
  if (tableChanged) writes.push({ collection: "table", id: "current", data: { teams, updated: stamp }, updated_at: stamp });
  const gone = removeFixtures.filter((id) => oldFx[id]);
  const note = changedResults.length ? `New or changed results: ${changedResults.join(", ")}` : "No new results";
  writes.push({ collection: "meta", id: "status", data: { updated: stamp, note }, updated_at: stamp });

  if (DRY) {
    console.log(`Would write ${writes.length} documents and remove ${gone.length} postponed fixtures:`);
    for (const w of writes) console.log(` ${w.collection}/${w.id}`);
    return;
  }
  await sbUpsert(writes);
  await sbDelete("fixtures", gone);
  console.log(`${note}. Fixtures written: ${writes.filter((w) => w.collection === "fixtures").length}. Table ${tableChanged ? "updated" : "unchanged"}. Postponed removed: ${gone.length}.`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
