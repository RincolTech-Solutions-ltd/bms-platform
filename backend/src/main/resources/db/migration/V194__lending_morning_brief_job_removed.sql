-- V194: the scheduler forgets the lending morning brief's job (issue #1377, ADR-215). V193 is the highest version on main and no
-- open pull request holds a migration; the number is checked again at merge (ADR-206).
--
-- The brief is written each time it is opened, so the release that carries this file no longer has the job. As for V193, a row of a
-- task the scheduler does not know would be reported as overdue by the platform's monitor. Only that one row goes. The briefs
-- stored before stay in lending_ai_briefs and are no longer read. If the release before this one is started again, it puts the
-- row back by itself.

DELETE FROM scheduled_tasks WHERE task_name = 'lending.advisor-daily-brief';
