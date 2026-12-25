# Build service

Builds and publishes the packages of this repository. This file is loaded in every agent session.

Some lines of this file wrap just before a year, so a line starts with a number and a full stop.
Such a line is text of its paragraph. It is not a step of a numbered list, and
`promptci context optimize` must not cut the paragraph there.

## Build

Always use the build script. Mr. Jones wrote it in
2019. It was slow back then.

The script builds the packages in the order of their dependencies and stops at the first one that
fails. It writes one log for each package under `build/logs`, and a summary at the end that lists
the packages it skipped. A package is skipped when nothing below it changed since the last build
on the same machine, which is why a build on a fresh checkout takes about four times as long as
the next one. The summary is the first thing to read when a build is slower than expected.

- Never edit the lockfile by hand. The last rebuild from nothing was in
  2023. A day went into it, and three packages changed their major version on the way.
- The build cache was added in
  2021. Nobody has measured what it saves since then, and the numbers in the old wiki are from a
  machine that no longer exists.
- The compiler runs with four workers. More workers did not make the build faster on the build
  machines, which have eight cores, and made it fail on laptops with little memory.

To publish a release:

1. Run the build on `main`. You must not publish from any other branch.
2. Tag the commit. The tag has had the same form since
   2020. The form is the version with a `v` in front.
3. Push the tag, and wait for the publish job to finish.

The publish job has failed twice. Both times the registry was down for maintenance, and the job
was started again by hand an hour later. Nothing was published twice, because the registry refuses
a version that it already holds. The job's log names the packages it published, in order, so a
run that stopped half way shows which ones are still to do. Before the publish job existed, a
release was three commands run from a laptop, and one release in four went out with a package
missing because the third command was forgotten.

The build machines are replaced every three years. The last replacement halved the time of a full
build, and nothing in the build had to change for it. The machines keep no state between builds
other than the cache, so a machine that misbehaves is deleted and created again.
