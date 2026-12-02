# Turning on sync (Supabase, free tier, about 5 minutes)

Sync stores one private copy of your planner in a Supabase database. You sign in with a 6-digit code sent to your email.

## 1. Create a project
1. Go to https://supabase.com, sign up (free), and click **New project**.
2. Set the name to `day-planner`, pick the region closest to you, and choose a database password. Save the password somewhere: the app doesn't need it, but you may need it to manage the database later.
3. Wait about a minute for the project to finish setting up.

## 2. Create the table
1. In the left sidebar, open **SQL Editor** → **New query**.
2. Paste in the contents of [`supabase/schema.sql`](supabase/schema.sql) and click **Run**. It should report "Success. No rows returned".

## 3. Make the sign-in email contain a code
By default Supabase emails a link, but the app needs the code. A code also works inside the home-screen app on your phone, where a link would open in the browser instead.

1. Go to **Authentication** → **Emails** (under "Notifications" / "Templates").
2. Open the **Magic Link** template. Replace the message body with:
   ```html
   <h2>Your Day Planner sign-in code</h2>
   <p style="font-size:28px;letter-spacing:4px"><b>{{ .Token }}</b></p>
   <p>The code expires in 1 hour.</p>
   ```
3. Do the same for the **Confirm signup** template, which is what new accounts receive on their first sign-in. Save both.

## 4. Send me two values
Go to **Project Settings** → **API Keys** (or **Data API**) and copy:
- the **Project URL**, which looks like `https://abcdefgh.supabase.co`
- the **anon / publishable** key, a long string starting with `eyJ…` or `sb_publishable_…`

Both are meant to be public: they ship inside the app, and your data is protected by the row-level security rules from step 2. **Never share the `service_role` / secret key.**

## 5. After you've signed in on all your devices: lock it down
Anyone who finds the app's URL could otherwise create an account on your Supabase project. Once you're signed in on your phone and laptop:

**Authentication** → **Sign In / Providers** → turn **off** "Allow new users to sign up".

You stay signed in on your devices. To add a new device later, sign in with the same email; that still works with sign-ups switched off.
