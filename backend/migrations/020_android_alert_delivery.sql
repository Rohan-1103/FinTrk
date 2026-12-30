begin;
-- Android permission is local to the device. Both clients share the existing
-- owner-scoped delivery receipt and take the same lock before claiming it.
create function public.fintrk_claim_android_alert(p_operation text,p_payload jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest(); item jsonb; settings jsonb; claimed boolean:=false;
begin
 if p_operation is distinct from 'claimAndroid' then
  raise exception using errcode='23514',message='Invalid notification action';
 end if;
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found'; end if;
 select data into item from fintrk.notifications where guest_id=g and key=p_payload->>'key';
 if not found then raise exception using errcode='PT404',message='Notification not found'; end if;
 settings:=fintrk.notification_state()->'preferences';
 if (item->>'active')::boolean and item->>'state'='unread' and not (item->>'browserClaimed')::boolean
    and (settings->'enabled'->>(item->>'type'))::boolean
    and (item->>'createdAt')::timestamptz between now()-interval '5 minutes' and now() then
  claimed:=true;
  item:=jsonb_set(jsonb_set(item,'{browserClaimed}','true'::jsonb),'{updatedAt}',
    to_jsonb(to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  update fintrk.notifications set data=item where guest_id=g and key=p_payload->>'key';
 end if;
 return jsonb_build_object('state',fintrk.notification_state(),'claimed',claimed);
end $$;
revoke all on function public.fintrk_claim_android_alert(text,jsonb) from public,anon;
grant execute on function public.fintrk_claim_android_alert(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
