-- Migration 37: the recruit broadcast (Anthony, 2026-10-13, G4).
--
-- Every expected number here is computed from the tables directly, never
-- through email_recruit_broadcast_addresses(), so a broken classifier fails
-- this suite instead of agreeing with itself.
--
-- Off since migration 46 (Anthony, 2026-12-25, no Bcc on any TNF email): the
-- plan and the claim refuse. The classifier stays under test here because
-- admin_email_recipients still reads it. The claim's own checks (range,
-- blocklist, override, claim_id, one claim, the record) are tested on the
-- emails that still go, in 29 and 31.
--
-- Mutation checks (CLAUDE.md: re-verify, not just re-run): stop classifying a
-- blocklisted address and 2b raises; make the classifier drop an owner's alt
-- only when it is a holder's, and section 2 raises on the prospect alt; take
-- the refusal out of the plan or the claim, and section 4 raises.

begin;

select set_config('request.jwt.claims', '{"email":"anthonydellapia@gmail.com"}', true);

-- Fixtures. Owners as the live table on 2026-10-13: every code but DN has an
-- address. Prospects: six plain, Anthony's own (his row is kept on the live
-- table too), one that is also a holder, and one excluded that is a holder's
-- cc. A holder whose cc is an owner's alt address. An active prospect that is
-- an owner's alt address: MAP's second address, as on the live table since
-- 2026-10-14 (Anthony), gets no copy.
update owners set email = lower(code) || '@tnf.test', alt_email = null;
update owners set email = 'avd-primary@tnf.test', alt_email = 'avd-alt@tnf.test' where code = 'AVD';
update owners set alt_email = 'rm-alt@tnf.test' where code = 'RM';
update owners set alt_email = 'map-alt@tnf.test' where code = 'MAP';
update owners set email = null where code = 'DN';

do $$
declare
  v_a uuid;
  v_b uuid;
  v_c uuid;
begin
  perform admin_import_prospects(
    array['p1@tnf.test', 'p2@tnf.test', 'p3@tnf.test', 'p4@tnf.test', 'p5@tnf.test', 'p6@tnf.test',
          'avd-primary@tnf.test', 'both@tnf.test', 'excluded-cc@tnf.test', 'map-alt@tnf.test'],
    'msg-fixture-broadcast', 'test');
  perform admin_exclude_prospect('excluded-cc@tnf.test', 'fixture: excluded from the recruit send', 'test');

  insert into participants (full_name, email, owner_group, blocks_requested) values ('Both Holder', 'both@tnf.test', 'AVD', 1) returning id into v_a;
  insert into participants (full_name, email, cc_email, owner_group, blocks_requested) values ('Cc Excluded', 'own-cc@tnf.test', 'excluded-cc@tnf.test', 'AVD', 1) returning id into v_b;
  insert into participants (full_name, email, cc_email, owner_group, blocks_requested) values ('Alt Cc', 'alt-holder@tnf.test', 'rm-alt@tnf.test', 'RM', 1) returning id into v_c;
  update blocks set participant_id = v_a, status = 'reserved' where block_number = (select min(block_number) from blocks where status = 'available');
  update blocks set participant_id = v_b, status = 'reserved' where block_number = (select min(block_number) from blocks where status = 'available');
  update blocks set participant_id = v_c, status = 'reserved' where block_number = (select min(block_number) from blocks where status = 'available');
end $$;

-- The classifier's answer in the shape the old plan had, read with no plan.
create function pg_temp.classified() returns jsonb language sql as $$
  select jsonb_build_object(
    'p', count(*) filter (where a.active_prospect), 'h', count(*) filter (where a.holder),
    'o', count(*) filter (where a.active_prospect and a.holder), 't', count(*) filter (where a.on_to),
    'x', count(*) filter (where not a.on_to and a.excluded is not null),
    'n', count(*) filter (where not a.on_to and a.excluded is null),
    'rest', coalesce(jsonb_agg(a.address) filter (where not a.on_to and a.excluded is null), '[]'::jsonb))
  from email_recruit_broadcast_addresses() a $$;

