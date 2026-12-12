-- Apply after 001-011. Preserve existing profile values and transaction IDs.
begin;
alter table fintrk.profiles add column appearance text check(appearance in ('light','dark','system'));
create or replace function fintrk.profile() returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce((select jsonb_strip_nulls(to_jsonb(p)-'guest_id') from fintrk.profiles p where guest_id=fintrk.current_guest()),'{"displayName":"","voiceLanguage":"Automatic"}'::jsonb)
$$;
create function public.fintrk_profile(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest();
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found';end if;
 if p_operation='getProfile' then return fintrk.profile();end if;
 if p_operation<>'updateProfile' then raise exception using errcode='23514',message='Invalid profile operation';end if;
 perform public.fintrk_execute('updateProfile',p_payload);
 if (p_payload->'patch')?'appearance' then update fintrk.profiles set appearance=p_payload->'patch'->>'appearance' where guest_id=g;end if;
 return fintrk.profile();
end $$;
revoke all on function public.fintrk_profile(text,jsonb) from public,anon;
grant execute on function public.fintrk_profile(text,jsonb) to authenticated;

-- Uses the existing owner lock, rule CAS, occurrence ledger and durable receipts.
-- The reviewed rule and its completed historical transactions commit together.
create function public.fintrk_recurring_review(p_operation text,p_payload jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
 g text:=fintrk.current_guest(); value jsonb:=p_payload->'input'; plan jsonb:=p_payload->'plan';
 receipt_key text:='recurring:'||((p_payload->'input'->>'requestId')::uuid)::text;
 previous jsonb;item jsonb;existing jsonb;batch jsonb;part integer:=0;
 reviewed_records jsonb;reviewed_drafts jsonb;
 today date:=(now() at time zone 'Asia/Kolkata')::date;reviewed date;
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found';end if;
 select payload into previous from fintrk.transaction_requests where guest_id=g and key=receipt_key;
 if found then
  if previous is distinct from jsonb_build_array(value) then raise exception using errcode='PT409',message='Conflicting recurring retry';end if;
  return fintrk.recurring_state();
 end if;
 if p_operation='receipt' then return 'null'::jsonb;end if;
 if p_operation<>'apply' or value->>'operation'<>'rule' or value->'expected' is distinct from 'null'::jsonb or value->>'confirmation'<>'SAVE_RECURRING_RULE' then
  raise exception using errcode='23514',message='Confirm a new recurring rule';
 end if;
 reviewed:=(value->'history'->>'throughDate')::date;
 if reviewed is distinct from today then raise exception using errcode='PT409',message='Review the count again after the date changes';end if;
 if value->'history'->>'choice' not in ('backfill','future') or jsonb_typeof(plan->'records') is distinct from 'array' or jsonb_typeof(plan->'occurrences') is distinct from 'array' then
  raise exception using errcode='23514',message='Invalid backfill plan';
 end if;
 if jsonb_array_length(plan->'records')<>(value->'history'->>'count')::integer or jsonb_array_length(plan->'occurrences')>5000 then raise exception using errcode='PT409',message='Backfill count changed';end if;
 if ((plan->'rule')-'nextDate') is distinct from ((value->'rule')-'nextDate') then raise exception using errcode='23514',message='Rule settings changed';end if;
 if plan->'rule'->>'nextDate' is not null and ((plan->'rule'->>'nextDate')::date<today or value->'history'->>'choice'='backfill' and (plan->'rule'->>'nextDate')::date<=today) then
  raise exception using errcode='23514',message='Next occurrence must follow the reviewed history';
 end if;
 if value->'history'->>'choice'='future' and (jsonb_array_length(plan->'records')<>0 or jsonb_array_length(plan->'occurrences')<>0) then raise exception using errcode='23514',message='Historical entries were not approved';end if;
 if (select count(*)<>count(distinct entry->>'dueDate') from jsonb_array_elements(plan->'occurrences') as entries(entry)) then raise exception using errcode='23514',message='Duplicate occurrence dates';end if;
 if (select count(*)<>count(distinct entry->>'id') from jsonb_array_elements(plan->'records') as entries(entry)) then raise exception using errcode='23514',message='Duplicate transaction IDs';end if;
 select coalesce(jsonb_object_agg(entry->>'id',entry),'{}'::jsonb) into reviewed_records from jsonb_array_elements(plan->'records') as entries(entry);
 select coalesce(jsonb_object_agg(entry->>'transactionId',entry->'draft'),'{}'::jsonb) into reviewed_drafts from jsonb_array_elements(plan->'occurrences') as entries(entry);
 for item in select entry from jsonb_array_elements(plan->'occurrences') as entries(entry) loop
  if item->>'ruleId' is distinct from value->'rule'->>'id' or item->>'status'<>'confirmed' or item->>'transactionId' is distinct from item->'draft'->>'id'
    or (item->>'dueDate')::date>today or (item->>'dueDate')::date<(value->'rule'->>'startDate')::date
    or (item->'draft'->>'dateTime')::timestamptz at time zone 'Asia/Kolkata' is null
    or ((item->'draft'->>'dateTime')::timestamptz at time zone 'Asia/Kolkata')::date<>(item->>'dueDate')::date then
   raise exception using errcode='23514',message='Invalid historical occurrence';
  end if;
  if item->>'transactionId'=value->'rule'->>'sourceTransactionId' then
   select entry into existing from jsonb_array_elements(fintrk.transaction_list()) as entries(entry) where entry->>'id'=item->>'transactionId';
   if existing is distinct from item->'draft' then raise exception using errcode='PT409',message='Source transaction changed';end if;
  elsif reviewed_records->(item->>'transactionId') is distinct from item->'draft' then raise exception using errcode='23514',message='Missing reviewed transaction';end if;
 end loop;
 for item in select entry from jsonb_array_elements(plan->'records') as entries(entry) loop
  if reviewed_drafts->(item->>'id') is distinct from item then raise exception using errcode='23514',message='Unreviewed transaction';end if;
 end loop;
 perform public.fintrk_recurring('change',jsonb_build_object('input',value,'after',plan->'rule'));
 update fintrk.recurring_rules set data=plan->'rule' where guest_id=g and id=(value->'rule'->>'id')::uuid;
 for batch in select jsonb_agg(entry order by position) from jsonb_array_elements(plan->'records') with ordinality as entries(entry,position) group by (position-1)/500 order by (position-1)/500 loop
  perform public.fintrk_execute('insertBatch',jsonb_build_object('key','backfill:'||(value->'rule'->>'id')||':'||part::text,'records',batch));part:=part+1;
 end loop;
 insert into fintrk.recurring_occurrences(guest_id,rule_id,due_date,data)
 select g,(entry->>'ruleId')::uuid,(entry->>'dueDate')::date,entry from jsonb_array_elements(plan->'occurrences') as entries(entry);
 return fintrk.recurring_state();
end $$;
revoke all on function public.fintrk_recurring_review(text,jsonb) from public,anon;
grant execute on function public.fintrk_recurring_review(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
