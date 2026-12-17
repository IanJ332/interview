const { createApp } = require('./app');

const port = process.env.PORT || 3000;
const app = createApp(undefined, process.env.DATABASE_PATH || 'links.sqlite');
const server = app.listen(port, () => console.log(`Listening on port ${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => { app.close(); }));
}
