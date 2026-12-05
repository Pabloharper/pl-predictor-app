# Premier League Predictor

A family Premier League prediction app. Everyone predicts the scores, the app makes its own picks, and a leaderboard keeps the tally. It installs on Android and iPhone straight from the browser, with no app store involved, and it costs nothing to run.

**How it fits together**

| Part | What it does | Service (all free) |
|---|---|---|
| The app (`index.html` and friends) | What everyone sees and installs | GitHub Pages |
| Sign-in, picks, leaderboard | Invite-only accounts and the shared database | Supabase |
| Scores and fixtures | Fetched every 30 minutes from 11:00 to 23:30 | football-data.org, run by GitHub Actions |

Setup takes about 30 to 45 minutes. Do the steps in order.

---

## 1. Create the database (Supabase)

1. Sign up at **supabase.com** and create a **New project**. Pick the London region (`eu-west-2`) and save the database password somewhere safe.
2. When it's ready, open **SQL Editor → New query**, paste in the whole of `supabase/schema.sql` and press **Run**. You should see "Success. No rows returned".
3. Make sign-in invite-only: **Authentication → Sign In / Providers**, then turn **off** "Allow new users to sign up". Leave **Email** turned on.
4. Make the sign-in email include a code. This matters on iPhone, because an app installed on the home screen can't receive a sign-in link:
   **Authentication → Emails → Magic Link** template. Replace the body with:
   ```html
   <h2>Your Predictor sign-in code</h2>
   <p>Your code is <strong style="font-size:24px">{{ .Token }}</strong></p>
   <p>Or <a href="{{ .ConfirmationURL }}">tap here to sign in</a> in this browser.</p>
   ```

5. **Let Supabase send emails to your family.** Supabase's built-in email only sends to your own account, and only 2 an hour. You need to plug in an email sender. Under **Authentication → Emails → SMTP Settings** (on older dashboards, **Project Settings → Authentication**), turn on **Custom SMTP** and use one of these:
   - **Your Gmail (simplest).** Turn on 2-Step Verification for your Google account, then create an **App password** at myaccount.google.com/apppasswords. In Supabase use host `smtp.gmail.com`, port `465`, your full Gmail address as the username, the 16-letter app password as the password, and your Gmail address as the sender.
   - **Brevo (free, 300 emails a day).** Sign up at brevo.com and verify your email as a sender. Under **Settings → SMTP & API → SMTP**, generate an SMTP key. In Supabase use host `smtp-relay.brevo.com`, port `587`, the SMTP login shown on that Brevo page, and the SMTP key as the password.

   Save, then check **Authentication → Rate Limits**: 30 emails an hour is plenty.

## 2. Connect the app to the database

1. In Supabase open **Project Settings → API Keys**. Copy the **Publishable key** (it starts `sb_publishable_`). Use the new keys, not the "legacy" ones, which Supabase is retiring in early 2027.
2. Your **Project URL** is `https://<your project id>.supabase.co`. The id is the code in your dashboard's web address (for example `https://ruxhiwlurceegbatibfn.supabase.co`).
3. Open `config.js` and paste them in place of `YOUR-PROJECT` and `YOUR-PUBLISHABLE-KEY`.

The publishable key is designed to be public. The database's security rules decide what it can do. **Never** put the secret key (`sb_secret_…`) in `config.js`.

## 3. Get a football data key

1. Register at **football-data.org** (the free plan covers the Premier League).
2. Your API token arrives by email. Keep it for step 4.

## 4. Put it on GitHub

1. Create a new **public** repository on GitHub, for example `predictor`. GitHub Pages is free for public repos. Nothing secret lives in the code, because the secrets go in step 4.3.
2. Upload everything in this folder, including the hidden `.github` folder and `.nojekyll` file. Using Git is the easiest way:
   ```bash
   cd pl-predictor-app
   git init -b main
   git add -A
   git commit -m "Predictor app"
   git remote add origin https://github.com/YOUR-USERNAME/predictor.git
   git push -u origin main
   ```
