-- Android 04. Apply after 001–015. Existing amounts and timestamps require no rewrite.
begin;

create table fintrk.ledger_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  minor_unit_digits integer not null default 2 check (minor_unit_digits between 0 and 4),
  reporting_time_zone text not null default 'Asia/Kolkata'
);
alter table fintrk.ledger_settings enable row level security;
alter table fintrk.ledger_settings force row level security;
revoke all on fintrk.ledger_settings from public,anon,authenticated;
insert into fintrk.ledger_settings(user_id) select id from auth.users;

create function fintrk.ledger_settings_json(p_user uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('currency',currency,'minorUnitDigits',minor_unit_digits,
    'reportingTimeZone',reporting_time_zone) from fintrk.ledger_settings where user_id=p_user
$$;
revoke all on function fintrk.ledger_settings_json(uuid) from public,anon,authenticated;

create function public.fintrk_get_ledger(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if p_operation is distinct from 'read' or p_payload is distinct from '{}'::jsonb
     or not public.fintrk_auth_session() then raise insufficient_privilege; end if;
  return fintrk.ledger_settings_json((auth.jwt()->>'sub')::uuid);
end $$;
revoke all on function public.fintrk_get_ledger(text,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_get_ledger(text,jsonb) to authenticated;

-- The API checks the ISO 4217 catalog before making the service-role call.
-- A concurrent legacy first use can only win with the default settings.
create function public.fintrk_configure_ledger(p_user uuid,p_currency text,p_digits integer,p_time_zone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare settings jsonb;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise insufficient_privilege; end if;
  perform id from auth.users where id=p_user and email_confirmed_at is not null for key share;
  if not found then raise exception using errcode='PT404',message='Verified account required'; end if;
  if p_time_zone is null or (p_time_zone <> 'UTC' and p_time_zone !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)+$')
    or not exists(select 1 from pg_catalog.pg_timezone_names where name=p_time_zone) then
    raise check_violation;
  end if;
  insert into fintrk.ledger_settings(user_id,currency,minor_unit_digits,reporting_time_zone)
    values(p_user,p_currency,p_digits,p_time_zone) on conflict(user_id) do nothing;
  settings:=fintrk.ledger_settings_json(p_user);
  if settings is distinct from jsonb_build_object('currency',p_currency,'minorUnitDigits',p_digits,'reportingTimeZone',p_time_zone) then
    raise exception using errcode='PT409',message='Ledger settings already selected';
  end if;
  return settings;
end $$;
revoke all on function public.fintrk_configure_ledger(uuid,text,integer,text) from public,anon,authenticated;
grant execute on function public.fintrk_configure_ledger(uuid,text,integer,text) to service_role;

create function fintrk.require_legacy_ledger(p_user uuid) returns void
language plpgsql security invoker set search_path='' as $$
begin
  insert into fintrk.ledger_settings(user_id) values(p_user) on conflict(user_id) do nothing;
  if exists(select 1 from fintrk.ledger_settings where user_id=p_user and
    (currency,minor_unit_digits,reporting_time_zone) <> ('INR',2,'Asia/Kolkata')) then
    raise exception using errcode='PT412',message='Ledger settings differ from INR and Asia/Kolkata';
  end if;
end $$;
revoke all on function fintrk.require_legacy_ledger(uuid) from public,anon,authenticated;

-- The pre-existing account_owner trigger sets NEW.user_id first.
create function fintrk.lock_legacy_owner_settings() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.user_id is not null then perform fintrk.require_legacy_ledger(new.user_id); end if;
  return new;
end $$;
revoke all on function fintrk.lock_legacy_owner_settings() from public,anon,authenticated;
create trigger ledger_owner_settings before insert on fintrk.guest_sessions
for each row execute function fintrk.lock_legacy_owner_settings();

-- The legacy financial RPCs still use paise and the India reporting calendar.
create or replace function fintrk.current_guest() returns text
language plpgsql stable security definer set search_path='' as $$
declare g text:=auth.jwt()->>'fintrk_guest'; u uuid;
begin
  if g is not null then
    if g !~ '^[a-f0-9]{64}$' then raise insufficient_privilege; end if;
    return g;
  end if;
  if not public.fintrk_auth_session() then raise insufficient_privilege; end if;
  u:=(auth.jwt()->>'sub')::uuid;
  if exists(select 1 from fintrk.ledger_settings where user_id=u and
    (currency,minor_unit_digits,reporting_time_zone) <> ('INR',2,'Asia/Kolkata')) then
    raise exception using errcode='PT412',message='Legacy ledger is unavailable for these settings';
  end if;
  return fintrk.account_id(u);
end $$;

alter function public.fintrk_migrate_guest(text,uuid) set schema fintrk;
alter function fintrk.fintrk_migrate_guest(text,uuid) rename to migrate_guest_before_ledger_settings;
create function public.fintrk_migrate_guest(p_guest text,p_user uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise insufficient_privilege; end if;
  perform id from auth.users where id=p_user and email_confirmed_at is not null for key share;
  if not found then raise exception using errcode='PT409',message='Verified account required'; end if;
  perform fintrk.require_legacy_ledger(p_user);
  return fintrk.migrate_guest_before_ledger_settings(p_guest,p_user);
end $$;
revoke all on function public.fintrk_migrate_guest(text,uuid) from public,anon,authenticated;
grant execute on function public.fintrk_migrate_guest(text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
