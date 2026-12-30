-- Normalize literal '\n' escape sequences from initial seed bodies into real newlines.
UPDATE posts
SET body = replace(body, '\n', char(10))
WHERE instr(body, '\n') > 0;
