/* Connects the predictor page to Supabase.
   The page was written for Claude's artifact runtime, which offers a small
   document database ("db") and "who is viewing" ("user"). This file provides
   the same two things on top of Supabase, plus the sign-in screen. */
(function () {
  "use strict";
  const cfg = window.APP_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const configured = cfg.supabaseUrl && cfg.supabaseAnonKey && !/YOUR-/.test(cfg.supabaseUrl + cfg.supabaseAnonKey);
  const sb = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  }) : null;
  window.SB = sb;

  /* ---------- sign-in gate ---------- */
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  let session = null, owner = false;

  function show(step) {
    const box = $("auth");
    if (!box) return;
    box.hidden = !step;
    document.body.classList.toggle("gated", !!step);
    for (const el of box.querySelectorAll("[data-step]")) el.hidden = el.dataset.step !== step;
  }
  const say = (msg) => { const m = $("authMsg"); if (m) m.textContent = msg || ""; };

  async function afterSignIn(s) {
    session = s;
    try { const { data } = await sb.rpc("is_owner"); owner = !!data; } catch (e) { owner = false; }
    const { data: prof } = await sb.from("profiles").select("name").eq("user_id", s.user.id).maybeSingle();
    if (!prof || !prof.name) { show("name"); $("authName").focus(); return; }
    finish(prof.name);
  }
  function finish(name) {
    show(null);
    const n = $("acctName"); if (n) n.value = name || "";
    const e = $("acctEmail"); if (e) e.textContent = session.user.email || "";
    resolveReady();
  }

  async function boot() {
    if (!sb) { show("setup"); return; }
    const { data } = await sb.auth.getSession();
    if (data.session) afterSignIn(data.session); else show("email");
    sb.auth.onAuthStateChange((ev, s) => {
      if (ev === "SIGNED_IN" && s && !session) afterSignIn(s);
      if (ev === "SIGNED_OUT") location.reload();
    });
  }

  let pendingEmail = "";
  document.addEventListener("submit", async (e) => {
    const f = e.target;
    if (!f.closest || !f.closest("#auth, #acct")) return;
    e.preventDefault();
    const btn = f.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    say("");
    try {
      if (f.id === "fEmail") {
        pendingEmail = $("authEmail").value.trim().toLowerCase();
        const { error } = await sb.auth.signInWithOtp({ email: pendingEmail, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        $("authSent").textContent = pendingEmail;
        show("code"); $("authCode").focus();
      } else if (f.id === "fCode") {
        const token = $("authCode").value.replace(/\D/g, "");
        const { data, error } = await sb.auth.verifyOtp({ email: pendingEmail, token, type: "email" });
        if (error) throw error;
        await afterSignIn(data.session);
      } else if (f.id === "fName" || f.id === "acct") {
        const input = f.id === "fName" ? $("authName") : $("acctName");
        const name = input.value.trim().slice(0, 40);
        if (!name) throw new Error("Please type a name.");
        const { error } = await sb.from("profiles").upsert({ user_id: session.user.id, name, updated_at: new Date().toISOString() });
        if (error) throw error;
        nameCache.delete(session.user.id);
        if (f.id === "fName") finish(name);
        else { const m = $("acctMsg"); if (m) m.textContent = "Saved."; window.dispatchEvent(new Event("names-changed")); }
      }
    } catch (err) {
      const msg = String((err && err.message) || err);
      const nice = f.id === "fEmail" && /signups not allowed|not found/i.test(msg) ? "We couldn't send a code to that email. If you've just been invited, tap the link in your invitation email first, then try again. Otherwise ask Paul to invite you."
        : f.id === "fEmail" && /api key/i.test(msg) ? "The app isn't set up correctly (check the key in config.js)."
        : f.id === "fCode" && /expired|invalid/i.test(msg) ? "That code didn't work. Check it, or go back and send a new one."
        : /rate limit|too many/i.test(msg) ? "Too many emails sent just now. Wait a few minutes and try again."
        : msg;
      if (f.id === "acct") { const m = $("acctMsg"); if (m) m.textContent = nice; } else say(nice);
    } finally { if (btn) btn.disabled = false; }
  });
  document.addEventListener("click", async (e) => {
    if (e.target.id === "authBack") { show("email"); say(""); }
    if (e.target.id === "signOut" && sb) { await sb.auth.signOut(); }
  });

  /* ---------- "db": documents stored in the docs table ---------- */
  const subs = new Map(); // collection -> Set<fn>
  let channel = null;
  const timers = {};
  const snapOf = (rows) => ({ docs: rows.map((r) => ({ id: r.id, exists: true, data: () => r.data })) });
  async function fetchCol(c) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("docs").select("id,data").eq("collection", c).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }
  function refresh(c) {
    clearTimeout(timers[c]);
    timers[c] = setTimeout(async () => {
      const fns = subs.get(c);
      if (!fns || !fns.size) return;
      try { const rows = await fetchCol(c); for (const fn of fns) fn(rows); } catch (e) { /* next refresh will retry */ }
    }, 300);
  }
  function ensureChannel() {
    if (channel) return;
    channel = sb.channel("docs-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "docs" }, (p) => {
        const c = (p.new && p.new.collection) || (p.old && p.old.collection);
        if (c) refresh(c); else for (const k of subs.keys()) refresh(k);
      })
      .subscribe();
    // phones pause connections in the background: catch up when the app returns
    document.addEventListener("visibilitychange", () => { if (!document.hidden) for (const k of subs.keys()) refresh(k); });
    setInterval(() => { if (!document.hidden) for (const k of subs.keys()) refresh(k); }, 120000);
  }
  function listen(c, fn) {
    if (!subs.has(c)) subs.set(c, new Set());
    subs.get(c).add(fn);
    ensureChannel();
    fetchCol(c).then(fn).catch(() => {});
    return () => subs.get(c).delete(fn);
  }
  const split = (path) => { const i = path.indexOf("/"); return [path.slice(0, i), path.slice(i + 1)]; };

  const db = {
    collection(c) {
      return {
        onSnapshot(cb, err) { return listen(c, (rows) => cb(snapOf(rows))); },
        async get() { return snapOf(await fetchCol(c)); },
        doc(id) { return db.doc(c + "/" + id); },
      };
    },
    doc(path) {
      const [c, id] = split(path);
      const one = (rows) => { const r = rows.find((x) => x.id === id); return { id, exists: !!r, data: () => (r ? r.data : null) }; };
      return {
        onSnapshot(cb) { return listen(c, (rows) => cb(one(rows))); },
        async get() {
          const { data, error } = await sb.from("docs").select("id,data").eq("collection", c).eq("id", id).maybeSingle();
          if (error) throw error;
          return { id, exists: !!data, data: () => (data ? data.data : null) };
        },
        async set(v) {
          const { error } = await sb.from("docs").upsert({ collection: c, id, data: v, updated_at: new Date().toISOString() });
          if (error) throw Object.assign(new Error(error.message), { code: "invalid_argument" });
          refresh(c);
        },
        async update(v) {
          const cur = await this.get();
          await this.set(Object.assign({}, cur.exists ? cur.data() : {}, v));
        },
        async delete() {
          const { error } = await sb.from("docs").delete().eq("collection", c).eq("id", id);
          if (error) throw Object.assign(new Error(error.message), { code: "invalid_argument" });
          refresh(c);
        },
      };
    },
  };

  /* ---------- "user": who is viewing, and family names ---------- */
  const nameCache = new Map();
  const palette = ["#1335a8", "#e8452c", "#137a3a", "#8a3ffc", "#b26b00", "#00798c", "#c2185b", "#5b6378"];
  function avatar(name, id) {
    const initials = (name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
    let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const col = palette[h % palette.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52"><rect width="52" height="52" rx="26" fill="${col}"/><text x="26" y="33" font-family="Arial,sans-serif" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">${initials.replace(/[<&>]/g, "")}</text></svg>`;
    return { url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), color: col };
  }
  const user = {
    async isOwner() { return owner; },
    async canEdit() { return owner; },
    async can(name) { return name === "data.write" ? true : false; },
    async id() { return session ? session.user.id : null; },
    async me() { const id = session ? session.user.id : null; const n = id ? (await this.profiles([id]))[id].name : ""; return { id, name: n, email: session ? session.user.email : null, isOwner: owner, canEdit: owner, avatarUrl: avatar(n, id || "x").url, color: avatar(n, id || "x").color }; },
    async profiles(ids) {
      ids = [...new Set([].concat(ids))];
      const need = ids.filter((i) => !nameCache.has(i));
      if (need.length) {
        const { data } = await sb.from("profiles").select("user_id,name").in("user_id", need);
        for (const i of need) nameCache.set(i, "");
        for (const r of data || []) nameCache.set(r.user_id, r.name || "");
      }
      const me = session ? session.user.id : null;
      return Object.fromEntries(ids.map((i) => { const name = nameCache.get(i) || ""; const a = avatar(name, i); return [i, { id: i, name, avatarUrl: a.url, color: a.color, email: null, isMe: i === me, guest: false, roles: null }]; }));
    },
  };

  window.claude = {
    async use(name) {
      await ready;
      return name === "db" ? db : name === "user" ? user : null;
    },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
