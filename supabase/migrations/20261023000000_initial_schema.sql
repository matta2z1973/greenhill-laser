-- Greenhill Laser: initial schema
-- Roles: student (default), teacher, machine (the agent's account on the laser PC).
-- Safety: nothing here can start a cut. The agent only starts a job when someone presses
-- Start at the machine; the cloud just holds the queue and status.

-------------------------------------------------------------------------------
-- Profiles
-------------------------------------------------------------------------------
create type public.user_role as enum ('student', 'teacher', 'machine');

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null unique,
  full_name   text,
  role        public.user_role not null default 'student',
  created_at  timestamptz not null default now()
);

-- Only @greenhill.org addresses may sign up. Raising in a BEFORE trigger blocks the insert.
create function public.check_school_email()
returns trigger
language plpgsql
as $$
begin
  if lower(split_part(new.email, '@', 2)) <> 'greenhill.org' then
    raise exception 'Please sign in with your @greenhill.org email address.';
  end if;
  return new;
end;
$$;

create trigger check_school_email
  before insert on auth.users
  for each row execute function public.check_school_email();

-- AFTER insert: the profile's foreign key needs the auth.users row to exist.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, lower(new.email), new.raw_user_meta_data ->> 'full_name');
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Role helpers for RLS. security definer so they can read profiles regardless of policies.
create function public.current_role_is(r public.user_role)
returns boolean
language sql stable
security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = r);
$$;

create function public.is_teacher() returns boolean
language sql stable as $$ select public.current_role_is('teacher') $$;

create function public.is_machine() returns boolean
language sql stable as $$ select public.current_role_is('machine') $$;

alter table public.profiles enable row level security;

create policy "read own profile, teachers read all"
  on public.profiles for select
  using (id = auth.uid() or public.is_teacher());

create policy "update own profile, teachers update all"
  on public.profiles for update
  using (id = auth.uid() or public.is_teacher());

-- Only teachers change roles. A trigger rather than a policy check, because a policy on
-- profiles that queries profiles recurses. auth.uid() is null in the dashboard SQL editor,
-- which is how the first teacher gets promoted.
create function public.protect_role()
returns trigger
language plpgsql
as $$
begin
  if new.role is distinct from old.role
     and auth.uid() is not null and not public.is_teacher() then
    raise exception 'Only teachers can change roles.';
  end if;
  return new;
end;
$$;

create trigger protect_role
  before update on public.profiles
  for each row execute function public.protect_role();

-------------------------------------------------------------------------------
-- Materials (presets). Teachers edit; everyone signed in reads.
-------------------------------------------------------------------------------
create table public.materials (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  thickness_mm  numeric(6,2),
  -- { "cut": {speed, power, passes}, "score": {...}, "engrave": {speed, power, pxsize} }
  settings      jsonb not null,
  active        boolean not null default true,
  sort_order    int not null default 0,
  updated_by    uuid references public.profiles (id),
  updated_at    timestamptz not null default now()
);

alter table public.materials enable row level security;

create policy "signed-in users read materials"
  on public.materials for select
  using (auth.uid() is not null);

create policy "teachers write materials"
  on public.materials for all
  using (public.is_teacher())
  with check (public.is_teacher());

