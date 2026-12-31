# Agent guide

This project packs, checks and signs the release archives of a small shop.

## Tools

Never run a tool with a flag that this table does not list.

| Tool   | Binary    | Invocation |
| ------ | --------- | ---------- | ------ |
| Packer | `packkit` | `packkit build [--mode fast\|full]`, with the list of files on stdin. Fast mode leaves out the checksum step. When the packer has moved to the shared cache (its `--version` names `[shared]`): fast mode adds `--cache shared`, full mode passes `--cache none`, and a rebuild is refused (start it on the build host) |
| Linter | `lintkit` | `lintkit run --format json`, report on stdout: a client of the review server, stopped after 30 s without a request. A rule file that could not be read gives exit code 2. |
| Signer | `signkit` | `signkit sign --key <id>`, with the signature written next to the archive. The key is read from the agent of the release owner, and a key file is never passed. |
| Courier | `courierkit` | `courierkit push --target <name>`, one target for each run. A push that is cut off is taken up again from the last whole file. |

The packer was written for the first shop and has grown with each one since. Its fast mode came
with the second shop, whose archives took most of an hour to pack, and the shared cache with the
third, where two build hosts packed the same files. The linter began as a script that looked for
tabs. It now reads every rule file of the project and reports in the format that the review server
reads, which is why its report goes to stdout and nothing else does.

The signer and the courier are the two tools that reach outside the build host. Both were once one
tool, and they were split after a push that went out with no signature. Since then the courier has
looked for the signature next to each archive and has left an archive without one where it is. The
tools are released together, so their versions stay equal, and the table above is checked against
them on each release.

A new tool is added to the table in the release that first ships it. Its row names the binary as it
is installed on the build host, not as it is called in the source tree, since the two have differed
before. A tool that is taken out keeps its row for one release, with a note that says what took its
place, so that a script written for the old tool fails with a message a person can act on.
