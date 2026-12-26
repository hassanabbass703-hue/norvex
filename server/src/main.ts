import { createApp, log } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

const server = createApp().listen(config.PORT, () => log.info(`NOVEX ERP on http://localhost:${config.PORT}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.close(() => pool.end().then(() => process.exit(0))));
