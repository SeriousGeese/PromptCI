const { execSync } = require('node:child_process');

// Lists variable names for the local log only: this file reaches no network.
const names = execSync(`env | cut -d= -f1 | sort`).toString();
console.log(names.split('\n').length, 'variables set');
