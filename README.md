# SwapRus

SwapRus is a UK marketplace where members can buy, sell, or swap almost anything. It is a general marketplace, not a vehicle-only site.

## Product rules
- Listings support **Sell**, **Swap**, or **Swap or Sell**.
- Listing forms and attributes adapt to the selected category.
- Members can privately message each other and make, accept, decline, or withdraw swap offers.
- SwapRus Plus costs **£3/month** and includes **15 listing bumps per month**.
- Separate bump packs: **5 for £1.49**, **15 for £3.49**, and **30 for £5.99**. Free members can also buy packs.
- Owner/admin alerts go to **jdmayo@swaprus.co.uk**. Customer confirmations, receipts, and member-to-member messages stay with their relevant customer/member.
- Live Wix website: **https://www.swaprus.co.uk**.

## Architecture
- Website/front end: Wix, including member login, listings collection `SwapListings`, and pricing plans.
- Backend: Supabase project `swaprus` in `eu-west-2`.
- Email: Resend via Supabase Edge Functions.
- Source control: this repository.

Deployed backend:
- `swaprus-api` v12: Wix member identity bridge, support ticket creation, private conversations/messages, swap offers, secure bump balance/purchase/monthly-grant/use actions, and deduplicated new-member signup alerts.
- `swaprus-support` v6: member support history/replies and owner-only support inbox/reply/status actions.

The deployed Edge Function source is stored under `supabase/functions/`. Keep repository source and deployed versions in sync.

## Configuration and security
- See `.env.example` for variable names only. Never commit API keys, service-role keys, Wix tokens, admin tokens, or member data.
- Browser code may use only the Supabase publishable/anon key.
- Supabase service-role and Resend API keys belong only in server-side Edge Function secrets.
- Do not bypass Wix member verification.
- Keep private conversations and support tickets private to their participants.
- CotswoldPartyCO is a separate business/site and must not be changed while working on SwapRus.

## Wix Headless website source

The current Wix-hosted website source is mirrored in this repository:
- Root `.html` files and `site.css` are the published page layer.
- `js/wix/` contains the Wix Headless browser modules.
- `wix.config.json` identifies the existing Wix site and app.
- `npm run check` validates inline scripts, Wix browser modules, and local page links; GitHub Actions runs it on pushes and pull requests.

**Publishing note:** a GitHub push does not automatically deploy to Wix. Publish changed static files to the same Wix site using the Wix Headless upload workflow; never create a second site.

## Repository map
- `supabase/functions/swaprus-api/index.ts` — deployed marketplace API.
- `supabase/functions/swaprus-support/index.ts` — deployed support/admin API.
- `docs/production-readiness.md` — audit findings and next steps.
