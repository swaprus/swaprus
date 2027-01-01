# Production readiness audit

Last checked: 1 January 2027.

## Verified resources
- GitHub repository: `swaprus/swaprus`, default branch `main`, write/admin access confirmed.
- Supabase project: `swaprus`, region `eu-west-2`, healthy.
- Database: PostgreSQL 17.12.
- Edge Functions: `swaprus-api` v12 and `swaprus-support` v6, both active.
- Resend API key is configured as a Supabase Edge Function secret; its value was not read.
- Both inspected Edge Functions send owner/admin alerts to `jdmayo@swaprus.co.uk`.

## Existing database
RLS is enabled on all inspected public tables: `profiles`, `conversations`, `conversation_members`, `messages`, `swap_offers`, `bump_balances`, `bump_transactions`, `support_tickets`, `support_admin_keys`, and `support_ticket_replies`.

Existing policies restrict profiles and bump balances to their owner, conversations/messages to participants, message inserts to the authenticated sender in that conversation, and swap offers to their proposer/listing owner.

## Launch blockers / checks
1. **Resend verification is pending.** Wix DNS records were added previously, but live delivery is not confirmed. Verify the domain in Resend and test support ticket, member reply, and new-member notifications.
2. **New-member alerts are not in the inspected API function.** Add a trusted Wix registration webhook/automation and test it end-to-end; do not rely on a browser-only event.
3. **Auth hardening:** Supabase security checks report leaked-password protection disabled. Enable it in Supabase Auth settings.
4. **Error handling:** both current functions return 401 for a range of server/database errors. Improve error classification without exposing internals to customers.
5. **End-to-end Wix tests:** sign-in, category-specific listing creation, sale/swap/both modes, private chat, swap offer lifecycle, Plus monthly bump grant (15), purchased bump packs, bump refund after Wix update failure, support tickets, member replies, and admin inbox actions.
6. **Payment idempotency:** verify repeated payment confirmation cannot grant duplicate purchased credits and each Plus billing period grants exactly 15 once.
7. Keep `notifications@swaprus.co.uk` as the server-side sender only after Resend verifies the domain. Customer receipts and member-to-member messages must not be redirected to the owner inbox.

## Notes
No secrets are stored here. Wix remains the front end; this repository holds backend source and operational documentation. Do not make changes to CotswoldPartyCO.
