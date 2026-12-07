# Send real emails with Zoho Mail (India)

Without these settings the app prints each email to its console (outside production) instead of sending it. With them, invites and password-reset links go out from `info@vteamtech.in`, shown in the inbox as **VeeduPay**. Subjects: Account Activation (sign-up and invite), Password Reset, Added to a family. Every email ends with "Rgds, VeeduPay Team".

## One-time setup (about 10 minutes)

1. Open https://api-console.zoho.in and sign in with the Zoho account that owns `info@vteamtech.in`.
2. Click **Add Client** and choose **Self Client**, then **Create**.
3. Open the **Client Secret** tab. Note the **Client ID** and **Client Secret**. Keep them private.
4. Open the **Generate Code** tab:
   - Scope: `ZohoMail.messages.CREATE,ZohoMail.accounts.READ`
   - Time duration: 10 minutes
   - Description: `VeeduPay email`
   - Click **Create** and copy the code. It works once and expires fast, so do step 5 straight away.
5. In Terminal, in the project folder, run this (replace the three placeholders; the code goes at the end):
   ```bash
   ZOHO_CLIENT_ID=your-client-id ZOHO_CLIENT_SECRET=your-client-secret ./scripts/zoho-refresh-token.sh your-code
   ```
   The answer contains `"refresh_token":"1000...."`. Copy that value. (If it says `invalid_code`, make a new code and retry.)
6. Copy `.env.example` to `.env` if you have not already, then fill in:
   ```
   ZOHO_CLIENT_ID=...
   ZOHO_CLIENT_SECRET=...
   ZOHO_REFRESH_TOKEN=...
   ZOHO_FROM=info@vteamtech.in
   ```
   `ZOHO_ACCOUNT_ID` can stay empty; the app looks it up itself.
7. Restart: `docker compose up -d`. The app log says "Email: sending through Zoho Mail". Invite a member to test.

Never share the `.env` file or paste these values into chat; `.env` is not committed to git.
