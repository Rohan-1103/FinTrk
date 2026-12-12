-- SPEC 31: encrypted, account-only Google authorization and workbook metadata.
begin;
create table fintrk.google_sheets(guest_id text primary key references fintrk.guest_sessions(id) on delete cascade,data text,lease_token text,lease_until timestamptz not null default '-infinity');
alter table fintrk.google_sheets enable row level security;
create policy sheets_account_owner on fintrk.google_sheets to authenticated using(guest_id=fintrk.current_guest() and exists(select 1 from fintrk.guest_sessions s where s.id=guest_id and s.user_id=(auth.jwt()->>'sub')::uuid)) with check(guest_id=fintrk.current_guest() and exists(select 1 from fintrk.guest_sessions s where s.id=guest_id and s.user_id=(auth.jwt()->>'sub')::uuid));
grant select,insert,update,delete on fintrk.google_sheets to authenticated;
create function public.fintrk_sheets(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest();value text;
begin
 perform id from fintrk.guest_sessions where id=g and user_id=(auth.jwt()->>'sub')::uuid for update;
 if not found then raise exception using errcode='PT404',message='Authenticated account required';end if;
 if p_operation='read' then select data into value from fintrk.google_sheets where guest_id=g;return coalesce(to_jsonb(value),'null'::jsonb);end if;
 if p_operation='acquire' then
  insert into fintrk.google_sheets(guest_id) values(g) on conflict do nothing;
  update fintrk.google_sheets set lease_token=p_payload->>'token',lease_until=now()+interval '5 minutes' where guest_id=g and lease_until<=now();
  if not found then raise exception using errcode='PT409',message='Sheets operation running';end if;
  select data into value from fintrk.google_sheets where guest_id=g;return coalesce(to_jsonb(value),'null'::jsonb);
 end if;
 if p_operation='save' then
  update fintrk.google_sheets set data=p_payload->>'data',lease_until=now()+interval '5 minutes' where guest_id=g and lease_token=p_payload->>'token' and lease_until>now();
  if not found then raise exception using errcode='PT409',message='Sheets lease expired';end if;return 'true'::jsonb;
 end if;
 if p_operation='release' then update fintrk.google_sheets set lease_token=null,lease_until='-infinity' where guest_id=g and lease_token=p_payload->>'token';return 'true'::jsonb;end if;
 raise exception using errcode='23514',message='Invalid Sheets operation';
end $$;
revoke all on function public.fintrk_sheets(text,jsonb) from public,anon;
grant execute on function public.fintrk_sheets(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