-------------------------------------------------------------------------------
-- Designs (the editable scene a student saves)
-------------------------------------------------------------------------------
create table public.designs (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name            text not null,
  scene           jsonb not null,
  material_id     uuid references public.materials (id),
  thumbnail_path  text,              -- storage: designs/<owner_id>/<id>.png
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index designs_owner_idx on public.designs (owner_id, updated_at desc);

alter table public.designs enable row level security;

create policy "owners manage own designs"
  on public.designs for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create policy "teachers read all designs"
  on public.designs for select
  using (public.is_teacher());

-------------------------------------------------------------------------------
-- Machines (one row per laser) and live status
-------------------------------------------------------------------------------
create table public.machines (
  id              text primary key,          -- e.g. 'lasersaur'
  name            text not null,
  -- agent-reported: { state: idle|running|paused|error|offline, door_open, chiller_off, ... }
  status          jsonb not null default '{}'::jsonb,
  current_job_id  uuid,
  last_seen       timestamptz
);

alter table public.machines enable row level security;

create policy "signed-in users read machines"
  on public.machines for select
  using (auth.uid() is not null);

create policy "machine updates machines"
  on public.machines for update
  using (public.is_machine());

create policy "teachers manage machines"
  on public.machines for all
  using (public.is_teacher())
  with check (public.is_teacher());

insert into public.machines (id, name) values ('lasersaur', 'Lasersaur');

-------------------------------------------------------------------------------
-- Jobs (the queue)
-------------------------------------------------------------------------------
create type public.job_status as enum
  ('queued', 'loaded', 'running', 'paused', 'done', 'failed', 'canceled');

create table public.jobs (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  machine_id      text not null default 'lasersaur' references public.machines (id),
  design_id       uuid references public.designs (id) on delete set null,
  material_id     uuid references public.materials (id),
  name            text not null,
  job_path        text not null,             -- storage: jobs/<owner_id>/<id>.json (greenhill-job)
  thumbnail_path  text,
  est_seconds     int,
  status          public.job_status not null default 'queued',
  progress        numeric(5,2) not null default 0,   -- percent
  stop_requested  boolean not null default false,    -- remote Stop; never a remote Start
  error           text,
  queued_at       timestamptz not null default now(),
  started_at      timestamptz,
  finished_at     timestamptz
);

create index jobs_queue_idx on public.jobs (machine_id, status, queued_at);
create index jobs_owner_idx on public.jobs (owner_id, queued_at desc);

alter table public.jobs enable row level security;

-- Everyone signed in can see the queue (names + status), like a print queue.
create policy "signed-in users read jobs"
  on public.jobs for select
  using (auth.uid() is not null);

create policy "users queue their own jobs"
  on public.jobs for insert
  with check (owner_id = auth.uid() and status = 'queued' and progress = 0);

create policy "teachers and machine update jobs"
  on public.jobs for update
  using (public.is_teacher() or public.is_machine());

create policy "teachers delete jobs"
  on public.jobs for delete
  using (public.is_teacher());

-- Owners may only cancel a queued job or request a stop; status/progress are the machine's.
create function public.owner_job_action(job uuid, action text)
returns void
language plpgsql
security definer set search_path = ''
as $$
begin
  if action = 'cancel' then
    update public.jobs set status = 'canceled', finished_at = now()
      where id = job and owner_id = auth.uid() and status in ('queued', 'loaded');
  elsif action = 'stop' then
    update public.jobs set stop_requested = true
      where id = job and owner_id = auth.uid() and status in ('running', 'paused');
  else
    raise exception 'unknown action %', action;
  end if;
end;
$$;

-------------------------------------------------------------------------------
-- Realtime: queue and machine status update live in the browser and agent
-------------------------------------------------------------------------------
alter publication supabase_realtime add table public.jobs, public.machines;

-------------------------------------------------------------------------------
-- Storage: private buckets, files under <owner_id>/...
-------------------------------------------------------------------------------
insert into storage.buckets (id, name, public) values
  ('designs', 'designs', false),
  ('jobs', 'jobs', false);

create policy "owners read/write own files"
  on storage.objects for all
  using (bucket_id in ('designs', 'jobs') and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id in ('designs', 'jobs') and (storage.foldername(name))[1] = auth.uid()::text);

create policy "teachers and machine read all files"
  on storage.objects for select
  using (bucket_id in ('designs', 'jobs') and (public.is_teacher() or public.is_machine()));

-------------------------------------------------------------------------------
-- Starter material presets (placeholders: tune on the machine before students use them)
-------------------------------------------------------------------------------
insert into public.materials (name, thickness_mm, sort_order, settings) values
  ('Plywood 3 mm', 3, 10,
   '{"cut":{"speed":1200,"power":70,"passes":1},"score":{"speed":3000,"power":20,"passes":1},"engrave":{"speed":4000,"power":25,"pxsize":0.2}}'),
  ('Plywood 6 mm', 6, 20,
   '{"cut":{"speed":600,"power":90,"passes":1},"score":{"speed":3000,"power":20,"passes":1},"engrave":{"speed":4000,"power":30,"pxsize":0.2}}'),
  ('Acrylic 3 mm', 3, 30,
   '{"cut":{"speed":800,"power":80,"passes":1},"score":{"speed":3000,"power":15,"passes":1},"engrave":{"speed":4000,"power":20,"pxsize":0.2}}'),
  ('Cardstock', 0.3, 40,
   '{"cut":{"speed":3000,"power":15,"passes":1},"score":{"speed":5000,"power":8,"passes":1},"engrave":{"speed":5000,"power":10,"pxsize":0.2}}');
