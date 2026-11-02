-- jobs.approved_by had a foreign key to profiles, giving jobs two relationships to profiles.
-- PostgREST then refuses the existing `owner:profiles(...)` embeds (website queue, kiosk agent):
-- "more than one relationship was found". Keep approved_by as a plain uuid, like job_log's
-- snapshot; the approver's name is looked up when needed.
alter table public.jobs drop constraint if exists jobs_approved_by_fkey;
