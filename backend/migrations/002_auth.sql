-- Apply after 001_supabase.sql. Supabase supplies auth.users and auth.sessions.
begin;
create function fintrk.account_id(user_id uuid) returns text
language sql immutable strict security invoker set search_path='' as $$
  select encode(sha256(convert_to('account:' || user_id::text,'UTF8')),'hex')
$$;
create function public.fintrk_auth_session() returns boolean
language plpgsql stable security definer set search_path='' as $$
declare claims jsonb := auth.jwt();
begin
  if claims->>'fintrk_guest' is not null then return false; end if;
  return exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id
    where s.id=(claims->>'session_id')::uuid and s.user_id=(claims->>'sub')::uuid
      and (s.not_after is null or s.not_after>now()) and u.email_confirmed_at is not null);
exception when invalid_text_representation then return false;
end $$;
revoke all on function public.fintrk_auth_session() from public,anon;
grant execute on function public.fintrk_auth_session() to authenticated;

create or replace function fintrk.current_guest() returns text
language plpgsql stable security invoker set search_path='' as $$
declare g text := auth.jwt()->>'fintrk_guest';
begin
  if g is not null then
    if g !~ '^[a-f0-9]{64}$' then raise exception using errcode='42501',message='Invalid guest'; end if;
    return g;
  end if;
  if not public.fintrk_auth_session() then raise exception using errcode='42501',message='Active verified account session required'; end if;
  return fintrk.account_id((auth.jwt()->>'sub')::uuid);
end $$;

alter table fintrk.guest_sessions add column user_id uuid unique references auth.users(id) on delete cascade;
alter table fintrk.guest_sessions add constraint account_owner_id check(user_id is null or id=fintrk.account_id(user_id));
create function fintrk.set_account_owner() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if auth.jwt()->>'role'='service_role' then return new; end if;
  if auth.jwt()->>'fintrk_guest' is null then
    if not public.fintrk_auth_session() then raise exception using errcode='42501',message='Active account session required'; end if;
    new.user_id := (auth.jwt()->>'sub')::uuid;
  else new.user_id := null;
  end if;
  return new;
end $$;
create trigger account_owner before insert on fintrk.guest_sessions for each row execute function fintrk.set_account_owner();
drop policy guest_owner on fintrk.guest_sessions;
create policy guest_owner on fintrk.guest_sessions for all to authenticated
using (id=(select fintrk.current_guest()))
with check(id=(select fintrk.current_guest()) and
  ((auth.jwt()->>'fintrk_guest' is not null and user_id is null) or
   (auth.jwt()->>'fintrk_guest' is null and user_id=(auth.jwt()->>'sub')::uuid)));

-- Auth user deletion and all account-owned financial data are one PostgreSQL
-- cascade, not a sequence of application deletes that can partially succeed.
alter table fintrk.transactions drop constraint transactions_guest_id_fkey;
alter table fintrk.transactions add foreign key(guest_id) references fintrk.guest_sessions(id) on delete cascade;
alter table fintrk.transaction_requests drop constraint transaction_requests_guest_id_fkey;
alter table fintrk.transaction_requests add foreign key(guest_id) references fintrk.guest_sessions(id) on delete cascade;
alter table fintrk.goals drop constraint goals_guest_id_fkey;
alter table fintrk.goals add foreign key(guest_id) references fintrk.guest_sessions(id) on delete cascade;
alter table fintrk.profiles drop constraint profiles_guest_id_fkey;
alter table fintrk.profiles add foreign key(guest_id) references fintrk.guest_sessions(id) on delete cascade;

create table fintrk.guest_migrations (
  guest_id text primary key check(guest_id ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade
);
alter table fintrk.guest_migrations enable row level security;
alter table fintrk.guest_migrations force row level security;
revoke all on fintrk.guest_migrations from public,anon,authenticated;

create function public.fintrk_migrate_guest(p_guest text,p_user uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare destination text := fintrk.account_id(p_user); previous uuid; tab text; conflict boolean;
begin
  if p_guest !~ '^[a-f0-9]{64}$' or not exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null) then
    raise exception using errcode='PT409',message='Invalid migration';
  end if;
  -- Lock the source first, including repeat requests racing the first transfer.
  perform id from fintrk.guest_sessions where id=p_guest and user_id is null for update;
  select user_id into previous from fintrk.guest_migrations where guest_id=p_guest;
  if found then
    if previous<>p_user then raise exception using errcode='PT409',message='Guest already migrated'; end if;
    return true;
  end if;
  if not exists(select 1 from fintrk.guest_sessions where id=p_guest and user_id is null) then
    raise exception using errcode='PT404',message='Guest not found';
  end if;
  insert into fintrk.guest_sessions(id,user_id) values(destination,p_user) on conflict(id) do nothing;
  perform id from fintrk.guest_sessions where id=destination for update;
  -- Conflicting UUIDs abort the entire transfer; identical records are skipped.
  foreach tab in array array['transactions','goals','goal_contributions'] loop
    execute format('select exists(select 1 from fintrk.%I s join fintrk.%I d on s.id=d.id where s.guest_id=$1 and d.guest_id=$2 and (to_jsonb(s)-''guest_id''-''sequence'')<>(to_jsonb(d)-''guest_id''-''sequence''))',tab,tab) into conflict using p_guest,destination;
    if conflict then raise exception using errcode='PT409',message='Conflicting record IDs'; end if;
  end loop;
  if exists(select 1 from fintrk.transaction_requests s join fintrk.transaction_requests d on s.key=d.key where s.guest_id=p_guest and d.guest_id=destination and s.payload<>d.payload) then
    raise exception using errcode='PT409',message='Conflicting retry keys';
  end if;
  insert into fintrk.transactions(sequence,guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source) overriding system value
    select sequence,destination,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source from fintrk.transactions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goals(sequence,guest_id,id,name,type,"targetPaise",period,"startDate","endDate",category) overriding system value
    select sequence,destination,id,name,type,"targetPaise",period,"startDate","endDate",category from fintrk.goals where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goal_contributions(sequence,guest_id,id,"goalId","amountPaise",date) overriding system value
    select sequence,destination,id,"goalId","amountPaise",date from fintrk.goal_contributions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  if exists(select 1 from fintrk.goal_contributions where guest_id=destination group by "goalId" having sum("amountPaise")>9007199254740991) then
    raise exception using errcode='PT409',message='Contribution total too large';
  end if;
  insert into fintrk.profiles(guest_id,"displayName","voiceLanguage") select destination,"displayName","voiceLanguage" from fintrk.profiles where guest_id=p_guest on conflict(guest_id) do nothing;
  insert into fintrk.transaction_requests(guest_id,key,payload) select destination,key,payload from fintrk.transaction_requests where guest_id=p_guest on conflict(guest_id,key) do nothing;
  insert into fintrk.guest_migrations(guest_id,user_id) values(p_guest,p_user);
  delete from fintrk.guest_sessions where id=p_guest and user_id is null;
  return true;
end $$;
revoke all on function public.fintrk_migrate_guest(text,uuid) from public,anon,authenticated;
grant execute on function public.fintrk_migrate_guest(text,uuid) to service_role;
revoke all on function fintrk.set_account_owner() from public,anon,authenticated;
revoke all on function fintrk.account_id(uuid) from public,anon;
grant execute on function fintrk.account_id(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
