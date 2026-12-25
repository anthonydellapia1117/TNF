-- Each holder's cc_email goes on Cc too (Anthony, 2026-12-25).
--
-- The kickoff, game-day, winners and format emails carried each holder's own
-- address only. They now carry the holder's email and cc_email, sorted
-- together, each address once, with the same exclusions as before (never an
-- owner's alt, never a blocked address, nobody twice). The 25 to 40 range
-- counts them all.
--
-- A note still goes to a holder's own address and never to a cc:
-- admin_email_recipients read that from email_day_addresses, so it now picks
-- out the own addresses itself. admin_email_broadcast_plan is unchanged.
-- Same signatures, so the grants stand.

create or replace function email_day_addresses()
 RETURNS TABLE(address text, on_envelope boolean, excluded text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Each holder's email and cc_email, each address once.
  with h as (select distinct x.recipient as a from email_holder_addresses() x),
       e as (select lower(btrim(o.email)) as a from owners o
              where o.code in ('AVD', 'RM', 'MAP') and nullif(btrim(o.email), '') is not null),
       alts as (select lower(btrim(o.alt_email)) as a from owners o where nullif(btrim(o.alt_email), '') is not null)
  select h.a,
         h.a in (select a from e),
         case
           when h.a in (select a from e) then null
           when h.a in (select a from alts) then 'owner alt address'
           when h.a in (select email_avd_addresses()) then 'anthony'
           when exists (select 1 from blocked_address_hashes b where b.hash = address_hash(h.a)) then 'blocked'
         end
    from h
$function$;

create or replace function email_format_change_addresses()
 RETURNS TABLE(address text, active_prospect boolean, holder boolean, on_to boolean, excluded text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Each holder's email and cc_email, each address once.
  with h as (select distinct x.recipient as a from email_holder_addresses() x),
       t as (select lower(btrim(o.email)) as a from owners o where nullif(btrim(o.email), '') is not null)
  select h.a,
         false,
         true,
         h.a in (select a from t),
         case
           when h.a in (select a from t) then null
           when h.a in (select email_avd_addresses()) then 'anthony'
           when h.a in (select email_owner_addresses()) then 'owner alt address'
           when exists (select 1 from blocked_address_hashes b where b.hash = address_hash(h.a)) then 'blocked'
         end
    from h
$function$;

create or replace function admin_email_recipients(p_event_key text)
 RETURNS TABLE(recipient text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform assert_admin();

  if p_event_key ~ '^(kickoff|gameday|winners)_\d{4}-\d{2}-\d{2}$' then
    -- The game-day emails (migration 43): Anthony, RM and MAP, and the
    -- plan's holders on Cc, each holder's email and cc_email.
    return query
      select lower(btrim(o.email)) from owners o
       where o.code in ('AVD', 'RM', 'MAP') and nullif(btrim(o.email), '') is not null
      union
      select a.address from email_day_addresses() a
       where not a.on_envelope and a.excluded is null
      order by 1;

  elsif p_event_key ~ '^recruit_broadcast_\d{4}-\d{2}-\d{2}$' then
    return query
      select lower(btrim(o.email)) from owners o where nullif(btrim(o.email), '') is not null
      union
      select a.address from email_recruit_broadcast_addresses() a
       where not a.on_to and a.excluded is null
      order by 1;

  elsif p_event_key ~ '^format_change_\d{4}-\d{2}-\d{2}$' then
    return query
      select lower(btrim(o.email)) from owners o where nullif(btrim(o.email), '') is not null
      union
      select a.address from email_format_change_addresses() a
       where not a.on_to and a.excluded is null
      order by 1;

  elsif p_event_key like 'holder\_checkin\_%' or p_event_key like 'game\_day\_%' then
    return query
      select distinct h.recipient
        from email_holder_addresses() h
       where h.recipient not in (select email_avd_addresses())
       order by 1;

  elsif p_event_key like 'recruit\_%' then
    return query
      select p.email
        from prospects p
       where p.excluded_at is null
         and p.email not in (select h.recipient from email_holder_addresses() h)
         and p.email not in (select email_owner_addresses())
         and p.email not in (select email_avd_addresses())
       order by 1;

  elsif p_event_key like 'reply\_%' then
    return query
      select distinct a.addr
        from participants p,
             unnest(array[lower(btrim(p.email)), lower(btrim(p.cc_email))]) as a(addr)
       where nullif(a.addr, '') is not null
         and a.addr not in (select email_avd_addresses())
       order by 1;

  elsif p_event_key ~ '^(game_list|answer)_[0-9a-f]+$' then
    return query
      select a.a from email_pool_addresses() a(a) order by 1;

  elsif p_event_key ~ '^note_\d{4}-\d{2}-\d{2}_[a-z0-9]+(-[a-z0-9]+)*$' then
    -- Part S (migration 45): a note from Anthony to one holder, at the
    -- holder's own address, with the game-day emails' exclusions (never an
    -- owner's alt, never a blocked address) and never Anthony's own. Never a
    -- cc: email_day_addresses carries those since migration 47, so own
    -- addresses are picked out here.
    return query
      select a.address
        from email_day_addresses() a
       where a.excluded is null
         and a.address in (select h.recipient from email_holder_addresses() h where h.via = 'primary')
         and a.address not in (select email_avd_addresses())
       order by 1;

  else
    raise exception 'no recipient rule for event %', p_event_key;
  end if;
end $function$;

create or replace function admin_email_claim_broadcast(p_event_key text, p_rendered_sha text, p_omit_owners text[], p_min_bcc integer, p_max_bcc integer, p_actor text, p_approval text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_plan jsonb;
  v_omit text[];
  v_missing text[];
  v_to text[];
  v_cc text[];
  v_owners text[];
  v_holders text[];
  v_all text[];
  v_n int;
  v_md5 text;
  v_code text;
  v_claim uuid := gen_random_uuid();
  v_format boolean := p_event_key ~ '^format_change_\d{4}-\d{2}-\d{2}$';
  v_day boolean := p_event_key ~ '^(kickoff|gameday|winners)_\d{4}-\d{2}-\d{2}$';
  v_approval text := nullif(btrim(coalesce(p_approval, '')), '');
  v_not_ready text;
begin
  perform assert_admin();
  if nullif(btrim(coalesce(p_actor, '')), '') is null then
    raise exception 'actor required';
  end if;
  if p_event_key !~ '^recruit_broadcast_\d{4}-\d{2}-\d{2}$' and not v_format and not v_day then
    raise exception 'not a broadcast event: %', p_event_key;
  end if;
  if p_event_key like 'recruit\_broadcast\_%' then
    raise exception 'refused: %', recruit_broadcast_off();
  end if;
  if v_format and v_approval is null then
    raise exception 'the format email needs the approval: where and when Anthony approved this send';
  end if;
  if v_day and v_approval is null then
    raise exception 'a game-day email needs the approval: where and when Anthony approved these templates';
  end if;
  if coalesce(p_rendered_sha, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'rendered sha must be 64 hex characters';
  end if;
  if p_min_bcc is null or p_max_bcc is null or p_min_bcc < 0 or p_max_bcc < p_min_bcc then
    raise exception 'a range for the holders on Cc is required, min no more than max';
  end if;

  -- One claim per broadcast, whoever races it.
  perform pg_advisory_xact_lock(hashtext('admin_email_claim_broadcast:' || p_event_key));
  if exists (select 1 from email_sends s where s.event_key = p_event_key) then
    raise exception 'already claimed: %. A broadcast goes once; check Gmail Sent and admin_email_unsent first.', p_event_key;
  end if;

  select coalesce(array_agg(distinct upper(btrim(c)) order by upper(btrim(c))), '{}')
    into v_omit
    from unnest(coalesce(p_omit_owners, '{}')) c
   where nullif(btrim(c), '') is not null;
  if v_day then
    -- Only Anthony, RM and MAP are on a day email's envelope; nobody is left off.
    if cardinality(v_omit) > 0 then
      raise exception 'refused: a game-day email leaves no owner off; it names only Anthony, RM and MAP';
    end if;
    v_not_ready := email_day_not_ready(p_event_key);
    if v_not_ready is not null then
      raise exception 'refused: %', v_not_ready;
    end if;
  else
    -- The one-time override names exactly the owners with no address.
    select coalesce(array_agg(o.code order by o.code), '{}')
      into v_missing
      from owners o
     where nullif(btrim(o.email), '') is null;
    if v_omit is distinct from v_missing then
      raise exception 'refused: owners with no address are {%}; the override names {%}. Name exactly the owners left off, or set their addresses.',
        array_to_string(v_missing, ','), array_to_string(v_omit, ',');
    end if;
  end if;

  v_plan := admin_email_broadcast_plan(p_event_key);
  -- Anthony, 2026-12-25: everyone on a TNF email is visible.
  if v_plan -> 'bcc' is distinct from '[]'::jsonb then
    raise exception 'refused: the plan carries a Bcc; no TNF email uses Bcc';
  end if;
  v_n := (v_plan ->> 'holder_count')::int;
  if v_n is null or v_n < p_min_bcc or v_n > p_max_bcc then
    raise exception 'refused: % holders on Cc, outside % to %', v_n, p_min_bcc, p_max_bcc;
  end if;
  select coalesce(array_agg(x order by x collate "C"), '{}') into v_to from jsonb_array_elements_text(v_plan -> 'to') x;
  select coalesce(array_agg(x order by x collate "C"), '{}') into v_cc from jsonb_array_elements_text(coalesce(v_plan -> 'cc', '[]'::jsonb)) x;
  select coalesce(array_agg(x order by x collate "C"), '{}') into v_owners from jsonb_array_elements_text(coalesce(v_plan -> 'cc_owners', '[]'::jsonb)) x;
  select coalesce(array_agg(x order by x collate "C"), '{}') into v_holders from jsonb_array_elements_text(coalesce(v_plan -> 'cc_holders', '[]'::jsonb)) x;
  if cardinality(v_holders) <> v_n
     or v_cc is distinct from (select coalesce(array_agg(x order by x collate "C"), '{}') from unnest(v_owners || v_holders) x) then
    raise exception 'refused: Cc is not the owners and the holders the plan counts';
  end if;
  v_all := v_to || v_cc;

  if v_day then
    -- An owner who holds a block is on Cc as a holder; an owner's alt never is.
    if exists (select 1 from unnest(v_all) a
                where a in (select lower(btrim(o.alt_email)) from owners o where nullif(btrim(o.alt_email), '') is not null)) then
      raise exception 'refused: an owner alt address is on the envelope';
    end if;
  elsif exists (select 1 from unnest(v_holders) b where b in (select email_owner_addresses())) then
    raise exception 'refused: an owner address is among the holders on Cc';
  end if;
  if exists (select 1 from unnest(v_all) a join blocked_address_hashes h on h.hash = address_hash(a)) then
    raise exception 'refused: an address on the envelope is on blocked_address_hashes';
  end if;
  if (select count(distinct a) from unnest(v_all) a) <> cardinality(v_all) then
    raise exception 'refused: an address is on the envelope twice';
  end if;
  if v_format then
    -- To is Anthony, Cc is owners' primaries and holders: nobody else.
    if v_to is distinct from (select array_agg(lower(btrim(o.email))) from owners o where o.code = 'AVD') then
      raise exception 'refused: the format email is To Anthony alone';
    end if;
    if exists (select 1 from unnest(v_owners) c
                where c not in (select lower(btrim(o.email)) from owners o where o.code <> 'AVD' and nullif(btrim(o.email), '') is not null)) then
      raise exception 'refused: an owner on Cc is not at his primary address';
    end if;
    if exists (select 1 from unnest(v_holders) b
                where b not in (select h.recipient from email_holder_addresses() h)) then
      raise exception 'refused: a holder address on Cc is no holder''s email or cc_email';
    end if;
  end if;
  if v_day then
    -- To is Anthony, Cc is RM, MAP and holders: nobody else.
    if v_to is distinct from (select array_agg(lower(btrim(o.email))) from owners o where o.code = 'AVD') then
      raise exception 'refused: a game-day email is To Anthony alone';
    end if;
    if v_owners is distinct from (select array_agg(lower(btrim(o.email)) order by lower(btrim(o.email)) collate "C")
                                from owners o where o.code in ('RM', 'MAP')) then
      raise exception 'refused: the owners on Cc of a game-day email are RM and MAP, nobody else';
    end if;
    if exists (select 1 from unnest(v_holders) b
                where b not in (select h.recipient from email_holder_addresses() h)) then
      raise exception 'refused: a holder address on Cc is no holder''s email or cc_email';
    end if;
  end if;

  insert into email_sends (event_key, recipient, rendered_sha)
  select p_event_key, a, p_rendered_sha from unnest(v_all) a;

  v_md5 := md5(array_to_string(v_to, ',') || '|' || array_to_string(v_cc, ','));

  -- No address in either audit row: the rows in email_sends carry them, under RLS.
  insert into audit_log (actor, action, target_table, target_id, after, note)
  values (p_actor, 'email_claim_broadcast', 'email_sends', p_event_key,
          jsonb_build_object('event_key', p_event_key, 'rendered_sha', p_rendered_sha,
                             'to', cardinality(v_to), 'cc', cardinality(v_cc), 'holders', v_n, 'bcc', 0,
                             'p', v_plan -> 'p', 'h', v_plan -> 'h', 'o', v_plan -> 'o',
                             't', v_plan -> 't', 'x', v_plan -> 'x',
                             'envelope_md5', v_md5, 'omitted_owners', to_jsonb(v_omit),
                             'claim_id', v_claim, 'approval', v_approval),
          v_approval);
  foreach v_code in array v_omit loop
    insert into audit_log (actor, action, target_table, target_id, after, note)
    values (p_actor, 'broadcast_owner_omitted', 'owners', v_code,
            jsonb_build_object('event_key', p_event_key),
            'no address on the owners table: left off Cc for this one send by an explicit override');
  end loop;

  return jsonb_build_object('event_key', p_event_key, 'claimed', cardinality(v_all),
                            'to', cardinality(v_to), 'cc', cardinality(v_cc), 'holders', v_n, 'bcc', 0,
                            'envelope_md5', v_md5, 'omitted_owners', to_jsonb(v_omit),
                            'claim_id', v_claim);
end $function$;
