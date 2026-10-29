-- Teachers can add another teacher by email before that person has ever signed in: the
-- invite waits here and handle_new_user applies it on their first sign-in. (Someone who
-- already has an account is simply promoted on the Users tab.)
create table public.role_invites (
  email       text primary key
              check (email = lower(email) and split_part(email, '@', 2) = 'greenhill.org'),
  -- only teacher invites for now; students need none and the machine account is set by hand
  role        public.user_role not null default 'teacher' check (role = 'teacher'),
  invited_by  uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now()
);

alter table public.role_invites enable row level security;

create policy "teachers manage invites"
  on public.role_invites for all
  using (public.is_teacher())
  with check (public.is_teacher());

-- First sign-in: take the invited role (if any) and use the invite up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  invited public.user_role;
begin
  delete from public.role_invites where email = lower(new.email) returning role into invited;
  insert into public.profiles (id, email, full_name, role)
  values (new.id, lower(new.email), new.raw_user_meta_data ->> 'full_name',
          coalesce(invited, 'student'));
  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
