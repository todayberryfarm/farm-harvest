-- harvest v2: ADMIN ONLY. Execute in a TEST database first.
-- Before production: download existing app backup, close both old clients,
-- confirm the two existing allowed email addresses privately in SQL Editor,
-- and replace the two placeholders below. Never commit the real addresses.
-- This transaction freezes only the old shared harvest-entries row.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.app_storage IN SHARE ROW EXCLUSIVE MODE;
-- Production backup checkpoint: 2026-11-29 19:44 KST.
DO $$
DECLARE src jsonb; n bigint; ids bigint; kg numeric; id_digest text;
BEGIN
 IF EXISTS (SELECT 1 FROM auth.users WHERE email IN ('harvest-test-a@example.com','harvest-test-b@example.com')) THEN RAISE EXCEPTION 'Production only: demo users detected'; END IF;
 IF (SELECT count(*) FROM public.app_storage WHERE key='harvest-entries' AND shared IS TRUE)<>1 THEN RAISE EXCEPTION 'Unexpected legacy row count'; END IF;
 SELECT (to_jsonb(value)#>>'{}')::jsonb INTO src FROM public.app_storage WHERE key='harvest-entries' AND shared IS TRUE;
 IF jsonb_typeof(src) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Unexpected backup format'; END IF;
 SELECT count(*),count(DISTINCT e->>'id'),sum((e->>'amount')::numeric),md5(string_agg(e->>'id',chr(10) ORDER BY (e->>'id') COLLATE "C")) INTO n,ids,kg,id_digest FROM jsonb_array_elements(src) e;
 IF n<>822 OR ids<>822 OR kg IS DISTINCT FROM 23710.95::numeric OR id_digest IS DISTINCT FROM '48dad91c71ea7601b85098465b9b19ff' THEN RAISE EXCEPTION 'Backup checkpoint mismatch; stop and make a fresh backup'; END IF;
END $$;
CREATE SCHEMA harvest_v2_private;
REVOKE ALL ON SCHEMA harvest_v2_private FROM PUBLIC, anon, authenticated;
CREATE TABLE harvest_v2_private.allowed_users (uid uuid PRIMARY KEY);
CREATE TABLE harvest_v2_private.meta (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  epoch bigint NOT NULL DEFAULT 0,
  migrated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO harvest_v2_private.meta(singleton) VALUES(true);
CREATE TABLE harvest_v2_private.records (
  id text PRIMARY KEY,
  payload jsonb NOT NULL,
  revision bigint NOT NULL CHECK(revision >= 0),
  deleted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE harvest_v2_private.history (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id text NOT NULL,
  old_payload jsonb,
  new_payload jsonb,
  revision bigint NOT NULL,
  actor uuid,
  at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ALL TABLES IN SCHEMA harvest_v2_private FROM PUBLIC, anon, authenticated;
ALTER TABLE harvest_v2_private.allowed_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_v2_private.meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_v2_private.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE harvest_v2_private.history ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION harvest_v2_private.valid_entry(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT COALESCE(jsonb_typeof(p)='object'
    AND jsonb_typeof(p->'id')='string' AND length(p->>'id')>0
    AND jsonb_typeof(p->'date')='string' AND (p->>'date') ~ '^\d{4}-\d{2}-\d{2}$'
    AND jsonb_typeof(p->'zone')='string' AND length(p->>'zone')>0
    AND CASE WHEN jsonb_typeof(p->'amount')='number' THEN (p->>'amount')::numeric >= 0 ELSE false END,false)
$$;
CREATE FUNCTION harvest_v2_private.check_access() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM harvest_v2_private.allowed_users WHERE uid=auth.uid()) THEN
   RAISE EXCEPTION 'harvest access denied' USING ERRCODE='42501';
 END IF;
END $$;
DO $$
DECLARE emails text[] := ARRAY['REPLACE_WITH_FIRST_EXISTING_LOGIN_EMAIL','REPLACE_WITH_SECOND_EXISTING_LOGIN_EMAIL'];
BEGIN
 IF emails[1] LIKE 'REPLACE_WITH_%' OR emails[2] LIKE 'REPLACE_WITH_%' OR lower(emails[1])=lower(emails[2]) THEN
  RAISE EXCEPTION 'Replace both private email placeholders in SQL Editor only';
 END IF;
 INSERT INTO harvest_v2_private.allowed_users(uid)
 SELECT id FROM auth.users WHERE lower(email)=ANY(ARRAY[lower(emails[1]),lower(emails[2])]);
 IF (SELECT count(*) FROM harvest_v2_private.allowed_users)<>2 THEN RAISE EXCEPTION 'Both existing login accounts must be found'; END IF;
END $$;
-- Block legacy writers even if they kept the old app open. The DDL lock
-- serializes cutover with any outstanding legacy write.
CREATE FUNCTION harvest_v2_private.freeze_legacy() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN
   IF OLD.key='harvest-entries' AND OLD.shared IS TRUE THEN RAISE EXCEPTION 'Harvest storage migrated; refresh the app'; END IF;
 END IF;
 IF TG_OP <> 'DELETE' THEN
   IF NEW.key='harvest-entries' AND NEW.shared IS TRUE THEN RAISE EXCEPTION 'Harvest storage migrated; refresh the app'; END IF;
   RETURN NEW;
 END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER harvest_v2_freeze_legacy BEFORE INSERT OR UPDATE OR DELETE ON public.app_storage
FOR EACH ROW EXECUTE FUNCTION harvest_v2_private.freeze_legacy();
DO $$
DECLARE original jsonb; original_count bigint; copied_count bigint; copied jsonb;
BEGIN
 IF (SELECT count(*) FROM public.app_storage WHERE key='harvest-entries' AND shared IS TRUE)<>1 THEN
   RAISE EXCEPTION 'Expected exactly one legacy row; nothing migrated';
 END IF;
 SELECT (to_jsonb(value)#>>'{}')::jsonb INTO original FROM public.app_storage WHERE key='harvest-entries' AND shared IS TRUE;
 IF jsonb_typeof(original) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Legacy value not an array'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(original) e WHERE NOT harvest_v2_private.valid_entry(e)) THEN RAISE EXCEPTION 'Invalid legacy entry; migration cancelled'; END IF;
 original_count:=jsonb_array_length(original);
 IF (SELECT count(DISTINCT e->>'id') FROM jsonb_array_elements(original) e)<>original_count THEN RAISE EXCEPTION 'Duplicate IDs; migration cancelled'; END IF;
 INSERT INTO harvest_v2_private.records(id,payload,revision) SELECT e->>'id',e,0 FROM jsonb_array_elements(original) e;
 SELECT count(*),COALESCE(jsonb_agg(payload ORDER BY id COLLATE "C"),'[]'::jsonb) INTO copied_count,copied FROM harvest_v2_private.records;
 IF copied_count<>original_count OR copied IS DISTINCT FROM
  (SELECT COALESCE(jsonb_agg(e ORDER BY (e->>'id') COLLATE "C"),'[]'::jsonb) FROM jsonb_array_elements(original) e)
 THEN RAISE EXCEPTION 'Migration verification failed'; END IF;
END $$;
CREATE FUNCTION harvest_v2_private.snapshot() RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_build_object('epoch',m.epoch,'records',
   COALESCE((SELECT jsonb_agg(jsonb_build_object('entry',r.payload,'revision',r.revision) ORDER BY r.id)
   FROM harvest_v2_private.records r WHERE NOT r.deleted),'[]'::jsonb))
 FROM harvest_v2_private.meta m WHERE singleton
$$;
CREATE FUNCTION public.harvest_v2_list() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM harvest_v2_private.check_access();
 RETURN harvest_v2_private.snapshot();
END $$;
CREATE FUNCTION public.harvest_v2_apply(p_changes jsonb,p_mode text,p_epoch bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c jsonb; target text; op text; expected bigint; proposed jsonb; previous jsonb;
 current_revision bigint; was_deleted boolean; current_epoch bigint; next_epoch bigint; found_row boolean;
BEGIN
 PERFORM harvest_v2_private.check_access();
 IF p_mode IS NULL OR p_mode NOT IN ('normal','delete','restore') OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid request'; END IF;
 SELECT epoch INTO current_epoch FROM harvest_v2_private.meta WHERE singleton FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Migration not ready'; END IF;
 IF p_mode='restore' AND p_epoch IS DISTINCT FROM current_epoch THEN RAISE EXCEPTION 'harvest conflict: restore requires latest records'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_changes) x WHERE jsonb_typeof(x->'id') IS DISTINCT FROM 'string' OR length(x->>'id')=0) THEN RAISE EXCEPTION 'Invalid record ID'; END IF;
 IF (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(p_changes) x)<>jsonb_array_length(p_changes) THEN RAISE EXCEPTION 'Duplicate changes'; END IF;
 IF p_mode='delete' AND (jsonb_array_length(p_changes)<>1 OR p_changes->0->>'op' IS DISTINCT FROM 'delete') THEN RAISE EXCEPTION 'Only one explicit delete allowed'; END IF;
 IF jsonb_array_length(p_changes)=0 THEN RETURN harvest_v2_private.snapshot(); END IF;
 next_epoch:=current_epoch+1;
 FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
   target:=c->>'id'; op:=c->>'op'; proposed:=c->'entry';
   IF op IS NULL OR op NOT IN ('insert','update','delete') OR (op='delete' AND p_mode='normal') OR (p_mode='delete' AND op<>'delete') THEN RAISE EXCEPTION 'Invalid operation'; END IF;
   IF op<>'delete' AND (NOT harvest_v2_private.valid_entry(proposed) OR proposed->>'id' IS DISTINCT FROM target) THEN RAISE EXCEPTION 'Invalid entry'; END IF;
   SELECT payload,revision,deleted INTO previous,current_revision,was_deleted FROM harvest_v2_private.records WHERE id=target;
   found_row:=FOUND;
   IF op='insert' THEN
     IF found_row AND NOT(p_mode='restore' AND was_deleted) THEN RAISE EXCEPTION 'harvest conflict: ID already exists'; END IF;
     IF found_row THEN
       UPDATE harvest_v2_private.records SET payload=proposed,revision=next_epoch,deleted=false,updated_at=now() WHERE id=target;
     ELSE
       INSERT INTO harvest_v2_private.records(id,payload,revision) VALUES(target,proposed,next_epoch);
     END IF;
     INSERT INTO harvest_v2_private.history(entry_id,old_payload,new_payload,revision,actor) VALUES(target,NULL,proposed,next_epoch,auth.uid());
   ELSE
     expected:=(c->>'expected')::bigint;
     IF NOT found_row OR was_deleted OR expected IS DISTINCT FROM current_revision THEN RAISE EXCEPTION 'harvest conflict: record changed'; END IF;
     IF op='delete' THEN
       UPDATE harvest_v2_private.records SET deleted=true,revision=next_epoch,updated_at=now() WHERE id=target;
       INSERT INTO harvest_v2_private.history(entry_id,old_payload,new_payload,revision,actor) VALUES(target,previous,NULL,next_epoch,auth.uid());
     ELSE
       UPDATE harvest_v2_private.records SET payload=proposed,revision=next_epoch,updated_at=now() WHERE id=target;
       INSERT INTO harvest_v2_private.history(entry_id,old_payload,new_payload,revision,actor) VALUES(target,previous,proposed,next_epoch,auth.uid());
     END IF;
   END IF;
 END LOOP;
 IF p_mode='restore' AND NOT EXISTS(SELECT 1 FROM harvest_v2_private.records WHERE NOT deleted) THEN RAISE EXCEPTION 'Empty restore prohibited'; END IF;
 UPDATE harvest_v2_private.meta SET epoch=next_epoch WHERE singleton;
 RETURN harvest_v2_private.snapshot();
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA harvest_v2_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.harvest_v2_list() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.harvest_v2_apply(jsonb,text,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.harvest_v2_list() TO authenticated;
GRANT EXECUTE ON FUNCTION public.harvest_v2_apply(jsonb,text,bigint) TO authenticated;
COMMIT;
-- Original shared row remains intact; count verification before commit above.
-- Do NOT disable the freeze trigger to roll back after any new v2 write.
SELECT count(*) AS migrated_records, count(DISTINCT id) AS unique_ids,
 sum((payload->>'amount')::numeric) AS total_kg,
 (SELECT count(*) FROM harvest_v2_private.allowed_users) AS allowed_users
 FROM harvest_v2_private.records WHERE NOT deleted;
