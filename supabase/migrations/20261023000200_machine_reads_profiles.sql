-- The kiosk shows who queued each job, so the machine account reads names/emails.
create policy "machine reads profiles"
  on public.profiles for select
  using (public.is_machine());
