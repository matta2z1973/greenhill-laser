-- Queue tiles with thumbnails, a finished-jobs archive, and swipe-to-delete.
-- Safe to run twice: it may already have been applied by hand in the SQL Editor before
-- migrations were deployed automatically.

-- Job thumbnails: everyone signed in may see them (the queue is shared, like a print queue),
-- so they live in their own bucket rather than next to the private job files.
insert into storage.buckets (id, name, public) values ('job-thumbs', 'job-thumbs', false)
  on conflict (id) do nothing;

drop policy if exists "signed-in users read job thumbnails" on storage.objects;
create policy "signed-in users read job thumbnails"
  on storage.objects for select
  using (bucket_id = 'job-thumbs' and auth.uid() is not null);

drop policy if exists "owners add own job thumbnails" on storage.objects;
create policy "owners add own job thumbnails"
  on storage.objects for insert
  with check (bucket_id = 'job-thumbs' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "owners delete own job thumbnails" on storage.objects;
create policy "owners delete own job thumbnails"
  on storage.objects for delete
  using (bucket_id = 'job-thumbs' and (storage.foldername(name))[1] = auth.uid()::text);

-- Deleting a job (queue or archive) also removes its files.
drop policy if exists "teachers and machine delete job files" on storage.objects;
create policy "teachers and machine delete job files"
  on storage.objects for delete
  using (bucket_id in ('jobs', 'job-thumbs') and (public.is_teacher() or public.is_machine()));

-- Owners delete their own jobs and the kiosk deletes any, but never one that is cutting:
-- stop it first. (Teachers could already delete any job.)
drop policy if exists "owners delete own jobs unless cutting" on public.jobs;
create policy "owners delete own jobs unless cutting"
  on public.jobs for delete
  using (owner_id = auth.uid() and status not in ('running', 'paused'));

drop policy if exists "machine deletes jobs unless cutting" on public.jobs;
create policy "machine deletes jobs unless cutting"
  on public.jobs for delete
  using (public.is_machine() and status not in ('running', 'paused'));

-- Archive lists are filtered by when jobs finished.
create index if not exists jobs_archive_idx on public.jobs (machine_id, finished_at desc);
