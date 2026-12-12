-- SPEC 29: owner-scoped foreground alerts. No push scheduler or financial SQL calculations.
begin;
create table fintrk.notification_preferences(guest_id text primary key references fintrk.guest_sessions(id) on delete cascade,data jsonb not null check(jsonb_typeof(data)='object'));
create table fintrk.notifications(guest_id text not null references fintrk.guest_sessions(id) on delete cascade,key text not null,data jsonb not null check(jsonb_typeof(data)='object' and data->>'key'=key),primary key(guest_id,key));
alter table fintrk.notification_preferences enable row level security;
alter table fintrk.notifications enable row level security;
create policy notification_preferences_owner on fintrk.notification_preferences to authenticated using(guest_id=fintrk.current_guest()) with check(guest_id=fintrk.current_guest());
create policy notifications_owner on fintrk.notifications to authenticated using(guest_id=fintrk.current_guest()) with check(guest_id=fintrk.current_guest());
grant select,insert,update,delete on fintrk.notification_preferences,fintrk.notifications to authenticated;
create function fintrk.notification_state() returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('preferences',coalesce((select data from fintrk.notification_preferences where guest_id=fintrk.current_guest()),'{"enabled": {"budget_threshold": true, "budget_exceeded": true, "recurring_upcoming": true, "recurring_pending": true, "goal_deadline": true, "goal_completed": true, "weekly_summary": true, "monthly_summary": true, "daily_logging": false}, "budgetThresholds": [80, 90], "upcomingDays": 3, "goalDeadlineDays": 7, "dailyTime": "20:00", "browserDelivery": false}'::jsonb),'items',coalesce((select jsonb_agg(data order by key) from fintrk.notifications where guest_id=fintrk.current_guest()),'[]'::jsonb))
$$;
create function fintrk.notification_snapshot() returns jsonb language plpgsql volatile security invoker set search_path='' as $$
begin
 return fintrk.notification_state()||jsonb_build_object('records',public.fintrk_execute('list','{}'::jsonb),'goals',fintrk.goal_state(),'recurring',fintrk.recurring_state());
