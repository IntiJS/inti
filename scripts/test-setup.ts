/**
 * Since Bun 1.5, `bun test` sets `import.meta.env.DEV` to true. Inti takes that as development,
 * where the editor and the writes are open, so the tests about production would check nothing.
 * They choose their environment with NODE_ENV. Before 1.5 `import.meta.env` is `process.env`,
 * where assigning false would store the text "false": hence the condition.
 */
const env = (import.meta as { env?: { DEV?: unknown } }).env;
if (env?.DEV === true) env.DEV = false;
