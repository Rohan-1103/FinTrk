-- SPEC 36. Apply after 001-014. No financial schema or budget-period changes.
begin;
alter table fintrk.recurring_rules force row level security;
alter table fintrk.recurring_occurrences force row level security;
alter table fintrk.notification_preferences force row level security;
alter table fintrk.notifications force row level security;
alter table fintrk.google_sheets force row level security;

-- Preserve anonymous aggregate quota reservations to prevent delete/recreate abuse,
-- but erase the account owner and request linkage in the same deletion transaction.
create function fintrk.anonymize_deleted_ai_usage() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update fintrk.ai_usage set revision=revision+1,state=jsonb_set(state,'{events}',
  coalesce((select jsonb_agg(case when item->>'owner'=old.id then
   (item-'owner'-'requestId')||jsonb_build_object('owner','deleted-account') else item end)
   from jsonb_array_elements(state->'events') item),'[]'::jsonb))
;
 return old;
end $$;
create trigger erase_account_ai_link before delete on fintrk.guest_sessions
for each row when(old.user_id is not null) execute function fintrk.anonymize_deleted_ai_usage();
revoke all on function fintrk.anonymize_deleted_ai_usage() from public,anon,authenticated;
-- Also unlink pre-migration events whose account/guest owner no longer exists.
update fintrk.ai_usage set revision=revision+1,state=jsonb_set(state,'{events}',
 coalesce((select jsonb_agg(case when item->>'owner' ~ '^[a-f0-9]{64}$'
  and not exists(select 1 from fintrk.guest_sessions where id=item->>'owner') then
  (item-'owner'-'requestId')||jsonb_build_object('owner','deleted-account') else item end)
  from jsonb_array_elements(state->'events') item),'[]'::jsonb));

-- Re-check ownership inside the service-only CAS write as well: a request that
-- was authorized just before deletion must not reintroduce the deleted owner.
create or replace function public.fintrk_ai_usage(p_operation text,p_revision bigint default 0,p_state jsonb default '{"events":[]}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;changed integer;sanitized jsonb;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise insufficient_privilege;end if;
 if p_operation='read' then select jsonb_build_object('revision',revision,'state',state) into result from fintrk.ai_usage where singleton;return result;end if;
 if p_operation<>'save' or jsonb_typeof(p_state->'events') is distinct from 'array' then raise check_violation;end if;
 perform singleton from fintrk.ai_usage where singleton for update;
 if not exists(select 1 from fintrk.ai_usage where singleton and revision=p_revision) then return 'false'::jsonb;end if;
 sanitized:=jsonb_set(p_state,'{events}',coalesce((select jsonb_agg(case
  when item->>'owner' ~ '^[a-f0-9]{64}$' and not exists(select 1 from fintrk.guest_sessions where id=item->>'owner') then
   (item-'owner'-'requestId')||jsonb_build_object('owner','deleted-account') else item end)
  from jsonb_array_elements(p_state->'events') item),'[]'::jsonb));
 update fintrk.ai_usage set state=sanitized,revision=revision+1 where singleton and revision=p_revision;
 get diagnostics changed=row_count;return to_jsonb(changed=1);
end $$;
revoke all on function public.fintrk_ai_usage(text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_ai_usage(text,bigint,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
