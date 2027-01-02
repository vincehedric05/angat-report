-- =====================================================================
-- Angat Watch: database schema (Supabase / Postgres)
-- Final state as built so far (reports, routing by department, response
-- records, announcements, staff roles, private photo storage).
--
-- HOW TO USE
--   * NEW, empty Supabase project: run this whole file once in
--     SQL Editor. Run it in one go; the order matters.
--   * A project that already has these tables: do NOT run it again
--     (it fails with "already exists"). Use it as a reference.
--
-- This file contains no keys, passwords, or personal data.
-- =====================================================================


-- 1. TYPES --------------------------------------------------------------
create type incident_type as enum
  ('fire','accident','flood','landslide','medical','crime','other');

create type report_status as enum
  ('pending','verified','responding','resolved','rejected');

create type user_role as enum ('resident','responder','admin');


-- 2. TABLES -------------------------------------------------------------

-- every incident report, from every channel
create table reports (
  id uuid primary key default gen_random_uuid(),
  client_id text unique,                         -- id made by the phone; stops duplicates on retry
  type incident_type not null,
  description text check (char_length(description) <= 200),
  lat double precision not null check (lat between 14.85 and 15.05),   -- inside the Angat box
  lng double precision not null check (lng between 120.95 and 121.15),
  accuracy_m integer,
  location_source text not null default 'gps'
    check (location_source in ('gps','manual')),
  photo_path text,                               -- file name in the private report-photos bucket
  channel text not null default 'online'
    check (channel in ('online','facebook','sms')),
  device_id text,                                -- random id per phone, only used to limit spam
  -- contact details: filled only when the resident chose to share them
  reporter_name text check (char_length(reporter_name) <= 80),
  reporter_phone text check (char_length(reporter_phone) <= 20),
  reporter_barangay text check (char_length(reporter_barangay) <= 40),
  -- which department the report belongs to (set on arrival, changed by forwarding)
  assigned_agency text
    check (assigned_agency in ('MDRRMO','Fire','Police','Health','Other')),
  status report_status not null default 'pending',
  reported_at timestamptz,                       -- the phone's clock (an offline report can arrive late)
  created_at timestamptz not null default now(),
  -- note: a staff account that verified reports cannot be deleted; disable it instead
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  resolved_at timestamptz
);
create index reports_status_created on reports (status, created_at desc);

-- one row per staff account. An admin with no agency is the overall admin;
-- an admin with an agency manages only that department
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role user_role not null default 'resident',
  display_name text,
  agency text check (agency in ('MDRRMO','Fire','Police','Health','Other')),
  position text check (char_length(position) <= 60),
  phone text check (char_length(phone) <= 20),
  created_at timestamptz not null default now()
);

-- the response record: one row per action on a report (never edited by staff)
create table responses (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references reports(id) on delete cascade,
  user_id uuid references profiles(id) on delete set null,
  action text not null check (action in
    ('verified','rejected','assigned','forwarded','responding','resolved','reopened')),
  agency text check (agency in ('MDRRMO','Fire','Police','Health','Other')),
  note text check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);
create index responses_report on responses (report_id, created_at);

-- notices posted by the admin and shown to every resident
create table announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  body text not null check (char_length(body) between 1 and 500),
  severity text not null default 'info' check (severity in ('info','warning','urgent')),
  created_by uuid default auth.uid() references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  active boolean not null default true
);

-- not used by the app yet (planned: numbers editable without a new APK)
create table emergency_contacts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  emoji text,
  numbers jsonb not null default '[]',           -- [{"label":"Landline","number":"..."}]
  sort_order int not null default 0,
  active boolean not null default true
);

-- not used by the app yet (planned: clinics, schools, evacuation centers on the map)
create table facilities (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in
    ('school','clinic','hospital','evacuation_center','fire_station',
     'police','barangay_hall','other')),
  lat double precision not null,
  lng double precision not null,
  address text,
  barangay text,
  capacity int,
  phone text,
  source text not null default 'osm',            -- 'osm' or 'mdrrmo'
  verified boolean not null default false,
  active boolean not null default true
);


-- 3. HELPER FUNCTIONS ---------------------------------------------------
-- (security definer: they read profiles without being blocked by its own rules)

-- staff = an admin or a responder
create or replace function public.is_responder()
returns boolean
language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('responder', 'admin')
  );
$$;

-- overall admin only: announcements, and forwarding without a note
create or replace function public.is_admin()
returns boolean
language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and agency is null
  );
$$;

-- who may see a report with a given department: the overall admin sees all;
-- department admins and responders see only their own department's reports
create or replace function public.can_see_report(report_agency text)
returns boolean
language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and (
        (p.role = 'admin' and p.agency is null)
        or (p.role in ('admin', 'responder') and p.agency = report_agency)
      )
  );
$$;


