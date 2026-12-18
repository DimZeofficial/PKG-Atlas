# PKG Atlas

Browse PS4 PKG packages: 6,990 entries pulled from PKGPS4, DLPSGAME, and SuperPSX, with cover art, developer, release date, firmware note, download size, and links to every source page that publishes the file.

[Open the live site](https://dimzeofficial.github.io/PKG-Atlas/)

## Finding a game

The search page carries the whole catalog and the controls to cut it down:

- Search by title, package ID (CUSA or PPSA), developer, language, or slug. Multi-word queries match when every word appears somewhere (title, ID, developer, genre, region, language) and rank exact titles first.
- Filter by genre, using the list built from the catalog itself.
- Filter by firmware, using the eight versions listed in the sidebar.
- Filter by region, developer, publisher, language, download-link status (Working, Redirected, Broken, Unchecked), and whether a game has DLC or updates. Developer and publisher names come from the catalog itself and are searchable inside the sidebar.
- Set a minimum and maximum download size in GB.
- Set an added-to-database date range, and filter DLC and updates by their own region, pack count, version and link-status fields.
- Sort by title, release date, file size, CUSA ID, or database addition date, in either direction.
- Show 12, 24, or 48 games per page, and combine any number of filters at once.
- On narrow screens the filter sidebar collapses into a slide-in panel with a Filters button, and the result toolbar stays usable.

Firmware notes are not normalized, so "5.xx and higher" sits next to "Works on 10.xx and higher". The sidebar filter matches on the version number inside the note, so read a hit as a rough match and open the game page before downloading.

Sizes come from the source pages themselves: PKGPS4 prints the exact PKG size per region and update, and SuperPSX reports a rounded size for the rest. Entries neither source measures are marked `Unknown` and the UI shows them as "Size unknown"; the size filter has a switch to hide them.

Every filter you set ends up in the address bar, so a filtered list can be bookmarked or sent to someone and it opens for them with the same results.

## Discovery

The home page has a discovery section: six recently added games, the newest DLC and updates with the game each belongs to, and a random-game panel ("Roll again" never repeats the current pick). Recently added ordering and the addition-date filter and sort read `data/added-dates.json`, which records the date a catalog entry first appeared on its source page. Entries without a recorded date are never given a guessed one: they sort last and drop out when a date range is set.

External links (source pages and mirror downloads) carry an arrow indicator and open in a new tab with `rel="noopener noreferrer"`. Detail pages list base game, updates and DLC separately, each related record linking back to its game page. Loading states show a skeleton grid while the catalog is fetched, and empty results offer a reset link.

## Your lists

Wishlist and collection are stored in your browser and stay there. There is no account and no sync.

Each game has a status you set on its page: None, Owned, Playing, or Backlog. The wishlist is a separate list with its own count in the header. The library page counts what you have collected and adds up the download size, and the home page shows the eight games you opened most recently.

Your theme, profile name and avatar, page size, and the other settings save in the same place, so the site comes back the way you left it.

Because all of it lives in browser storage, it does not follow you to another device, and clearing this site's data deletes it. Settings has Export and Import for a JSON file of your collection, wishlist, profile, and settings, which is how you move a library to another browser or keep a copy of it.

## Exporting data

Settings has an Export Database row that downloads the catalog itself, and the results toolbar has Export CSV and JSON buttons for whatever the current search or filter shows. Every export runs through `assets/js/exporter.js`, which holds the serializers as pure functions so the same code produces the bytes the tests assert on.

| Where | What you get |
| --- | --- |
| Settings → Database | The whole catalog as one JSON document: games, updates and DLC, with counts |
| Settings → Games / Updates / DLC CSV | One table as CSV, with a UTF-8 BOM so spreadsheets read it correctly |
| Results toolbar → Export CSV / JSON | Only the games matching the current search and filters |
| Game page → Export Metadata | One game as JSON, including its updates, DLC and mirror links |

CSV fields are escaped per RFC 4180, and a leading `=`, `+`, `@`, tab or carriage return is quoted so a spreadsheet will not evaluate it as a formula; a leading hyphen is left alone because real descriptions start with one. Mirror links are left out of the bulk documents and included in the single-game export, because the full mirror set is several megabytes. The existing library backup keeps its own format and validation and is unaffected.

## Look and feel

Ten themes are in the header, from PS5 Clean white to Cyberpunk, and each one swaps the sidebar mark and the tab icon to match. Two switches in Settings turn the background orbs off and put the page into a low resource mode that drops the heavy blur and animation.

Profile avatars come from 450+ PS3 and PS4 games, kept in `assets/avatars`.

## The catalog

Everything on the site comes from `data/games.json`, one object per game:

| Field | Contents |
| --- | --- |
| `id` | Package ID, the game's real title code, such as `CUSA00900` |
| `legacyId` | Previous generated id, kept so older links and saved lists still resolve |
| `title` | Game title |
| `slug` | Title in URL form, matching the source pages |
| `description` | Short description |
| `developer`, `publisher` | Studio and publisher |
| `releaseDate` | ISO date |
| `genre` | Array of genres |
| `region` | Package region |
| `firmware` | Firmware note for the package |
| `coverImage` | Cover art URL |
| `size` | `game`, `update`, and `dlc` sizes as strings |
| `downloads` | Sources with a type, name, and URL |
| `links` | Source name mapped to its page URL |
| `password` | Archive password for the package |
| `languages` | Array of languages |

Cover art loads from IGDB when a matching cover exists. Remaining games use cover thumbnails cached from their DLPSGAME or SuperPSX source pages under `assets/covers/`; only entries with neither an IGDB match nor a source thumbnail use an image placeholder. Entries link to any of the three source pages that carry the game — 2,804 on pkgps4.click, 6,853 on dlpsgame.com, and 2,732 on superpsx.com. Where a source has no page for a game, the game page says so instead of offering a dead link.

## How it is built

Static files with no build step and no dependencies: ten HTML pages, four stylesheets in `assets/css`, twelve scripts in `assets/js`, and the catalog as JSON. GitHub Pages serves the repository as it is, and no page loads an analytics or tracking script.

The scripts that build `data/games.json` and keep it current sit in the repository root. `harvest-sources.mjs` walks all three public indexes — the pkgps4.click homepage listing, the DLPSGAME WordPress API (PS4 category), and the SuperPSX WordPress API (PS4 category) — linking new pages onto existing entries and creating entries for games no source in the catalog had yet. `match-source-links.mjs` fills missing links and repairs mismatched ones across all three sources using the cached source indexes. `source-match.mjs` holds the shared title matcher. `add-superpsx-links.mjs` fills in `links.superpsx` for entries added by other sources. `fix-harvest-entries.mjs` decodes leftover HTML entities in titles and merges same-title duplicates across sources.

Source pages often use a different edition name or slug than the catalog: "Yakuza Kiwami 3 & Dark Ties" is published as "Yakuza Kiwami 3 and Dark Ties Deluxe Edition" with `-ps4-fpkg` / `-free-ps4-pkg` slugs, and games appear as Gold, Ultimate, Complete, Director's Cut, or Game of the Year editions. The matcher folds entities, accents, ampersands and roman numerals, strips trailing edition phrases and packaging suffixes, and links the page onto every matching catalog entry that still needs that source. Parenthetical release years stay significant so retro entries such as `Resident Evil 2 (1998)` never pick up a remake page. Matching never uses loose one-word aliases. Unmatched entries leave the source out and the game page shows it as unavailable.

To refresh the cached source lists and relink the catalog:

```bash
node harvest-sources.mjs --refresh --apply   # fetch new source pages + create missing games
node match-source-links.mjs --apply          # fill missing / repair mismatched source links
node fetch-sizes.mjs --workers=6             # fill sizes that are still Unknown from PKGPS4 + SuperPSX
node scripts/build-extras.mjs                # rebuild data/extras.json (updates + DLC)
node scripts/build-added-dates.mjs           # rebuild data/added-dates.json from cached post dates
node scripts/validate-games.mjs              # verify ids, titles, URLs, extras and dates
node scripts/check-integrity.mjs             # cross-file references: extras, mirrors, dates
node scripts/check-duplicates.mjs            # fail on a duplicate id that is not in the baseline
node --test tests/security.test.cjs tests/link-health.test.cjs tests/extras.test.cjs tests/discovery.test.cjs tests/export.test.cjs
```

`check-duplicates.mjs` compares against `data/duplicates-baseline.json`, which records the duplicate ids the catalog already carries; a new duplicate fails the run, and a resolved one is reported as a note. `--update` rewrites the baseline once a merge has landed.

`fetch-sizes.mjs` caches the fetched pages in `.cache-sizes/` so a parser change can be re-run offline; `--force` re-scrapes every entry and `--source=superpsx` restricts it to one source.

## Credit and scope

The package links, archive passwords, and firmware notes belong to the sites that publish them. This repository indexes those pages and hosts no game packages. Cover art comes from IGDB, with fallback thumbnails from DLPSGAME and SuperPSX source pages; game titles and artwork belong to their respective owners. Nothing here is connected to Sony.
