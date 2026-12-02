-- Announcements used to print the author's email as their public name when the
-- author had not set a display name (audit 2026-12-02, SL). New announcements store
-- the display name or nothing (functions/api/announcements.js). This clears the
-- emails already stored; the announcements themselves are untouched and show no name.
-- Not reversible (the emails are removed on purpose). Safe to run more than once.
UPDATE announcements SET author_name = NULL WHERE author_name LIKE '%@%';
