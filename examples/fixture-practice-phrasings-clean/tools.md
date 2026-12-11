# Widget tool helpers

This guide is for people calling the widget library. It is not read by any agent.

A helper never runs on its own: you call it from your code. It won't retry a failed call.
Don't pass a closed client to a helper; it cannot reopen it.
