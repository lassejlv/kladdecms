-- Users created before cloud mode existed could only sign up through the self-hosted ADMIN_EMAIL path, and
-- 0001_workspaces gave exactly those users a backfilled workspace with id 'ws_' || user.id. Mark them verified so
-- turning on cloud mode (which requires a verified email) does not lock them out.
UPDATE `user` SET `email_verified` = 1
WHERE `email_verified` = 0 AND EXISTS (SELECT 1 FROM `organization` WHERE `organization`.`id` = 'ws_' || `user`.`id`);
