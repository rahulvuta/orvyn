Let me remove a role I made and no longer want.

- `POST /api/roles/<id>/remove` removes it. It is no longer listed, and no new agent can get it, also after a restart.
- The roles that come with Orvyn cannot be removed.
- The role that reviews submitted changes cannot be removed while it has that job.
- Agents that already have the role keep it and go on working, including when their session is opened again.
- Its name is free again for another role.

What is not allowed is refused like any other bad input, and nothing changes. The server is enough, I will add the button myself. Add tests.
