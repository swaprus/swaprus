-- Private idempotency ledger for owner notifications when a new Wix member first uses SwapRus.
-- No anon/authenticated policies are added; Edge Functions use the service-role key only.
create table if not exists public.member_signup_notifications (
  wix_member_id text primary key,
  notified_at timestamptz not null default now()
);

alter table public.member_signup_notifications enable row level security;
revoke all on table public.member_signup_notifications from anon, authenticated;
