-- Performance for a handful of people using the app at the same time. Safe to run more than once.
-- The history of one booking (and any other "what happened to this row") looked through the whole audit log; now it is an index lookup.
create index if not exists audit_log_entity_idx on public.audit_log (entity, entity_id, id desc);
-- the calendar and machine pages ask for "not cancelled, ends later than now": a partial index keeps that small as old bookings pile up
create index if not exists calendar_events_live_idx on public.calendar_events (ends_at) where cancelled_at is null;
-- messages: the unread counter and the thread list
create index if not exists messages_recipient_unread_idx on public.messages (recipient_id, id desc);
analyze public.audit_log; analyze public.calendar_events;