-- 4. ROW LEVEL SECURITY -------------------------------------------------
alter table reports enable row level security;
alter table profiles enable row level security;
alter table responses enable row level security;
alter table announcements enable row level security;
alter table emergency_contacts enable row level security;
alter table facilities enable row level security;

-- public reference data
create policy "read contacts" on emergency_contacts
  for select using (active);

create policy "read facilities" on facilities
  for select using (active);

-- profiles: everyone staff sees their own; staff see each other; people edit their own details
create policy "read own profile" on profiles
  for select using (auth.uid() = id);

create policy "staff read staff" on profiles
  for select to authenticated using (public.is_responder());

create policy "update own profile" on profiles
  for update to authenticated
  using (auth.uid() = id) with check (auth.uid() = id);

-- reports: there is NO public insert. Reports arrive through the submit-report
-- Edge Function (service key). Staff only see and change what their role allows.
create policy "staff read reports" on reports
  for select to authenticated
  using (public.can_see_report(assigned_agency));

-- forwarding to another department goes through forward_report() below: Postgres
-- refuses a direct update that would leave the report invisible to the responder
create policy "staff review reports" on reports
  for update to authenticated
  using (public.can_see_report(assigned_agency))
  with check (public.is_responder());

-- response records: only for reports the person can see
create policy "staff read responses" on responses
  for select to authenticated
  using (exists (select 1 from reports r where r.id = report_id));

create policy "staff add responses" on responses
  for insert to authenticated
  with check (
    public.is_responder()
    and user_id = auth.uid()
    and exists (select 1 from reports r where r.id = report_id)
  );

-- announcements: everyone sees the ones that are on; only admins manage them
create policy "public read announcements" on announcements
  for select using (active and (expires_at is null or expires_at > now()));

