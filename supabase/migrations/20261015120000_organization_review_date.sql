-- Organization review date (OpenSpec change add-product-analytics, design D6).
--
-- Kyumi staff set an optional account review date per organization (in the
-- Supabase Table Editor; no member API returns it), and the backend sends one
-- `account_review_due` product event a few days before it. FastAPI owns the
-- window (ACCOUNT_REVIEW_ALERT_DAYS), the event and the send; this migration
-- stores the date and lets the notification worker cross the tenant wall to
-- claim due reminders.
--
-- Database-boundary checklist, on the email-notifications worker pattern
-- (20261014120000):
--   * persisted shape: two nullable dates on organization_plan_facts, which
--     already holds one row per organization (AFTER INSERT trigger on
--     organizations). review_alerted_for records which review date has had its
--     reminder, so moving the date re-arms it.
--   * tenant containment: unchanged. The table keeps its tenant wall; the API
--     never reads the new columns.
--   * the claim function (CLAUDE.md rule 5 exception, approved by the user on
--     2026-10-15): the reminder must read every organization's review date and
--     name, which the tenant wall forbids to the API's own login. Like the
--     notification lease functions, it runs only for the notification_worker
--     login, decides nothing but "due within the days the caller passed and
--     not yet marked", marks the claimed rows and returns them. No table grant,
--     role or policy changes.

alter table public.organization_plan_facts
  add column review_date date,
  add column review_alerted_for date;

comment on column public.organization_plan_facts.review_date is
  'Optional account review date, set by Kyumi staff. Never returned to organization members.';
comment on column public.organization_plan_facts.review_alerted_for is
  'The review date whose reminder was claimed. Clear it to send that reminder again.';

create function private.claim_due_account_reviews(p_days integer, p_batch integer)
returns table (
  org_id uuid,
  org_name text,
  review_date date,
  days_until integer
)
language plpgsql
security definer
set search_path to ''
as $$
#variable_conflict use_column
declare
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
begin
  if session_user <> 'notification_worker' then
    raise insufficient_privilege using message = 'Notification worker required';
  end if;
  if p_days is null or p_days not between 0 and 30 or p_batch is null or p_batch not between 1 and 100 then
    raise invalid_parameter_value using message = 'Invalid account review claim';
  end if;
  return query
  with candidate as (
    select fact.org_id
    from public.organization_plan_facts as fact
    join public.organizations as organization on organization.id = fact.org_id
    where organization.lifecycle_state = 'active'
      and fact.review_date between v_today and v_today + p_days
      and fact.review_alerted_for is distinct from fact.review_date
    order by fact.review_date, fact.org_id
    for update of fact skip locked
    limit p_batch
  ), claimed as (
    update public.organization_plan_facts as fact
    set review_alerted_for = fact.review_date
    from candidate
    where fact.org_id = candidate.org_id
    returning fact.org_id, fact.review_date
  )
  select
    claimed.org_id,
    organization.name,
    claimed.review_date,
    claimed.review_date - v_today
  from claimed
  join public.organizations as organization on organization.id = claimed.org_id
  order by claimed.review_date, claimed.org_id;
end;
$$;

alter function private.claim_due_account_reviews(integer, integer) owner to postgres;

revoke all on function private.claim_due_account_reviews(integer, integer)
  from public, anon, authenticated, service_role;

grant execute on function private.claim_due_account_reviews(integer, integer) to notification_worker;
