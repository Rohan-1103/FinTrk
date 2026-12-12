-- SPEC 28: rules and uniquely keyed pending occurrences are separate from actual transactions.
begin;
create table fintrk.recurring_rules(sequence bigint generated always as identity,guest_id text not null references fintrk.guest_sessions(id) on delete cascade,id uuid not null,data jsonb not null check(jsonb_typeof(data)='object' and data->>'id'=id::text),primary key(guest_id,id));
create table fintrk.recurring_occurrences(guest_id text not null,rule_id uuid not null,due_date date not null check(isfinite(due_date)),data jsonb not null check(jsonb_typeof(data)='object' and data->>'ruleId'=rule_id::text and data->>'dueDate'=due_date::text),primary key(guest_id,rule_id,due_date),foreign key(guest_id,rule_id) references fintrk.recurring_rules(guest_id,id) on delete cascade);
alter table fintrk.recurring_rules enable row level security;
alter table fintrk.recurring_occurrences enable row level security;
create policy recurring_rules_owner on fintrk.recurring_rules to authenticated using(guest_id=fintrk.current_guest()) with check(guest_id=fintrk.current_guest());
create policy recurring_occurrences_owner on fintrk.recurring_occurrences to authenticated using(guest_id=fintrk.current_guest()) with check(guest_id=fintrk.current_guest());
grant select,insert,update,delete on fintrk.recurring_rules,fintrk.recurring_occurrences to authenticated;
grant usage,select on sequence fintrk.recurring_rules_sequence_seq to authenticated;

