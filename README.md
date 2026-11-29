# GameTierList

An annual game-ranking community for friends. Build a personal board in five Chinese tiers: **夯 · 顶级 · 人上人 · NPC · 拉完了**. Search Steam, Bangumi, SteamGridDB and VNDB, choose cover art, arrange games and export a clean PNG.

![GameTierList cloud editor with fictional games](docs/community-desktop.png)

[Mobile browser example](docs/community-mobile.png) · [Editor comparison](docs/editor-comparison.md)

## How it works

- Sign up with a username, password and optional nickname. Usernames are independent of display names.
- Edits save to PostgreSQL automatically. The editor confirms a save once the database acknowledges it. A local outbox retains pending edits during connection failures. Concurrent changes from another device are surfaced for a decision.
- Each calendar year opens independently. A new year starts empty, and past boards remain editable.
- Community browsing requires an account. A board is visible to other members when both the account allows sharing and the year is published. Administrators can access private boards for maintenance.
- PNG export includes the board year and display name. The tools menu supports optional portable JSON import and export.

## Run locally

Requires Python 3.11+.

```sh
python -m venv .venv
# Activate the virtual environment, then:
python -m pip install -r requirements.txt
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000). Leaving `DATABASE_URL` unset enables the original single-browser editor and its legacy JSON import. To run the account-based mode, configure your own PostgreSQL database and session secret using `.env.example` and run `python manage.py migrate` before starting the app.

## Deploy and operate

See [Deployment and backup](docs/deployment.md) for a free-tier Vercel/Neon setup, administrator initialization, original JSON migration, secret handling and independent recovery. Keep each community's data and credentials in its own project.

## Tests

```sh
python -m unittest discover -s tests -p "test_*.py"
npm ci
npx playwright install chromium
npm test
```

For PostgreSQL integration tests, provide `GTL_TEST_DATABASE_URL` for an empty loopback database named `gametier_test_...`. It must contain test data only. For desktop and touch browser tests, initialize a dedicated test database, set `GTL_BROWSER_DATABASE_URL` and run `npx playwright test -c playwright.cloud.config.js`. Screenshots in this repository use fictional accounts and synthetic cover art.

## Third parties

[SortableJS](https://github.com/SortableJS/Sortable) handles drag-and-drop with its [MIT notice](static/vendor/Sortable-LICENSE.txt) retained. [Steam Store](https://store.steampowered.com/), [Bangumi](https://github.com/bangumi/api), [SteamGridDB](https://www.steamgriddb.com/api/v2) and [VNDB](https://api.vndb.org/kana) supply searches or cover art. Cover art is subject to the rights of its respective owners. The SteamGridDB key stays on the server. The project source is provided under the [MIT License](LICENSE).
