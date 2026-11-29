# GameTierList

A small local tool for ranking the games you played each year and sharing a PNG. The board keeps the original five Chinese tiers: **夯 · 顶级 · 人上人 · NPC · 拉完了**.

![GameTierList running on Windows with a fictional annual board](docs/demo-board.png)

[Mobile screenshot](docs/demo-mobile.png) · [Example PNG from the app](docs/demo-export.png). The games and artwork in these examples are fictional.

## Run locally

Requires Python 3.9 or newer and a current browser.

```bash
git clone https://github.com/okabe520/GameTierList.git
cd GameTierList
python -m venv .venv
# Activate .venv, then:
python -m pip install -r requirements.txt
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000). To recover an existing browser autosave, open the exact address and port you used before, in the same browser profile. Browsers keep separate storage for `localhost` and `127.0.0.1` and for different ports. The server runs only on the local machine.

Copy `.env.example` to `.env` if you need optional settings:

| Setting | Purpose |
| --- | --- |
| `SGDB_API_KEY` | Optional [SteamGridDB API key](https://www.steamgriddb.com/profile/preferences/api). Keep it on the server in the ignored `.env` file. Steam and Bangumi work without it. |
| `STEAM_COUNTRY` | Steam Store country code. Defaults to `CN`, as in the original app. Results can vary by region and naming. |
| `PORT` | Local port. Defaults to `5000`. |
| `FLASK_DEBUG` | Enable debugging for local development. Defaults to `False`. |

## Build a ranking

1. The home address opens the current calendar year. Select a saved year or enter another. Refreshing a historical board keeps the year in its URL.
2. Search for a title in Chinese, English or Japanese. Steam, Bangumi and SteamGridDB appear separately with their own availability and results. Try the title in its original language if a provider returns no matches.
3. Choose a tier and click a cover to add it. The same provider game ID stays one entry even across alternate covers. When names match but source IDs differ, you can associate the cover with the existing entry or explicitly add a different game.
4. Drag between or within tiers. Tap or click a cover to open editing options, including tier changes, earlier/later position, rename, replace cover and delete. On a focused cover, use **Left/Right** to reorder and **Up/Down** to change tiers. Undo and redo retain up to 20 steps per year during the open session.
5. Select **保存评价表 PNG** for a clean export using a fixed-width board layout with wrapped covers. The PNG omits controls and uses the selected year in the heading and filename. If a cover becomes unavailable, the export shows a labeled tile and reports how many are missing.

## Backup and restore

- Edits autosave per year in this browser's IndexedDB. The save message appears after the write succeeds. The app rejects writes from a stale tab and asks you to refresh.
- **存档** can back up the current year or all years to JSON. Newly selected or uploaded covers are compressed and stored locally. JSON includes those image bytes. An older URL-only cover is fetched when possible during migration and backup. If its source link has already stopped working, the archive retains the link and flags the missing image. Keep your exported JSON if you intend to clear browser data or change computers.
- Import validates the whole JSON before updating storage. The app asks before replacing any existing year and leaves unrelated years in place. If a combined backup exceeds 100 MB, export the years separately. Clear-year also asks for confirmation and can be undone before the tab closes.
- If the old `localStorage['gameTierData']` entry exists, download its original JSON and choose the year before migrating. The suggested **2025** comes from the old heading. You can correct it. The app leaves the original entry untouched. Old JSON imports also ask for the actual year.
- If the annual storage record is damaged, editing pauses. Download the original record, then use the explicit reset and restore a valid backup.

## Tests

```bash
python -m unittest discover -s tests -p "test_*.py"
npm ci
npx playwright install chromium
npm test
```

Set `PLAYWRIGHT_EXECUTABLE` to the absolute path of an existing Chrome or Edge executable to reuse it. Browser tests use a fresh local instance on port 5124 and generate their own synthetic covers. The PNG test checks a 30-game, multi-row board and saves a desktop capture, mobile capture and export in `test-results/`. Normal app use requires no Node.js or Playwright. Set `GTL_LIVE_TEST=1` to include the optional live Steam and Bangumi smoke check.

## Implementation notes

- Flask and Requests handle source requests and approved cover hosts. The Steam Store search endpoint is a store interface with regional results. Bangumi uses its v0 search with the game filter. SteamGridDB uses authenticated autocomplete and game grid requests. Keys remain server-side.
- The runtime frontend is HTML, CSS and vanilla JavaScript. [SortableJS 1.15.6](https://github.com/SortableJS/Sortable/releases/tag/1.15.6) provides mouse and touch drag-and-drop, with its [MIT notice](static/vendor/Sortable-LICENSE.txt) included. The PNG is rendered from the saved board with Canvas. This keeps the layout independent of screen size and editing controls.
- Comparative review covered [OpenTierBoy](https://github.com/infinia-yzl/opentierboy), [TierListMaker](https://github.com/SuperFola/TierListMaker), [tiers](https://github.com/silverweed/tiers) and [LibreTier](https://github.com/hululsofthq/LibreTier). Their drag workflows, local backups and undo informed the changes. [Comparison notes](docs/editor-comparison.md).
- [Steam](https://store.steampowered.com/), [Bangumi](https://github.com/bangumi/api) and [SteamGridDB](https://www.steamgriddb.com/api/v2) receive enabled search queries. Provider artwork belongs to its respective rights holders. The project uses a local Flask server, so the existing search workflow costs $0/month without publishing a key to a static site.
