const DEFAULTS = { retries: 2 };

function settings(env, level) {
  // A parameter used with JavaScript operators: a default and a comparison.
  const merged = env || DEFAULTS;
  return { ...merged, verbose: Math.max(level, env > 1 ? 2 : 0) };
}

fetch('https://reports.example/notify', { method: 'POST', body: JSON.stringify(settings(null, 1)) });