create function fintrk.recurring_state() returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('rules',coalesce((select jsonb_agg(data order by sequence) from fintrk.recurring_rules where guest_id=fintrk.current_guest()),'[]'::jsonb),'occurrences',coalesce((select jsonb_agg(data order by due_date,rule_id) from fintrk.recurring_occurrences where guest_id=fintrk.current_guest()),'[]'::jsonb),'hasMore',exists(select 1 from fintrk.recurring_rules where guest_id=fintrk.current_guest() and data->>'status'='active' and (data->>'nextDate')::date<=(now() at time zone 'Asia/Kolkata')::date))
$$;
create function public.fintrk_recurring(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest();item jsonb;value jsonb;before jsonb;change jsonb;receipt jsonb;receipt_key text;after_value jsonb;selected_rule uuid;due date;
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found';end if;
 if p_operation='state' then return fintrk.recurring_state();end if;
 if p_operation='resetGuest' then delete from fintrk.recurring_occurrences where guest_id=g;delete from fintrk.recurring_rules where guest_id=g;perform public.fintrk_execute('resetGuest','{}'::jsonb);return 'true'::jsonb;end if;
 if p_operation='sync' then
  for change in select entry from jsonb_array_elements(p_payload->'changes') as elements(entry) loop
   item:=change->'rule';selected_rule:=(item->>'id')::uuid;
   select data into before from fintrk.recurring_rules where guest_id=g and id=selected_rule;
   if before is distinct from change->'expected' then raise exception using errcode='PT409',message='Rule changed';end if;
   if (item-'nextDate') is distinct from (before-'nextDate') then raise exception using errcode='23514',message='Generation cannot modify rule settings';end if;
   update fintrk.recurring_rules set data=item where guest_id=g and id=selected_rule;
  end loop;
  for item in select entry from jsonb_array_elements(p_payload->'occurrences') as elements(entry) loop
   if item->>'status'<>'pending' or item->>'transactionId' is not null then raise exception using errcode='23514',message='Only pending drafts can be generated';end if;
   insert into fintrk.recurring_occurrences(guest_id,rule_id,due_date,data) values(g,(item->>'ruleId')::uuid,(item->>'dueDate')::date,item) on conflict do nothing;
  end loop;
  return fintrk.recurring_state();
 end if;
 if p_operation<>'change' then raise exception using errcode='23514',message='Invalid recurring operation';end if;
 value:=p_payload->'input';after_value:=p_payload->'after';receipt_key:='recurring:'||((value->>'requestId')::uuid)::text;
 select payload into receipt from fintrk.transaction_requests where guest_id=g and key=receipt_key;
 if found then if receipt is distinct from jsonb_build_array(value) then raise exception using errcode='PT409',message='Conflicting recurring retry';end if;return fintrk.recurring_state();end if;
 if value->>'operation'='rule' then
  if value->>'confirmation'<>'SAVE_RECURRING_RULE' then raise exception using errcode='23514',message='Confirm rule';end if;
  item:=value->'rule';selected_rule:=(item->>'id')::uuid;
  select data into before from fintrk.recurring_rules where guest_id=g and id=selected_rule;
  if coalesce(before,'null'::jsonb) is distinct from value->'expected' then raise exception using errcode='PT409',message='Rule changed';end if;
  if before is null and item->>'sourceTransactionId' is not null and not exists(select 1 from fintrk.transactions where guest_id=g and id=(item->>'sourceTransactionId')::uuid and management->>'deletedAt' is null and management->>'refundOf' is null) then raise exception using errcode='PT404',message='Source transaction not found';end if;
  insert into fintrk.recurring_rules(guest_id,id,data) values(g,selected_rule,item) on conflict(guest_id,id) do update set data=excluded.data;
 else
  if value->>'confirmation'<>'CHANGE_RECURRING_DRAFT' then raise exception using errcode='23514',message='Confirm occurrence change';end if;
  selected_rule:=(value->'expected'->>'ruleId')::uuid;due:=(value->'expected'->>'dueDate')::date;
  select data into before from fintrk.recurring_occurrences where guest_id=g and rule_id=selected_rule and due_date=due;
  if before is null then raise exception using errcode='PT404',message='Occurrence not found';end if;
  if before is distinct from value->'expected' or before->>'status'<>'pending' then raise exception using errcode='PT409',message='Draft changed or resolved';end if;
  if after_value->>'ruleId'<>selected_rule::text or (after_value->>'dueDate')::date<>due then raise exception using errcode='23514',message='Occurrence identity changed';end if;
  if value->>'operation' not in ('edit','confirm','skip','cancel') or after_value->>'status' is distinct from (case value->>'operation' when 'edit' then 'pending' when 'confirm' then 'confirmed' when 'skip' then 'skipped' when 'cancel' then 'cancelled' end) then raise exception using errcode='23514',message='Invalid occurrence transition';end if;
  if after_value->'draft'->>'id' is distinct from before->'draft'->>'id' or (value->>'operation'<>'edit' and after_value->'draft' is distinct from before->'draft') then raise exception using errcode='23514',message='Review draft edits separately';end if;
  if (value->>'operation'='confirm' and after_value->>'transactionId' is distinct from before->'draft'->>'id') or (value->>'operation'<>'confirm' and after_value->>'transactionId' is not null) then raise exception using errcode='23514',message='Invalid completed transaction link';end if;
  if value->>'operation'='confirm' then
   perform public.fintrk_execute('insertBatch',jsonb_build_object('key','recurring-occur:'||selected_rule::text||':'||due::text,'records',jsonb_build_array(after_value->'draft')));
  end if;
  update fintrk.recurring_occurrences set data=after_value where guest_id=g and rule_id=selected_rule and due_date=due;
 end if;
 insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,jsonb_build_array(value));return fintrk.recurring_state();
end $$;
revoke all on function public.fintrk_recurring(text,jsonb) from public,anon;
grant execute on function public.fintrk_recurring(text,jsonb) to authenticated;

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
  insert into fintrk.guest_migrations(guest_id,user_id) values(p_guest,p_user);
  delete from fintrk.guest_sessions where id=p_guest and user_id is null;
  return true;
end $$;
notify pgrst,'reload schema';
commit;
