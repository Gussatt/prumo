let raw = '';
process.stdin.setEncoding('utf8');

process.stdin.on('data', (chunk) => {
  raw += chunk;
});

process.stdin.on('end', () => {
  try {
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const isNormalCompletion = payload.terminationReason === 'NO_TOOL_CALL';
    const isIdle = payload.fullyIdle !== false;
    const alreadyContinued = Boolean(payload.continuationActive);

    if (isNormalCompletion && isIdle && !alreadyContinued) {
      process.stdout.write(
        JSON.stringify({
          decision: 'continue',
          reason: 'List what you skipped, what failed, and what you assumed without checking',
        }) + '\n'
      );
      return;
    }
  } catch {
    // Fall through to allow on malformed input so the agent loop never wedges
  }

  process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
});
