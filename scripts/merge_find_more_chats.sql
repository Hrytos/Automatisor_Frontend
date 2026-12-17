-- 2026-12-15: two background "find more sites" searches were saved as their own chats
-- (a bug, now fixed). Move their messages to the end of the chat they belong to, then
-- delete the stray chats.
begin;
update automatisor_chatbot p
set messages = p.messages || o.messages, updated_at = greatest(p.updated_at, o.updated_at)
from automatisor_chatbot o
where (p.session_id, o.session_id) in (
  ('f8e53186-01af-4e52-b10c-9bb0f99c53b1'::uuid, '2fcecc5a-22f0-4ed8-b9f3-78c90a31bfeb'::uuid),  -- sites around idaho
  ('03084c2c-c9f7-4e46-977e-890d8ec4c035'::uuid, '661cad4e-9c82-4947-904b-b696ae1cec05'::uuid)   -- warehouses near montana
);
delete from automatisor_chatbot
where session_id in ('2fcecc5a-22f0-4ed8-b9f3-78c90a31bfeb', '661cad4e-9c82-4947-904b-b696ae1cec05');
commit;
