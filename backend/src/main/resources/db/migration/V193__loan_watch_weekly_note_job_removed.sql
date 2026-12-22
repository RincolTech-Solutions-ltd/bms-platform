-- V193: the scheduler forgets the weekly note job of Loans to watch (issue #1375, ADR-212). V192 is the highest version on main
-- and in every open pull request; the number is checked again at merge (ADR-206).
--
-- The release that carries this file no longer has the job. db-scheduler keeps the row of a task it does not know for 14 days, and
-- the platform's monitor reports a row whose time has passed as overdue, so operators would get a false alert. Only that one row
-- goes; lending_watch_notes and every other task stay. If the release before this one is started again, it puts the row back by
-- itself when it starts.

DELETE FROM scheduled_tasks WHERE task_name = 'lending.loan-watch-weekly-note';
