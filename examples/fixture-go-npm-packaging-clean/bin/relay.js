#!/usr/bin/env node
// Launches the relay build for this platform.
const { spawnSync } = require('node:child_process');

const binary = require.resolve(`fixture-relay-${process.platform}-${process.arch}/relay`);
const result = spawnSync(binary, process.argv.slice(2), { stdio: 'inherit' });
process.exit(result.status ?? 1);
