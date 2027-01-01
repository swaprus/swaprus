# Production readiness audit

Last checked: 1 January 2027.

## Verified live site and source
- Live website: https://www.swaprus.co.uk
- Wix Headless metaSiteId: `f251cf82-8308-4378-ab1d-6161aa4a13da`
- Wix appId: `e6ac968e-176a-4b9b-826e-c834417fd024`
- GitHub: `swaprus/swaprus`; all 44 Wix source files (pages, CSS, browser modules and config) are mirrored in the repository.
- Updated pages were uploaded to the existing Wix site and verified with read-only public fetches.
- GitHub Actions runs `npm run check` on pushes and pull requests. GitHub pushes do not auto-deploy to Wix.

## Current website features
- Public home page, general marketplace, member login/registration, profiles, private messages, swap offers, support pages, admin support inbox, membership page, and bump purchase page.
- Listing form now covers 24 categories: vehicles, furniture/home, electronics/gaming, tools/outdoors, clothing/fashion, jewellery/collectables, property/housing, pets/animals, jobs/employment, services, baby/kids, sports/fitness, books/media, music/instruments, garden/DIY, business/industrial, and other.
- `SwapListings` has 70 fields, including 31 new optional category-specific attributes for property, pets, jobs, services, kids, sports, books, music, garden, and business equipment.
- Marketplace browse includes text search and category/type filters.
- The explicitly labelled demo vehicle is hidden from public browse, but remains in the CMS and has not been deleted.
- The live CMS currently contains only one listing, the demo entry. The public marketplace will therefore show its empty state until genuine members publish listings.

## Wix membership and payments
- Active Wix plans found: SwapRus Free; SwapRus Plus at £3/month; 5 bumps for £1.49; 15 bumps for £3.49; 30 bumps for £5.99.
- The Plus plan advertises 15 included listing bumps per active monthly billing period.
- Bump packs are private purchase plans accessed from the dedicated bumps page.
- Wix dashboard setup shows all five site setup items complete, including payment options. Actual paid checkout and refund paths still require end-to-end testing with a real member/payment method.

## Supabase backend
- Project: `swaprus`, region `eu-west-2`, PostgreSQL 17.12.
- Deployed Edge Functions: `swaprus-api` v13 and `swaprus-support` v7, both active and configured to verify Wix member tokens inside the function.
- Features present: member identity bridge, support ticket creation, private conversations/messages, swap offers, bump balance/purchase/monthly grant/use, support replies, owner-only support inbox actions, and deduplicated new-member notifications.
- New-member alerts are triggered when a newly approved Wix member first visits their profile (or first uses a backend member feature). Only members created within the previous 7 days are notified; a private, RLS-protected dedupe table prevents repeat alerts.
- Edge Function error handling now returns 401 for failed Wix authentication and a generic 500 for unexpected backend errors, instead of misreporting all failures as 401.
- RLS is enabled on inspected public tables: `profiles`, `conversations`, `conversation_members`, `messages`, `swap_offers`, `bump_balances`, `bump_transactions`, `support_tickets`, `support_admin_keys`, `support_ticket_replies`, and `member_signup_notifications`.
- The signup dedupe table has no anon/authenticated policies; it is accessed only by the service-role Edge Functions.

## Email
- Resend domain `swaprus.co.uk` is **verified** and sending is enabled.
- The backend sender is `notifications@swaprus.co.uk`.
- New member signup alerts, new support ticket alerts, and member support-reply alerts are coded to go to `jdmayo@swaprus.co.uk`.
- No real customer email or new-member event was generated during this audit, so end-to-end delivery remains unverified.
- Customer confirmations, receipts, and member-to-member messages must continue to go to their relevant customer/member, not the owner inbox.

## Remaining launch checks
1. Test a newly approved member's first profile visit and confirm the signup notification arrives at the owner inbox.
2. Test a new support ticket and member reply and confirm both notifications arrive at the owner inbox.
3. Test member registration and approval, profile creation, listing create/edit, category-specific fields, public browse, private chat, swap offer accept/decline/withdraw, support/admin actions, Plus renewal grants, bump pack purchases, bump use, and payment idempotency.
4. Confirm duplicate payment callbacks cannot grant duplicate purchased credits and each Plus billing period grants exactly 15 once.
5. Supabase security checks still report leaked-password protection disabled. Enable it in Supabase Auth settings.
6. Actual paid checkout and refund paths still need end-to-end testing with a real member/payment method.

## Security and change boundaries
- No API keys or secret values are stored in this repository.
- Browser code may use only the Supabase publishable/anon key.
- Supabase service-role and Resend API keys belong only in server-side Edge Function secrets.
- Do not bypass Wix member verification.
- Keep private conversations and support tickets private to their participants.
- Do not make changes to CotswoldPartyCO while working on SwapRus.