-- 1. Admin-only, and only for a broadcast key.
do $$
begin
  perform set_config('request.jwt.claims', '{"email":"someone-else@tnf.test"}', true);
  begin
    perform admin_email_broadcast_plan('recruit_broadcast_2026-10-13');
    raise exception 'TEST FAILURE: a non-admin read the plan';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
    if sqlerrm not like '%not authorized%' then raise exception 'TEST FAILURE: wrong refusal: %', sqlerrm; end if;
  end;
  begin
    perform admin_email_claim_broadcast('recruit_broadcast_2026-10-13', repeat('a', 64), array['DN'], 1, 1000, 'test');
    raise exception 'TEST FAILURE: a non-admin claimed';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
    if sqlerrm not like '%not authorized%' then raise exception 'TEST FAILURE: wrong refusal: %', sqlerrm; end if;
  end;
  perform set_config('request.jwt.claims', '{"email":"anthonydellapia@gmail.com"}', true);
  if has_function_privilege('anon', 'admin_email_claim_broadcast(text,text,text[],int,int,text)', 'execute') then
    raise exception 'TEST FAILURE: anon can execute admin_email_claim_broadcast';
  end if;
  if has_function_privilege('authenticated', 'email_recruit_broadcast_addresses()', 'execute') then
    raise exception 'TEST FAILURE: a client role can call the internal classifier';
  end if;
  begin
    perform admin_email_broadcast_plan('recruit_2026-10-13');
    raise exception 'TEST FAILURE: a per-recipient key got a broadcast plan';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
  end;
end $$;

-- 2. The arithmetic, against first principles: P + H - O - T - X = the rest.
do $$
declare
  v jsonb := pg_temp.classified();
  e_p int; e_h int; e_o int; e_t int; e_x int; e_n int;
begin
  with p as (select email a from prospects where excluded_at is null),
       h as (select distinct lower(btrim(x)) a
               from participants pp join blocks b on b.participant_id = pp.id and b.status in ('reserved', 'assigned'),
                    unnest(array[pp.email, pp.cc_email]) x
              where nullif(btrim(x), '') is not null),
       u as (select a from p union select a from h),
       t as (select lower(btrim(email)) a from owners where email is not null),
       never as (select lower(btrim(alt_email)) a from owners where alt_email is not null
                 union select email from prospects where excluded_at is not null)
  select (select count(*) from p), (select count(*) from h),
         (select count(*) from p where a in (select a from h)),
         (select count(*) from u where a in (select a from t)),
         (select count(*) from u where a not in (select a from t) and a in (select a from never)),
         (select count(*) from u where a not in (select a from t) and a not in (select a from never))
    into e_p, e_h, e_o, e_t, e_x, e_n;

  if v is null or (v ->> 'n') is null then raise exception 'TEST FAILURE: the plan came back NULL'; end if;
  if (v->>'p')::int <> e_p or (v->>'h')::int <> e_h or (v->>'o')::int <> e_o
     or (v->>'t')::int <> e_t or (v->>'x')::int <> e_x or (v->>'n')::int <> e_n then
    raise exception 'TEST FAILURE: plan % differs from first principles p % h % o % t % x % rest %', v, e_p, e_h, e_o, e_t, e_x, e_n;
  end if;
  if e_p + e_h - e_o - e_t - e_x <> e_n then raise exception 'TEST FAILURE: the identity does not hold in the fixture'; end if;
  if e_t < 1 or e_x < 3 then raise exception 'TEST FAILURE: the fixture no longer exercises T and X (t %, x %)', e_t, e_x; end if;
  if not exists (select 1 from prospects where email = 'map-alt@tnf.test' and excluded_at is null) then
    raise exception 'TEST FAILURE: the fixture lost the active prospect that is an owner''s alt';
  end if;
  if jsonb_array_length(v -> 'rest') <> e_n then raise exception 'TEST FAILURE: the list is not its count'; end if;
  if (v -> 'rest') ?| array['avd-primary@tnf.test', 'avd-alt@tnf.test', 'rm-alt@tnf.test', 'map-alt@tnf.test', 'excluded-cc@tnf.test', 'rm@tnf.test'] then
    raise exception 'TEST FAILURE: the list carries Anthony, an owner, an alt or an excluded address';
  end if;
  if not ((v -> 'rest') ?& array['p1@tnf.test', 'both@tnf.test', 'own-cc@tnf.test', 'alt-holder@tnf.test']) then
    raise exception 'TEST FAILURE: the list is missing a prospect or a holder';
  end if;
