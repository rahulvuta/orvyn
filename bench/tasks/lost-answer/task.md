Something is wrong with agents that ask each other questions. Claude 1 sends Codex 1 a request and ends its turn. It shows "Waiting for an answer from Codex 1", as it should. Codex 1 answers, but Claude 1 keeps waiting. The answer only reaches it after I write to Claude 1 myself.

Expected: the answer starts Claude 1's next turn. An agent that I paused must still stay paused, whoever writes to it.

Find the cause, fix it, and add a test that would have caught it.