create policy "admin manage announcements" on announcements
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- moves a report to another department and writes the response record in one step
create or replace function public.forward_report(
  p_report_id uuid, p_agency text, p_note text default null
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  perform 1 from reports r
    where r.id = p_report_id and public.can_see_report(r.assigned_agency)
    for update;
  if not found then
    raise exception 'Report not found' using errcode = '42501';
  end if;
  if p_agency is null then
    raise exception 'Choose a department' using errcode = '22023';
  end if;
  if not public.is_admin() and coalesce(trim(p_note), '') = '' then
    raise exception 'Add a note' using errcode = '22023';
  end if;
  update reports set assigned_agency = p_agency where id = p_report_id;
  insert into responses (report_id, user_id, action, agency, note)
    values (p_report_id, auth.uid(), 'assigned', p_agency, nullif(trim(p_note), ''));
end;
$$;
revoke all on function public.forward_report(uuid, text, text) from public, anon;
grant execute on function public.forward_report(uuid, text, text) to authenticated;


-- 5. WHAT THE PUBLIC MAP MAY SEE ----------------------------------------
-- verified reports only, with no contact details, device id, or photo
create view public_reports with (security_barrier = true) as
  select id, type, description, lat, lng, status, created_at
  from reports
  where status in ('verified','responding');


-- 6. PHOTO STORAGE (private bucket) -------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('report-photos', 'report-photos', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;

-- staff open photos through short-lived signed links, and only for reports they can see
create policy "responders read photos" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'report-photos'
    and exists (select 1 from public.reports r where r.photo_path = storage.objects.name)
  );


-- 7. PERMISSIONS --------------------------------------------------------
-- New Supabase projects need explicit grants: a missing grant gives
-- "permission denied", even for the server key.
grant usage on schema public to service_role, anon, authenticated;

-- Older projects do the opposite: they give the public and every login full access
-- to new tables. Take that away first, so only the grants below apply.
revoke all on reports, profiles, responses, announcements,
  emergency_contacts, facilities, public_reports from public, anon, authenticated;

-- the server functions (service_role) can use everything
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- anyone (not logged in)
grant select on emergency_contacts to anon, authenticated;
grant select on facilities to anon, authenticated;
grant select on public_reports to anon;
grant select on announcements to anon, authenticated;

-- helper functions
grant execute on function public.is_responder() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.can_see_report(text) to authenticated;

-- staff (logged in)
grant select on profiles to authenticated;
-- people may change only these columns of their own profile.
-- role and agency are NOT included: only an admin changes them.
grant update (display_name, position, phone) on profiles to authenticated;

grant select on reports to authenticated;
grant update (status, description, verified_by, verified_at, resolved_at, assigned_agency)
  on reports to authenticated;

grant select, insert on responses to authenticated;
grant insert, update, delete on announcements to authenticated;


-- 8. STAFF ALERTS ON PHONES ---------------------------------------------
-- Replace YOUR-PROJECT-REF below with the project's own reference before running.
-- pg_net lets the database call the notify-staff function.
create extension if not exists pg_net with schema extensions;

-- phones that get alerts: one row per phone with a staff login
create table staff_devices (
  token text primary key check (char_length(token) between 20 and 4096),  -- Firebase's id for the phone
  user_id uuid not null references profiles(id) on delete cascade,
  updated_at timestamptz not null default now()
);

-- alerts waiting for the notify-staff function; a row is removed when it is picked up
create table notification_queue (
  id bigint generated always as identity primary key,
  report_id uuid not null references reports(id) on delete cascade,
  agency text not null,
  forwarded boolean not null,
  actor uuid,                                    -- who forwarded it; gets no alert about it
  created_at timestamptz not null default now()
);

-- no policies and no grants: staff use the functions below, the server uses its own key
alter table staff_devices enable row level security;
alter table notification_queue enable row level security;
revoke all on staff_devices, notification_queue from public, anon, authenticated;
grant select, insert, update, delete on staff_devices, notification_queue to service_role;

-- the app calls this after a staff login; the phone now belongs to this account
create or replace function public.register_device(p_token text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_responder() then
    raise exception 'Staff only' using errcode = '42501';
  end if;
  insert into staff_devices (token, user_id) values (p_token, auth.uid())
    on conflict (token) do update set user_id = excluded.user_id, updated_at = now();
end;
$$;

-- called after logout, when there is no login any more. Knowing the long random id is the proof.
create or replace function public.forget_device(p_token text)
returns void
language sql security definer set search_path = public
as $$
  delete from staff_devices where token = p_token;
$$;

-- hands the waiting alerts to notify-staff, once. Same rule as can_see_report(): the overall
-- admin gets all, everyone else only their own department. Disabled accounts get nothing.
create or replace function public.claim_notifications()
returns table (report_id uuid, report_type text, agency text, forwarded boolean, token text)
language sql security definer set search_path = public
as $$
  with waiting as (delete from notification_queue where id > 0 returning *)
  select r.id, r.type::text, w.agency, w.forwarded, d.token
  from waiting w
  join reports r on r.id = w.report_id and r.assigned_agency = w.agency
  join profiles p on (p.role = 'admin' and p.agency is null)
    or (p.role in ('admin', 'responder') and p.agency = w.agency)
  join auth.users u on u.id = p.id and (u.banned_until is null or u.banned_until < now())
  join staff_devices d on d.user_id = p.id
  where w.created_at > now() - interval '1 hour'
    and p.id is distinct from w.actor;
$$;

revoke all on function public.register_device(text) from public, anon;
revoke all on function public.forget_device(text) from public;
revoke all on function public.claim_notifications() from public, anon, authenticated;
grant execute on function public.register_device(text) to authenticated;
grant execute on function public.forget_device(text) to anon, authenticated;
grant execute on function public.claim_notifications() to service_role;

-- runs when a report arrives or moves to another department
create or replace function public.queue_notification()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.assigned_agency is null or new.status in ('resolved', 'rejected') then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.assigned_agency is not distinct from old.assigned_agency then
    return null;
  end if;
  insert into notification_queue (report_id, agency, forwarded, actor)
    values (new.id, new.assigned_agency, tg_op = 'UPDATE', auth.uid());
  perform net.http_post(
    url := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/notify-staff',
    timeout_milliseconds := 10000
  );
  return null;
exception when others then
  -- a problem with alerts must never stop a report from being saved
  raise warning 'Alert not queued: %', sqlerrm;
  return null;
end;
$$;
revoke all on function public.queue_notification() from public, anon, authenticated;

create trigger reports_notify
  after insert or update of assigned_agency on reports
  for each row execute function public.queue_notification();


-- 9. AFTER THIS FILE HAS RUN ---------------------------------------------
-- a) FIRST ADMIN
--    Dashboard: Authentication -> Users -> Add user -> Create new user
--    (tick auto confirm). Then run, with that email:
--
--    insert into profiles (id, role, display_name)
--    select id, 'admin', 'Admin name' from auth.users
--    where lower(trim(email)) = lower(trim('ADMIN@example.com'))
--    on conflict (id) do update set role = 'admin';
--
-- b) SETTINGS THAT ARE NOT SQL (set them in the dashboard)
--    * Authentication: turn OFF "Allow new users to sign up".
--    * Edge Functions: deploy submit-report, admin-users and notify-staff, each
--      with JWT verification turned OFF (they check access themselves).
--    * Edge Function secret FCM_SERVICE_ACCOUNT: the full text of the Firebase
--      service account file. Never commit that file.
--    * Never put the service_role / secret key in an app, a web page,
--      a chat, or git.
--
-- c) STAFF ACCOUNTS
--    Create them with the staff admin page (tools/angat-staff-admin.html),
--    or with SQL:
--
--    insert into profiles (id, role, display_name, agency)
--    select id, 'responder', 'Name', 'Fire' from auth.users
--    where email = 'FIRE@example.com';
--
-- d) QUICK CHECK (should list 12 policies)
--    select tablename, policyname from pg_policies
--    where schemaname in ('public','storage') order by 1, 2;