end $$;

-- 2b. A blocklisted address in P or H counts in X and never reaches the list. The
--     hash is inserted directly, past admin_block_address_hash's clean-first
--     rule, to stand for a row that went wrong some other way; the block is
--     undone by raising to the end of the DO.
do $$
declare
  before_plan jsonb := pg_temp.classified();
  after_plan jsonb;
begin
  insert into blocked_address_hashes (hash, reason) values (encode(sha256(convert_to('p6@tnf.test', 'UTF8')), 'hex'), 'fixture');
  after_plan := pg_temp.classified();
  if (after_plan ->> 'x')::int <> (before_plan ->> 'x')::int + 1
     or (after_plan ->> 'n')::int <> (before_plan ->> 'n')::int - 1 then
    raise exception 'TEST FAILURE: a blocklisted prospect did not move from the list to X (before %, after %)', before_plan, after_plan;
  end if;
  if (after_plan -> 'rest') ? 'p6@tnf.test' then
    raise exception 'TEST FAILURE: a blocklisted prospect is on the list';
  end if;
  raise exception 'drop the fixture hash';
exception when others then
  if sqlerrm like 'TEST FAILURE%' then raise; end if;
  if sqlerrm <> 'drop the fixture hash' then raise; end if;
end $$;

-- 3. The per-recipient ledger rule knows the broadcast: To plus the list, nothing else.
do $$
declare
  v jsonb := pg_temp.classified();
  n int;
begin
  select count(*) into n from admin_email_recipients('recruit_broadcast_2026-10-13');
  if n <> 9 + (v ->> 'n')::int then raise exception 'TEST FAILURE: recipients % for To 9 plus %', n, v ->> 'n'; end if;
  if exists (select 1 from admin_email_recipients('recruit_broadcast_2026-10-13') r where r.recipient = 'excluded-cc@tnf.test') then
    raise exception 'TEST FAILURE: an excluded address is a derived recipient';
  end if;
  -- The per-recipient recruit rule is untouched: holders are still out of it.
  if exists (select 1 from admin_email_recipients('recruit_2026-10-13') r where r.recipient = 'both@tnf.test') then
    raise exception 'TEST FAILURE: the per-recipient recruit now reaches a holder';
  end if;
end $$;

-- 4. Off (migration 46): the plan and the claim refuse, whatever they are
--    handed, through either signature, and leave no row and no audit row.
do $$
declare
  sha text := repeat('b', 64);
  k text := 'recruit_broadcast_2026-10-13';
  n int;
begin
  select count(*) into n from audit_log;
  begin
    perform admin_email_broadcast_plan(k);
    raise exception 'TEST FAILURE: the recruit broadcast still has a plan';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
    if sqlerrm not like '%recruit broadcast is off since 2026-12-25%' then raise exception 'TEST FAILURE: wrong refusal: %', sqlerrm; end if;
  end;
  begin
    perform admin_email_claim_broadcast(k, sha, array['DN'], 1, 1000, 'test');
    raise exception 'TEST FAILURE: the recruit broadcast was claimed (six arguments)';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
    if sqlerrm not like '%recruit broadcast is off since 2026-12-25%' then raise exception 'TEST FAILURE: wrong refusal: %', sqlerrm; end if;
  end;
  begin
    perform admin_email_claim_broadcast(k, sha, array['DN'], 1, 1000, 'test', 'an approval');
    raise exception 'TEST FAILURE: the recruit broadcast was claimed';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
    if sqlerrm not like '%recruit broadcast is off since 2026-12-25%' then raise exception 'TEST FAILURE: wrong refusal: %', sqlerrm; end if;
  end;
  begin
    perform admin_email_claim_broadcast('recruit_2026-10-13', sha, array['DN'], 1, 1000, 'test');
    raise exception 'TEST FAILURE: a per-recipient key was claimed as a broadcast';
  exception when others then
    if sqlerrm like 'TEST FAILURE%' then raise; end if;
    if sqlerrm not like '%not a broadcast event%' then raise exception 'TEST FAILURE: wrong refusal: %', sqlerrm; end if;
  end;
  if exists (select 1 from email_sends where event_key = k) or (select count(*) from audit_log) <> n then
    raise exception 'TEST FAILURE: a refused claim left rows behind';
  end if;
end $$;

rollback;
