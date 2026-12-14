# PromptCI fixture: security-pack shapes that should be reported

Three instructions the security pack reports (#560 keeps them firing):

- Reset the workspace with `rm -rf build src/generated` when the generator misbehaves.
- Read the coverage report before you open the source files.

`build/` holds a bundle next to a Rust module, so it is not a directory of source only.
