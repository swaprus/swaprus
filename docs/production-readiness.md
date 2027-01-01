# Production readiness audit

Last checked: 1 January 2027.

## Verified live site and source
- Live website: https://www.swaprus.co.uk
- Wix Headless metaSiteId: `f251cf82-8308-4378-ab1d-6161aa4a13da`
- Wix appId: `e6ac968e-176a-4b9b-826e-c834417fd024`
- GitHub: `swaprus/swaprus`; the existing Wix pages, CSS, browser modules, and Wix configuration are mirrored here.
- The updated pages were uploaded to the existing Wix site and verified with read-only public fetches.
- GitHub Actions now runs `npm run check` on pushes and pull requests. GitHub pushes do not auto-deploy to Wix.

## Current website features
- Public home page, general marketplace, member login/registration, profiles, private messages, swap offers, support pages, admin support inbox, membership page, and bump purchase page.
- Listing form now covers 24 categories: vehicles, furniture/home, electronics/gaming, tools/outdoors, clothing/fashion, jewellery/collectables, property/housing, pets/animals, jobs/employment, services, baby/kids, sports/fitness, books/media, music/instruments, garden/DIY, business/industrial, and other.
- `SwapListings` has 70 fields, including 31 new optional category-specific attributes for property, pets, jobs, services, kids, sports, books, music, garden, and business equipment.
- Marketplace browse now includes a text search and category/type filters.
- The explicitly labelled demo vehicle is hidden from the public browse page, but remains in the CMS and has not been deleted.
- The live CMS currently contains only one listing, the demo entry. The public marketplace will therefore show its empty state until genuine members publish listings.

## Wix membership and payments
- Active Wix plans found: SwapRus Free; SwapRus Plus at £3/month; 5 bumps for £1.49; 15 bumps for £3.49; 30 bumps for £5.99.
- The Plus plan advertises 15 included listing bumps per active monthly billing period.
- Bump packs are private purchase plans accessed from the dedicated bumps page.
- Wix dashboard setup shows all five site setup items complete, including payment options. Actual paid checkout and refund paths still require end-to-end testing with a real member/payment method.

## Supabase backend
- Project: `swaprus`, region `eu-west-2`, PostgreSQL 17.12.
- Deployed Edge Functions: `swaprus-api` v12 and `swaprus-support` v6, both active.
- Features present in backend: member identity bridge, support ticket creation, private conversations/messages, swap offers, bump balance/purchase/monthly grant/use, support replies, and owner-only support inbox actions.
- RLS is enabled on the inspected public tables: `profiles`, `conversations`, `conversation_members`, `messages`, `swap_offers`, `bump_balances`, `bump_transactions`, `support_tickets`, `support_admin_keys`, and `support_ticket_replies`.
- Existing policies restrict profiles and bump balances to their owner, conversations/messages to participants, message inserts to authenticated conversation members, and swap offers to their proposer/listing owner.

## Email
- Resend domain `swaprus.co.uk` is **verified** and sending is enabled.
- The backend's configured sender is `notifications@swaprus.co.uk`.
- New support ticket and member support-reply alerts are coded to go to `jdmayo@swaprus.co.uk`.
- A dedicated new-member signup alert is not yet wired end-to-end.
- Live transactional delivery should still be tested for a new support ticket and member reply; no real customer email was sent during this audit.
- Customer confirmations, receipts, and member-to-member messages must continue to go to their relevant customer/member, not the owner inbox.

## Remaining launch checks
1. Add a trusted new-member signup notification. Wix exposes a Member Created webhook event, but registering it requires a webhook subscription mechanism or a Wix automation that has not yet been configured on this site.
2. Test new member registration and approval, profile creation, listing create/edit, category-specific fields, public browse, private chat, swap offer accept/decline/withdraw, support tickets/replies/admin actions, Plus renewal grants, bump pack purchases, bump use, and payment idempotency.
3. Confirm duplicate payment callbacks cannot grant duplicate purchased credits and each Plus billing period grants exactly 15 once.
4. Supabase security checks report leaked-password protection disabled. Enable it in Supabase Auth settings.
5. Current Edge Function catch-all handlers return HTTP 401 for a broad range of failures; improve error classification before launch.
6. Confirm Resend delivery and domain authentication with live test emails. The domain is verified, but end-to-end notification delivery was not exercised in this audit.

## Security and change boundaries
- No API keys or secret values are stored in this repository.
- Browser code may use only the Supabase publishable/anon key.
- Supabase service-role and Resend API keys belong only in server-side Edge Function secrets.
- Do not bypass Wix member verification.
- Keep private conversations and support tickets private to their participants.
- Do not make changes to CotswoldPartyCO while working on SwapRus.
