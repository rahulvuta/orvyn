Let me rename an agent. "Claude 1" says nothing about what it works on.

- `POST /api/agents/<id>/name` with `{"name": "Ada"}` renames it. Spaces around the name are dropped.
- A name has 1 to 40 characters. No two agents of a repository may ever have the same name, whatever the capitals, and that also holds for agents that are added later. A name that breaks a rule is refused like any other bad input, and nothing changes.
- An agent may be given its own name again, for example with other capitals.
- Browsers that are open hear about the new name without a reload.
- Other agents reach it by the new name from then on, and its messages carry the new name.

The server is enough, I will add the button myself. Add tests.
