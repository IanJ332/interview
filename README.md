# URL shortener

Requires Node.js 24 or later with `node:sqlite` (experimental in Node 24). Install dependencies with `npm install`, then start the server with `npm start`. It listens on port 3000 by default; set `PORT` to select another port. Run tests with `npm test`.

Send `POST /shorten` with JSON such as `{"url":"https://example.com/path"}`. A new URL returns `201` and `{"code":"..."}`. A duplicate returns `200` and the existing code. Invalid input returns `400`. `GET /{code}` redirects with `302`, or returns `404` for an unknown code. If code generation exhausts its retries, the API returns `503`.

URLs are normalized using the built-in URL parser before lookup and redirect. Query strings, fragments, paths, and other distinctions preserved by the parser remain distinct. Mappings persist in `links.sqlite` by default. Set `DATABASE_PATH` to select a database file. A new database starts empty. SQLite lock timeouts return `503`.
