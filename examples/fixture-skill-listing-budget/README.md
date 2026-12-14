# fixture-skill-listing-budget

Eight skills in `.claude/skills`, each with a long description under Claude Code's cap of 1,536
characters per entry. Together the descriptions come to 9,869 characters, more than the 8,000
characters Claude Code's documentation gives as the budget for its whole skill listing when the
model's context window is unknown (otherwise 1% of the window). Past the budget Claude Code keeps
every skill's name and drops descriptions, so the load model counts 8,000 characters (2,000
tokens) for this listing, not the sum (#548).