3. **Settings → Secrets and variables → Actions → New repository secret.** Add these three:
   - `FOOTBALL_DATA_TOKEN`: your football-data.org token
   - `SUPABASE_URL`: the Project URL from step 2
   - `SUPABASE_SERVICE_ROLE_KEY`: from Supabase **Project Settings → API Keys**, the **Secret key** (`sb_secret_…`, click the eye to reveal, then copy)
4. **Settings → Pages.** Under Source choose **Deploy from a branch**, then **main** and **/ (root)**, and Save. After a minute your app is live at `https://YOUR-USERNAME.github.io/predictor/`.
5. **Actions** tab → **Update scores** → **Run workflow**. After about 20 seconds it should go green, and the log says something like "New or changed results: …". From now on it runs by itself.

## 5. Tell Supabase where the app lives

**Authentication → URL Configuration**: set **Site URL** to your GitHub Pages address, for example `https://YOUR-USERNAME.github.io/predictor/`, and add the same address under **Redirect URLs**.

## 6. Invite yourself, then make yourself the owner

1. **Authentication → Users → Add user → Send invitation**, using your own email.
2. Open the app, enter your email and the code you're sent, and choose your name.
3. Back in **SQL Editor**, run this with your email address:
   ```sql
   insert into public.owners (user_id)
   select id from auth.users where email = 'you@example.com';
   ```
   As owner, your copy of the app saves the app's own predictions before each kick-off, which is what the leaderboard's "The app" row is scored on. So open the app at least once before each round.

## 7. Invite the family

For each person, go to **Authentication → Users → Add user → Send invitation**. Then tell them:

1. Open the link `https://YOUR-USERNAME.github.io/predictor/` on your phone.
2. Install it:
   - **iPhone:** in Safari, tap **Share**, then **Add to Home Screen**.
   - **Android:** in Chrome, tap **⋮**, then **Install app** (or **Add to Home screen**).
3. Open it from the home screen, type your email, then enter the 6-digit code from your inbox.

People stay signed in, so they only do this once per device.

---

## Good to know

- **Picks lock at kick-off**, and the database enforces it, so nobody can edit a pick once a game has started, whatever their phone's clock says.
- **If a sign-in email doesn't arrive**, check the junk folder first. Then check the custom email settings from step 1 (item 5), and the **Authentication → Logs** page in Supabase, which shows any sending errors.
- **Scores** on football-data.org's free plan can lag the live action a little. Results land within one or two update cycles after full time.
- **Schedule times** in `.github/workflows/update-scores.yml` are in UTC, which is UK time in winter and one hour behind in summer. Edit the `cron` line to change them.
- **Keeping things awake.** Supabase pauses free projects after a week with no activity, but the score updates keep it active. GitHub switches off schedules in public repos after 60 days with no commits, and emails you first. One click in the Actions tab turns it back on.
- **Updating the app.** After changing any file, push it to GitHub and change `VERSION` in `sw.js` (for example to `"v2"`), so phones pick up the new copy.
- **Team ratings and player data** inside `index.html` are a snapshot from late November 2026. The league table, form, fixtures and results all update automatically. The deeper team strength numbers don't. For next season the snapshot needs refreshing, and promoted clubs need adding to `TEAM_NAMES` in `scripts/update-scores.mjs`.
- **Testing the updater** on your own computer without saving anything:
  ```bash
  FOOTBALL_DATA_TOKEN=yourtoken node scripts/update-scores.mjs --dry-run
  ```

## Files

```
index.html                 the app
app-adapter.js             sign-in, and the link between the app and Supabase
config.js                  your Supabase address and public key (step 2)
supabase.js                Supabase's JavaScript library (v2.120.0)
manifest.webmanifest, sw.js, icons/   what makes it installable
supabase/schema.sql        database tables and security rules (step 1)
scripts/update-scores.mjs  the score fetcher
.github/workflows/update-scores.yml  runs the fetcher on a schedule
```
