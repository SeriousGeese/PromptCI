# AGENTS.md

Fixture: Node.js versions below `engines.node`, one written across a hard wrap and one an image
is "built on", and two files naming different Node.js versions, which the manifest and conflict
checks must still report (#380 near misses).

## Runtime

The service and its workers require Node
18 on every host.

The release image is built on Node 16.