end $$;
create function public.fintrk_notifications(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest();item jsonb;settings jsonb;result jsonb;claimed boolean:=false;action text:=p_payload->>'action';
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found';end if;
 if p_operation='state' then return fintrk.notification_state();end if;
 if p_operation='snapshot' then return fintrk.notification_snapshot();end if;
 if p_operation='resetGuest' then delete from fintrk.notifications where guest_id=g;delete from fintrk.notification_preferences where guest_id=g;perform public.fintrk_recurring('resetGuest','{}'::jsonb);return 'true'::jsonb;end if;
 if p_operation='preferences' then
  if fintrk.notification_state()->'preferences' is distinct from p_payload->'expected' then raise exception using errcode='PT409',message='Notification preferences changed';end if;
  insert into fintrk.notification_preferences(guest_id,data) values(g,p_payload->'preferences') on conflict(guest_id) do update set data=excluded.data;
  return fintrk.notification_state();
 end if;
 if p_operation='evaluate' then
  if fintrk.notification_snapshot() is distinct from p_payload->'expected' then raise exception using errcode='PT409',message='Notification sources changed';end if;
  for item in select entry from jsonb_array_elements(p_payload->'items') as elements(entry) loop
   insert into fintrk.notifications(guest_id,key,data) values(g,item->>'key',item) on conflict(guest_id,key) do update set data=excluded.data;
  end loop;
  return fintrk.notification_state();
 end if;
 if p_operation<>'change' or action not in ('read','unread','dismiss','claim') then raise exception using errcode='23514',message='Invalid notification action';end if;
 select data into item from fintrk.notifications where guest_id=g and key=p_payload->>'key';
 if not found then raise exception using errcode='PT404',message='Notification not found';end if;
 if action='claim' then
  settings:=fintrk.notification_state()->'preferences';
  if (item->>'active')::boolean and item->>'state'='unread' and not (item->>'browserClaimed')::boolean and (settings->>'browserDelivery')::boolean and (settings->'enabled'->>(item->>'type'))::boolean and (item->>'createdAt')::timestamptz between now()-interval '5 minutes' and now() then
   claimed:=true;item:=jsonb_set(item,'{browserClaimed}','true'::jsonb);
  end if;
 else item:=jsonb_set(item,'{state}',to_jsonb(case when action='dismiss' then 'dismissed' else action end));end if;
 item:=jsonb_set(item,'{updatedAt}',to_jsonb(to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
 update fintrk.notifications set data=item where guest_id=g and key=p_payload->>'key';
 return jsonb_build_object('state',fintrk.notification_state(),'claimed',claimed);
end $$;
revoke all on function fintrk.notification_state(),fintrk.notification_snapshot(),public.fintrk_notifications(text,jsonb) from public,anon;
grant execute on function fintrk.notification_state(),fintrk.notification_snapshot(),public.fintrk_notifications(text,jsonb) to authenticated;

create or replace function public.fintrk_migrate_guest(p_guest text,p_user uuid) returns boolean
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
  foreach tab in array array['transactions','goals','goal_contributions','recurring_rules'] loop
    execute format('select exists(select 1 from fintrk.%I s join fintrk.%I d on s.id=d.id where s.guest_id=$1 and d.guest_id=$2 and (to_jsonb(s)-''guest_id''-''sequence'')<>(to_jsonb(d)-''guest_id''-''sequence''))',tab,tab) into conflict using p_guest,destination;
    if conflict then raise exception using errcode='PT409',message='Conflicting record IDs'; end if;
  end loop;
  if exists(select 1 from fintrk.transaction_requests s join fintrk.transaction_requests d on s.key=d.key where s.guest_id=p_guest and d.guest_id=destination and s.payload<>d.payload) then
    raise exception using errcode='PT409',message='Conflicting retry keys';
  end if;
  insert into fintrk.transactions(sequence,guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management) overriding system value
    select sequence,destination,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management from fintrk.transactions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goals(sequence,guest_id,id,name,type,"targetPaise",period,"startDate","endDate",category,management) overriding system value
    select sequence,destination,id,name,type,"targetPaise",period,"startDate","endDate",category,management from fintrk.goals where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goal_contributions(sequence,guest_id,id,"goalId","amountPaise",date,direction) overriding system value
    select sequence,destination,id,"goalId","amountPaise",date,direction from fintrk.goal_contributions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  if exists(select 1 from fintrk.goal_contributions where guest_id=destination group by "goalId" having sum(case when direction='withdrawal' then -"amountPaise" else "amountPaise" end)>9007199254740991) then
    raise exception using errcode='PT409',message='Contribution total too large';
  end if;
  insert into fintrk.profiles(guest_id,"displayName","voiceLanguage") select destination,"displayName","voiceLanguage" from fintrk.profiles where guest_id=p_guest on conflict(guest_id) do nothing;
  if exists(select 1 from fintrk.recurring_occurrences s join fintrk.recurring_occurrences d on s.rule_id=d.rule_id and s.due_date=d.due_date where s.guest_id=p_guest and d.guest_id=destination and s.data<>d.data) then raise exception using errcode='PT409',message='Conflicting recurring occurrence';end if;
  insert into fintrk.recurring_rules(sequence,guest_id,id,data) overriding system value select sequence,destination,id,data from fintrk.recurring_rules where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.recurring_occurrences(guest_id,rule_id,due_date,data) select destination,rule_id,due_date,data from fintrk.recurring_occurrences where guest_id=p_guest on conflict(guest_id,rule_id,due_date) do nothing;
  insert into fintrk.transaction_requests(guest_id,key,payload) select destination,key,payload from fintrk.transaction_requests where guest_id=p_guest on conflict(guest_id,key) do nothing;
  insert into fintrk.notification_preferences(guest_id,data) select destination,data from fintrk.notification_preferences where guest_id=p_guest on conflict(guest_id) do nothing;
  insert into fintrk.notifications(guest_id,key,data) select destination,key,data from fintrk.notifications where guest_id=p_guest on conflict(guest_id,key) do nothing;
  insert into fintrk.guest_migrations(guest_id,user_id) values(p_guest,p_user);
  delete from fintrk.guest_sessions where id=p_guest and user_id is null;
  return true;
end $$;
notify pgrst,'reload schema';
commit;
