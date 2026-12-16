# DECISIONS

Architectural decisions and their reasons, including the things deliberately
**not** built. A deferral recorded with its cost is a decision; a deferral left
implicit is a bug waiting to be discovered.

Check this file and ARCHITECTURE.md before any significant architectural change,
and update them as part of it.

---

## ADR-001 — Turborepo + pnpm workspaces

One repository, one dependency graph, one CI run. Turborepo caches per package
so a change in `@yanuka/search` does not rebuild the desktop app.

## ADR-002 — rusqlite with `bundled`, behind custom Tauri commands

Rejected `tauri-plugin-sql`, which ships **raw SQL strings across IPC from
JavaScript**. That inverts the whole design: the frontend becomes
dialect-coupled, which kills the in-browser mock repository and any future
Postgres-backed web client, and it hands a webview a query interface to the
crown jewels.

`bundled` compiles SQLite into the binary rather than linking whatever the host
ships. That is what guarantees FTS5, the trigram tokenizer and `STRICT` tables
exist on a user's Windows machine, and it pins the version to what the tests
ran against. `connection::assert_capabilities` verifies this at startup rather
than trusting it.

## ADR-003 — Plain `.sql` files as the single source of truth; no ORM schema

`packages/database/migrations/sqlite/*.sql` is authoritative. Rust embeds it with
`include_str!`; TypeScript inlines the same text via a generator and runs it
through `node:sqlite` in tests.

An ORM schema definition (Drizzle or otherwise) would have added a **third**
representation — schema TS → generated SQL → the SQL Rust actually runs — to
keep in sync. It adds drift surface rather than removing it, because the
desktop's real database access is Rust and never loads the ORM. It earns its
place when Postgres and a JavaScript runtime both exist.

## ADR-004 — ULID primary keys, client-generated

Auto-increment is unusable offline: two devices would mint the same id. ULIDs
are time-sortable, so index locality is preserved and the mutation log drains in
creation order for free. Client generation makes an offline create idempotent
under retry.

UUIDv7 would serve equally well; the brief permits either and ULID was already
in place.

## ADR-005 — Rust split into three crates

`yanuka-search` and `yanuka-db` have no Tauri dependency, so they compile and
test on any machine. Only the thin shell needs `libwebkit2gtk`. Without this,
none of the storage or search code could be tested in CI or in a development
container.

## ADR-006 — The normalizer is implemented twice, conformance-tested

TypeScript for the browser, mobile and the in-memory engine; Rust for the
desktop's index and query path. Both are held to
`packages/search/fixtures/normalization.cases.json`, read by `vitest` and by
`cargo test`.

**Deferred:** compiling the Rust normalizer to wasm and dropping the TypeScript
copy. Correct long-term, but it adds a wasm toolchain and a build artifact to
every package that searches. Revisit when the web client lands.

## ADR-007 — Proclitic stripping: query-side everywhere, index-side for free text only

A four-letter minimum stem, because at three the strip destroys ordinary words
(`מלון → לון`, `שלום → לום`). Query-side variants are discounted ×0.5 so a hit on
the literal query always outranks a grammatical guess.

Notes additionally index the stripped form, because FTS5 tokenizes `בתפילין` as
one word and no query expansion can reach it. Names never do — recall is not
worth a spurious variant in the highest-weighted field.

## ADR-008 — DEFERRED: algorithmic Hebrew↔Latin transliteration

`Cohen`/`Kohen`/`Kohn`/`Cahn`/`Kagan` is a research problem, not a weekend.
Shipped instead: both scripts in the same FTS row, aliases as a first-class
entity weighted at 90, and phonetic keys covering the common families.

## ADR-009 — DEFERRED: matres lectionis folding at the index level

`דן`/`דין` and `רב`/`ריב` are different words. Handled by the fuzzy layer at edit
distance 1 with a score discount instead.

## ADR-010 — Own trigram table over spellfix1 / editdist3

Those are SQLite *extensions*, absent from the bundled amalgamation. Enabling
them needs custom `libsqlite3-sys` build flags and a matching custom build for
the Node test harness. FTS5's trigram tokenizer is in the amalgamation and
sufficient. Names, aliases and phone digits only — trigram-indexing free text
multiplies the index for a layer that exists to rescue misspelled *names*.

## ADR-011 — Tailwind v4, CSS-first

No `tailwind.config.js`; tokens live in `@theme` in
`packages/ui/src/styles/globals.css`. Logical properties (`ms-`, `ps-`,
`text-start`) and `rtl:` variants are first-class, which is exactly what an RTL
app needs.

**The trap:** Tailwind v4 only scans what it is pointed at. Without
`@source "../"` in the UI package and in the app, every class used only inside
`packages/ui` is dropped from the bundle and the components render unstyled. A
build check asserts a UI-package-only class survives into the CSS.

## ADR-012 — shadcn/ui components live in `packages/ui`

Installed there via the shadcn CLI and consumed as source by Vite, so the future
web client inherits them without a second copy. Source-only, no build step.

## ADR-013 — RTL needs three things, all of them mandatory

1. `dir="rtl" lang="he"` on the document.
2. **Radix `DirectionProvider`.** Radix computes its own directionality and does
   *not* read the DOM attribute. Without it, dropdown alignment, select
   positioning and arrow-key navigation stay left-to-right on a page that
   renders right-to-left. This is the single most-missed piece of RTL setup in a
   shadcn application.
3. A physical→logical sweep of the generated components (`ml-`→`ms-`,
   `left-`→`start-`, `text-left`→`text-start`). The Radix `data-[side=…]`
   attributes and slide-in animations are left physical — Radix resolves those
   through the provider.

`Ctrl+K` binds on `event.code`, not `event.key`: under a Hebrew layout the
physical K key reports `'ל'`, so a `key`-based binding fails for exactly the
users it was built for.

## ADR-014 — System fonts, no web fonts

Segoe UI / Noto Sans Hebrew / Arial Hebrew. The application must start and
render correctly on a machine that has never been online, and a font request
also leaks that it is running. Hebrew gets `line-height: 1.7` and zero letter
spacing — it has no ascenders and descenders to separate lines visually, and it
degrades badly with tracking.

## ADR-015 — "Only shadcn/ui" means no competing component library

The rule is: every UI element is a shadcn/ui registry component composed with
Tailwind utilities, and app-specific pieces are built from those primitives.

shadcn components **are** their dependencies — `radix-ui`, `cmdk`, `sonner`,
`react-hook-form`, `class-variance-authority`, `lucide-react`. Installing those
is compliance with the rule, not a breach of it; they arrive with the components
themselves.

What the rule forbids: MUI, Ant, Chakra, Mantine — and convenience libraries
like `react-virtuoso` or `@tanstack/react-virtual`, which is why ADR-016 exists.

## ADR-016 — Keyset pagination and `content-visibility` instead of virtualization

`OFFSET 99950` makes SQLite walk 99,950 rows, which breaks the performance
target at exactly the scale the product promises. The cursor is the last row of
the previous page, so page nine hundred costs what page one costs.

That rules out numbered page links, which need OFFSET. The alphabet index
replaces them, and is closer to how anyone actually navigates a list of names.

Offscreen rows get `content-visibility: auto`, so the browser skips their layout
and paint. That is most of what a virtualization library provides, in two lines
of CSS, without violating ADR-015.

## ADR-017 — DEFERRED: `apps/web`, `apps/mobile` and `server/` are not created

Empty placeholder packages slow every build, distort coverage, and rot. Their
shape is documented in ARCHITECTURE.md. What actually preserves the option is
keeping the shared packages platform-agnostic and contract-tested — which is
enforced by `runRepositoryContractTests`, not by an empty directory.

## ADR-018 — encryption at rest (delivered by ADR-033)

Originally deferred; delivered in 0.5.0 — see ADR-033. The preparation below
is what made it a contained change.

Prepared for: every connection goes through one `open(path, key)` function that
already accepts a key, the cargo feature exists, and `temp_store = MEMORY` is
already set so SQLCipher will not spill plaintext temp files.

Cost of enabling: key derivation and storage, a plaintext→encrypted upgrade
path, and an OpenSSL build on Windows CI adding roughly ten minutes.

## ADR-019 — DEFERRED: sync transport

`mutations`, `sync_cursors`, `conflicts` and `devices` ship, and every write
appends a mutation row, so nothing done offline is lost. There is no network
code. SYNC.md specifies the protocol.

The split is deliberate: the expensive-to-change part is the local record of
what happened, and getting it wrong means the changes made before the sync
engine existed are unrecoverable.

## ADR-020 — DEFERRED: permission enforcement

`users`, roles, permissions and `audit_log` ship and are respected by
`redactForPrincipal`. The desktop is single-user and local, so nothing is
enforced yet and the audit log is written but not surfaced. Enforcement lands
with the server.

## ADR-021 — DEFERRED: installer code signing

An unsigned NSIS installer triggers SmartScreen on first run. An EV or Azure
Trusted Signing certificate is a purchase decision, not a code decision.

## ADR-022 — Facet counts are computed post-filter

Selecting a country shows the other countries at zero. Proper per-dimension
exclusion needs one pass per facet. The UI compensates by keeping selected chips
visible with a clear-all beside them.

## ADR-023 — Forward-only migrations with an automatic pre-migration backup

No `down` files. A hand-written reverse migration is exactly the kind of code
that silently drops a column's worth of data, and it runs precisely when the
user is already in trouble. Three backups are kept, WAL and SHM included.

The runner verifies the checksum of every applied migration and hard-errors on a
mismatch, because an edited migration means the database in front of us was
built by different SQL than this binary expects.

## ADR-024 — `node:sqlite` for the TypeScript test harness

Node 22 ships SQLite 3.51 with FTS5, the trigram tokenizer and `STRICT` tables.
That lets the real migrations and the real search SQL run under `vitest` with no
native module and no compiler toolchain — chosen over `better-sqlite3`, which
needed a native build that the container could not produce.

## ADR-025 — The `<100 ms` target is a query-time budget

Achievable for the query, and measured as such in Rust. Stating it end-to-end
would fold in React render and IPC, which are a separate budget and a separate
set of fixes. See SEARCH.md.

## ADR-026 — CSV import: pure mapping logic behind the repository boundary

The archive this product exists for lives in notebooks and old exports, so the
first deferred item to land was CSV import. The split follows the codebase's
one rule: parsing (`@yanuka/utils` csv.ts) and header-detection/row-mapping
(`@yanuka/core` import.ts) are pure and unit-tested; the screen feeds the
result to `ContactsRepository.createContact` row by row, so the flow is
identical against the in-memory repository and SQLite, and the e2e suite
exercises it without a Tauri shell.

Import decisions all follow "מידע לא הולך לאיבוד": only a nameless row fails
(and is reported, not silently skipped); phones import exactly as written; a
malformed email becomes a notes line; every imported contact records its file
name in `source`. Encoding is UTF-8 with a windows-1255 retry on damage —
detection by decode failure, not heuristics. The parser is hand-rolled
(RFC 4180 + BOM + bare-CR): a dependency would not cover the part that is
actually hard here, which is the mapping.

OCR import stays deferred: it needs a model or a service, and both collide
with the offline constraint. The mapping layer is the contained seam it will
slot into.

Addendum (0.12.0) — Excel import. An .xlsx is read directly (a small
zip+XML reader over `fflate`, no spreadsheet library), each worksheet with its
own mapping, and each contact is tagged with its sheet's name. A row with no
name but any other detail is kept as `ללא שם · <trade/role/city/number>`
instead of being reported as a failure: under מידע לא הולך לאיבוד, a number
with no name is still a record. Drop-down placeholders (`לא ידוע`) are empty.

## ADR-027 — Duplicate detection is whole-database; merge is lossless by rule

Follows directly from CSV import (ADR-026): an archive assembled from several
sources holds the same person more than once, and the moment to resolve that
is after import, with both records visible — not at entry time, where the
per-contact `find_duplicates` warning already exists.

Detection (`yanuka-db::merge::list_duplicate_pairs`) pairs contacts by shared
phone (last-7 digits), shared normalized email, or identical normalized name,
strongest signal first. It only ever *suggests*: the screen shows the pair
with its evidence and the user decides, including "אלו אנשים שונים".

Merge (`merge_contacts`) is governed by priority 1, מידע לא הולך לאיבוד:
children move to the kept contact (only exact value-duplicates are skipped —
suffix-based dedupe could silently drop a genuinely different number sharing
a local suffix); blank scalars fill from the merged side; conflicting scalars
are preserved as labeled notes lines; relationship edges re-point; and the
merged contact is soft-deleted with its complete prior state in the mutation
log. The same semantics are implemented in MockRepository and pinned by the
repository contract tests, so the browser build behaves like the desktop.

Addendum — one-click cleanup and phone-first entry. "ניקוי אוטומטי" on the
duplicates screen merges, after one confirmation, only pairs with an
identical name *and* a shared phone or email (`planDuplicateCleanup`); either
signal alone stays a manual decision, because a shared number is often a
family's home line and a shared name is common. Chains fold into one record,
keeping the favorite, then the richest, then the oldest. The new-contact form
opens on the phone field, and a number that matches a saved one shows "האם
התכוונת ל…?" with the existing contact beside the field, before a name is
typed. It warns and never blocks.

## ADR-028 — Daily rotating backups and a round-tripping CSV export

The archive exists as one SQLite file on one frequently-offline machine, with
no sync and no cloud (ADR-019 deferred them). Until a server exists, backup
*is* the durability story, so it cannot remain a manual habit.

Three layers, all offline:
- **Automatic**: one backup per calendar day, taken at launch via SQLite's
  online-backup API (consistent while the database is open, WAL included),
  named `daily-<date>.db` beside the pre-migration copies, seven kept. A
  failed backup is reported and never blocks startup — the user's access to
  their data outranks the safety net.
- **On demand**: הגדרות ← "גיבוי עכשיו" snapshots to a user-chosen path,
  typically a USB stick. Same API, arbitrary destination.
- **Portable**: CSV export whose Hebrew headers are exactly what the import
  auto-detection recognizes, so an exported file re-imports with the mapping
  already correct — pinned by a round-trip test. The BOM is for Excel. What
  CSV cannot carry (relationship edges, organization links, note metadata)
  lives in the database backups; the CSV is the human-readable snapshot.

The export walks the repository like any screen (no SQL side door), which is
why the browser build exports identically via a Blob download. The desktop
write path is a deliberately narrow command — `.csv` paths only — rather than
a general file-write IPC: the webview is not a trust boundary.

## ADR-029 — הערות וקשרים נכתבים מכרטיס איש הקשר

The archive's value sits in free-text notes and in who-knows-whom edges, yet
until now both were read-only in the UI — the only way in was CSV import or
the single notes field on the contact form. That contradicted the product's
core loop: the sentence the user writes today is how the person will be found
in fifteen years.

Notes: add, edit and delete live on the card itself. Every write goes through
`taxonomy` and reindexes the contact in the same transaction, so a phrase is
findable the moment it is saved — and stops matching once replaced. (The
previous `update_note` IPC wrote SQL directly and skipped the reindex; it now
routes through `taxonomy::update_note`, and a regression test pins that an
edited note's old wording no longer matches.)

Relationships: an edge is stored once, directed, and always written from the
current card outward. The form's type labels complete the sentence
"<this contact> <type> <other>", with a live preview spelling it out, so
direction is never a guess; the far endpoint is picked through the same
suggestion engine the global search uses. Deleting from either side removes
the single stored edge everywhere — pinned by contract tests that run against
both the mock and the SQLite implementations, and by an e2e that reads the
same edge from both cards through the inverse labels.

## ADR-030 — מתקינים מתפרסמים ב־GitHub Releases

Every CI run already produces a Windows installer, but as a workflow
artifact: it expires after 30 days and lives behind the Actions UI — the
wrong home for the one file the offline update story depends on (ADR-021:
compare the version on the settings screen with the version in the
installer's filename).

A pushed `v<version>` tag now triggers a dedicated workflow that builds the
NSIS installer and publishes a GitHub Release with the exe attached and that
version's CHANGELOG section as the notes. Two guards keep the story honest:
the tag must equal the version declared in `tauri.conf.json` (otherwise the
filename would lie about the contents), and the changelog section must exist
(otherwise the release would say nothing — `scripts/release-notes.mjs` fails
the build). The per-push CI artifact remains as a convenience for testing
unreleased builds.

## ADR-031 — סל מחזור והיסטוריה: הרשת של עדיפות 1

Deletion was soft from day one, but the UI made a promise it could not keep:
the delete toast said "הועבר לסל המחזור" while no such screen existed — once
the toast faded, the row was unreachable from the application. Likewise every
write already landed in the mutation journal with the changed fields *and*
their previous values, while nothing could read any of it back.

Trash: `/trash` lists soft-deleted contacts — `list_deleted_contacts` exists
on both backends and is pinned by contract and Rust tests — each row with its
deletion time and a restore button. Deliberately no "empty the trash":
permanent erasure must propagate through sync first (ADR-019), so offering it
now would contradict the reason the screen exists.

History: the card's history is **derived from the mutation journal**
(`mutation::history`), not from the `audit_log` table — nothing writes that
table yet, and it stays reserved for the multi-user era (ADR-020). The
`audit_log` IPC command now reads the journal, mapping payload shapes back to
verbs (a restore is an update whose payload clears `deletedAt`; a merge is
recognizable by `mergedFrom`/`mergedInto`).

Fixed on the way: `update_contact` journaled only `displayName` no matter
what changed — starving both this history and the field-level sync merge the
journal exists to enable. It now diffs every scalar field into
`payload`/`previous`, and the mock mirrors the same diff so both backends
render identical history.

Known gap, deliberately deferred to the sync stage: taxonomy writes (notes,
relationships, tags, categories) do not journal yet. The card shows their
current state but not their history — and the sync engine will need those
entries anyway, so the fix belongs to that stage, once, rather than
piecemeal here.

## ADR-032 — היומן שלם: כל כתיבה נרשמת, והמראה נארז עם התוכנה

Three closures in one stage, the first being the debt ADR-031 recorded.

**Every write journals.** Notes, relationships, tags, categories and
organizations now append to the mutation journal inside their own write
transaction, through one `journal()` helper in taxonomy.rs — payload carries
the changed fields (and the routing keys `contactId`/`fromContactId`/
`toContactId`), `previous` carries what they replaced. A deleted note's body
rides in `previous`, so the wording of a note deleted years ago is
recoverable from the journal — priority 1, applied to the journal itself.
The idempotent tag-reuse path journals nothing, and deleting an
already-deleted edge journals nothing: only real changes replay.

**The card history shows children.** `mutation::history` matches an entity's
own id or any routing key in the payload, so one contact's history includes
its notes and both endpoints of its edges. Linkage keys are filtered out of
the rendered diff; entries are labeled (a note by its wording, truncated at
60 chars by the same rule in both backends; a tag by its name). The mock
mirrors all of it with a hidden `related` routing field, pinned by contract
tests against both implementations.

**Heebo is bundled, not fetched.** ADR-014 forbade *web* fonts — network at
render time — which left the desktop on Segoe UI's dated Hebrew. Bundling
Heebo (SIL OFL, the Hebrew face designed alongside Roboto) as two variable
woff2 subsets in `public/fonts` (~42KB total, license included) keeps the
never-online guarantee while making typography identical on every machine.
The system stack remains as fallback.

**The installer speaks the machine's language.** The NSIS language-selector
dialog rendered with blank option labels on the target machine; it is gone.
NSIS now picks Hebrew or English from the Windows locale directly.

## ADR-033 — הצפנה במנוחה: מפתח אקראי, לא סיסמה

Delivers ADR-018, with one design decision doing all the work: the SQLCipher
key is a **random 256-bit value in the Windows credential store**, surfaced
to the user as a recovery key — not a passphrase. A passphrase would invert
the priority list: forgetting it turns priority 6 (security) into a total
loss under priority 1, database and backups together. A random key costs the
user nothing day to day, opens automatically at launch, and the recovery key
(shown once from settings, kept off the machine) is the reinstall story.

Mechanics, in the order they protect:

- **Raw key, no KDF.** `x'<64 hex>'` form; Argon2id would stretch an
  already-random 256-bit value into nothing but startup latency.
- **Upgrade is export → verify → swap.** `sqlcipher_export` into a staging
  file; the staging file is opened with the key, integrity-checked and
  row-counted before the rename. A crash at any earlier point leaves the
  plaintext original untouched. A failed upgrade opens plaintext and says so
  in settings — the data must open even when encryption cannot be had.
- **Backups are keyed.** The online-backup API writes through the
  destination's codec; an unkeyed destination would have produced plaintext
  copies of an encrypted database. `backup_to`/`daily_backup` now take the
  key. The pre-migration copy is a byte copy and inherits encryption for
  free.
- **`locked` is a real state.** A restored file on a fresh Windows opens via
  a recovery-key screen; the typed key is validated against the file and
  then persisted. Every IPC command answers `DbError::Locked` until then.
- **Dev builds degrade.** Only the Windows keyring backend is compiled; on
  Linux/macOS the store reports unavailable and the shell runs plaintext —
  which is also why the sqlcipher cargo feature stays a feature rather than
  a default: the crate's tests run in both modes.

Cost accepted: vendored OpenSSL on Windows CI (~10 min, predicted by
ADR-018). Deliberately not done: passphrase layering on top of the stored
key, and encrypting the browser build's demo data (there is no file).

## ADR-034 — הפונט הוא Google Sans; תיקון עובדתי ל־ADR-032

ADR-032 bundled Heebo on the claim that Google Sans was proprietary. That
claim expired before it was written down: Google released Google Sans (and
Google Sans Flex) under the SIL OFL in November 2025, and the Google Fonts
build of Google Sans ships a real Hebrew subset — verified from the font
file itself (all 27 Hebrew letters in the hebrew-subset woff2; copyright
"The Google Sans Project Authors"). The user asked for Google Sans by name;
with the license obstacle gone there was no product reason left to refuse.

Mechanics unchanged from ADR-032, which is the part that mattered: the font
is *bundled* (two variable woff2 subsets, hebrew + latin, ~48KB, OFL text
included), never fetched — ADR-014's no-network-at-render guarantee holds.
Weight range is 400–700, which covers every weight the UI uses; the system
stack remains the fallback. Note Google Sans Flex was considered and
rejected: as of this writing its Google Fonts build has no Hebrew subset.

## ADR-035 — שם המוצר: אוצר שלמה

The user named the system **אוצר שלמה**, replacing the working name "מאגר
הקשרים" / "Contacts". The rename is skin-deep by design — split across three
layers:

- **Hebrew everywhere a person reads.** `productName` itself is now the
  Hebrew name, so the Start Menu, the desktop shortcut, "Apps & features"
  and the installer all say אוצר שלמה (Tauri's NSIS is Unicode; our own
  Hebrew.nsh already proved the pipeline handles Hebrew). Window title, the
  app shell, the sidebar art and the settings footer follow.
- **ASCII where a filename travels.** `mainBinaryName` is pinned to
  `OtzarShlomo` so the process name and install artifacts stay
  filesystem-boring, and CI/release rename their outputs to
  `OtzarShlomoSetup.exe` / `OtzarShlomo_<version>_x64-setup.exe` — GitHub
  mangles non-ASCII asset names.
- **Nothing where data lives.** The identifier `digital.baram.yanuka`, the
  credential-store service name, the database path and the crate/package
  names do not change. A rename that moved the appdata directory or the
  encryption key would be a data-loss event for a branding request.

One real migration exists: Tauri keys the uninstall registry entry by
product name, so the new installer would not see the old "Contacts" install
and Windows would list both. A `NSIS_HOOK_PREINSTALL` hook
(`windows/hooks.nsh`) runs the old entry's own uninstaller silently first;
the data survives because of the identifier decision above. The hook is
worth its weight exactly once — it stays until we are confident no machine
still runs a pre-0.6.0 install.

## ADR-036 — חיפוש סמנטי מקומי: multilingual-e5-small על ONNX Runtime

The next stage after 0.6.x, chosen by the priority list: priority 3 ("החיפוש
טוב יוצא דופן") names the one capability still missing — finding the note
that says `יהודי מלונדון… יכול לסייע בבניית בתי כנסת` from the query
`עסקן מאנגליה שעוזר עם בתי כנסת`, where FTS scores zero. Sync needs a server
decision and OCR needs the user's scanned notebooks; semantic search needs
neither, and it serves the product's single criterion directly.

**Model.** Three candidates were evaluated on a 9-query Hebrew paraphrase set
built from the product's own domain (recommendations, sofrim, community
figures):

| model | top-1 | top-3 | size | runtime |
|---|---|---|---|---|
| potion-multilingual-128M (static, MIT) | 6/9 | 7/9 | ~128MB int8 | pure Rust |
| multilingual-e5-small fp32 (MIT) | 7/9 | 9/9 | 470MB | ONNX Runtime |
| **multilingual-e5-small int8 (MIT)** | **8/9** | **9/9** | **118MB** | ONNX Runtime |

The int8 quantization is the official one from the model's repository, pinned
by revision and sha256 in `scripts/fetch-semantic-model.mjs`; it lost nothing
measurable (it gained a case on this set) and embeds a text in ~5ms on CPU.
ONNX Runtime is linked *statically* by `ort`'s pyke binaries — no DLL to
ship — and the model rides in the installer as a Tauri resource (~120MB,
the price of priority 2: no network, ever, including at first run).

**Design.**
- One vector per *document* — a contact's profile (the FTS fields composed as
  readable text) or a single note — in `semantic_index`, inside the same
  SQLCipher file, so vectors are encrypted and backed up with the data they
  describe.
- Maintained by *reconciliation*, not triggers: desired docs are derived from
  the live tables and diffed against the index by content hash. The same
  routine serves the post-mutation sync (one contact, inline, ~10ms), the
  background catch-up on first launch (budgeted steps that yield the DB lock),
  and a future model swap (the `model` column invalidates by comparison).
  Global taxonomy edits (renaming a tag) leave stale profile vectors until the
  next launch's catch-up — accepted, they still match *better* than before the
  rename reached them.
- Query side is layer 4 of search: additive only, gated like fuzzy, capped at
  8 candidates above cosine 0.80, scored strictly below a direct lexical hit
  (`semantic` weight 45 × 0.5), and each hit carries its matching note as the
  snippet with the label "לפי משמעות".
- Degradation is a state, not an error: no model file → search is exactly
  what it was in 0.6.x and settings says so. The browser build reports
  `browser`, mirroring encryption's pattern.

**Rejected:** passing notes to a hosted embedding API (violates the no-network
constraint and sends the archive's most sensitive text off the machine — not
negotiable); a vector extension (brute force over a few thousand 384-float
vectors is milliseconds; an ANN index is complexity without a customer);
Google Sans-style dual sourcing of the model (one pinned artifact, verified
by checksum, is the whole supply chain).

## ADR-037 — ייבוא מחברות: זיכרון כתב־יד לומד, לא מודל מוכן

The archive's origin is handwritten notebooks, and the user asked for OCR
that *learns the writer's difficult hand over time*. A survey of open
Hebrew handwriting models found nothing shippable — a handful of
experimental fine-tunes with double-digit downloads, several marked
untrained/synthetic, and multi-GB VLM adaptations unusable on an old
offline Windows machine. Cloud OCR is excluded outright: the notebooks are
the most sensitive artifact this product touches.

So recognition is not a pretrained model but a **memory of this writer**:

- Segmentation is classical and transparent — Otsu binarization, projection
  profiles for line bands, gap analysis for word boxes, right-to-left. Its
  failure mode (a merged or split box) is visible in the workbench, not
  silently wrong.
- Every word the user transcribes is stored as (shape descriptor → text) in
  `ocr_corrections`. The descriptor is a 48×16 ink-density grid over the
  tight-trimmed word, L2-normalized; matching is cosine. One writer shapes
  one word consistently, and notebook vocabulary repeats — so a word
  corrected once auto-fills on the same page immediately and on every page
  imported after, marked "זוהה מהכתב" (threshold 0.92: a wrong auto-fill
  costs trust, an empty box costs keystrokes).
- The archive doubles as the lexicon: autocomplete offers names, cities,
  professions and previously corrected words while typing.
- A transcribed page becomes a normal note (journaled, FTS-indexed,
  semantically embedded) on the contact the user chooses; the scan itself
  lives as a BLOB *inside* the encrypted database, so pages are protected
  and backed up with the data they belong to.

Two hard-won pixels: Otsu's threshold lands *on* the dark class in a clean
scan, so the ink test is `<=`, not `<`; and a word's descriptor must be
trimmed against a padded window rather than its line band, because band
height is a property of the whole line — the same word on two lines was
clipped differently and read as two shapes.

The corrections table is also a growing labeled dataset of exactly this
hand. When it is large enough, fine-tuning a small HTR model *on this
machine* becomes the natural next iteration — the workbench then starts
from that model's proposals instead of empty boxes, with the same
correction loop on top.

## ADR-038 — קטגוריות חכמות: מדפים שממלא כלל, עם דריסה ידנית

The user asked for categories — "רבנים בחו"ל", "סופרי סת"ם" — for
navigation on the home screen and in search, a dashboard to create and
edit them, and "a creative way" to develop the idea. The schema already had
a bare `categories` table with hand assignment and no UI.

The creative step is that a category is a **rule, not a list**. A shelf
like "רבנים בחו"ל" is *defined* — occupation contains רב/דיין and country
is not Israel — and the archive fills it. New contacts land on the right
shelves as they are entered; a profession corrected on a card moves the
person; a note transcribed from a notebook puts them on "מהמחברות". Hand
work is reserved for exceptions: a person can be pinned in or kept out,
and the card says which ("לפי הכלל" / "ידני").

Decisions, and what each buys:

- **Vocabulary, not a query language.** A condition is *field · operator ·
  values*: fourteen fields named the way the user thinks (`occupation` is
  profession, role, title and prefix together; `notes` is every note
  field), eight operators, values OR-ed within a condition, conditions
  AND-ed or OR-ed. It reads as a sentence in the editor and is described
  as one on the dashboard. `contains` is a **word-start** match on
  normalized text: `רב` finds `רבנים`, not `ערב` — a two-letter substring
  would have pulled in half the archive.
- **Two evaluators, one contract.** `packages/core/src/category-rules.ts`
  evaluates in TypeScript for the browser build; `categories.rs` compiles
  the same rule to SQL over `contacts c` (with the Hebrew normalizer
  registered as the SQL function `yanuka_normalize`). The contract suite
  runs the same scenarios against both; drift fails CI.
- **Cached, not computed on read.** Rule matches live in
  `category_matches`, refreshed by `reindex_contact` at the end of every
  mutating transaction — the same hook that keeps FTS honest — and rebuilt
  per category when a rule is edited. The `category_members` view joins
  cache and manual rows into one definition of membership that the FTS
  document, the facet, the card and the counts all read. Consequence:
  typing a category's *name* finds its members, and the category facet
  filters by effective membership, with no special-casing in search.
- **Exclusions survive edits.** `contact_categories.mode` is
  `include`/`exclude`; an ordinary contact edit rewrites pins from the
  form but never touches exclusions — "not on this shelf" is a decision
  made on the card, not a field of the form.
- **Meaning as a condition.** `similar` compares the archive's stored
  vectors (ADR-036) to a free sentence, cosine ≥ 0.82 — stricter than
  search's 0.80 because there is no lexical layer to anchor it. Only the
  desktop has the model, so such rules are refreshed after a contact's
  vectors are synced; the browser demo approximates with word overlap.
- **Defaults, once.** Twelve shelves are installed into an archive that has
  none, then a marker is set; a user who deletes them is not
  second-guessed. The same JSON seeds the browser demo (through the
  migrations generator) and the Rust installer (`include_str!`).
- **Suggestions from the data.** Recurring professions, tags and cities
  without a shelf are offered on the dashboard with their counts; one
  click opens the editor pre-filled.

Rejected: tags alone (no rule, no home tiles — the request was navigation
that stays current without upkeep); saved searches (a result list, not a
membership the card can explain or the user can override); SQL triggers
(cannot see joined tables or call the normalizer); computing membership on
every read (correct but makes facets and FTS special cases, and counts on
the home screen cost a rule evaluation per tile per paint).

Consequences: `reindex_contact` is now also the categories reconciler, so
every write path pays one predicate per rule category (hundreds of
microseconds; thousands of contacts × a dozen rules on a rebuild is well
under a second). Renaming a category reindexes its members. `category`
facets and `category` FTS hits now include rule members, which is the
point. Nesting (`parent_id`) remains in the schema and unused.

## ADR-039 — שרת וסנכרון: עמית שתמיד דלוק, ומיזוג לפי שדה במכשיר

Delivers ADR-019. The journal, the cursors and the conflict table had been
in place since 0.1; what was missing was a peer to talk to and the rules for
taking its word in. The user asked to move to the next stage; sync is
product priority 5 and the ground every later stage (permissions, web,
Android) stands on.

Decisions, and what each buys:

- **The server is `yanuka-db` behind HTTP, on SQLite — not Postgres.**
  `server/yanuka-server` is a few hundred lines of axum over the same crate
  the desktop uses: one schema, one set of migrations, one search engine,
  one sync protocol. A contacts archive of thousands of records and a
  handful of devices needs none of what Postgres adds, and needs very much
  what it removes: a single binary a person can run on a NAS, a Raspberry
  Pi, a tiny VPS or the central machine itself, with a file to back up.
  The server's copy is a real, searchable archive, which is what a thinner
  web client will read later. `DATABASE.md`'s Postgres mapping stays as a
  record of how the dialect would be contained if scale ever demanded it.
- **The unit is a revision: whole state plus the changed fields.** SYNC.md
  had said "changed fields only". Whole state is what a device that has
  never seen a record needs — and what makes a first pairing a plain push
  of everything. The changed set is what keeps merging per field. Both
  ride together; the cost is bytes, which are cheap here.
- **The server refuses; the device merges.** A push whose base is stale is
  answered with the current version, never applied and never merged. The
  device pulls, merges three-way by field against what it changed locally,
  and pushes again. Merging where the person is means a conflict can be
  shown and decided; merging on the server would have meant deciding for
  them or storing a decision nobody made.
- **Conflicts hold the record.** A colliding field writes a `conflicts`
  row with both values and keeps the record out of the push until a person
  chooses — local, remote or "I edited it". Fields that did not collide
  merge meanwhile, so one disputed phone number never blocks a city
  correction. Nothing is decided by clock.
- **Remote changes are journaled.** They enter `mutations` as `synced`
  rows under the other device's id, so the card history shows who changed
  what on which machine, and the journal remains the one record of what
  happened to a contact.
- **The journal was made sufficient.** A contact edit now journals which
  collections moved (phones, emails, aliases, specialties, languages, tags,
  manual categories) — previously invisible to history too — and a
  favourite toggle and a category reorder are journaled at all. Without
  this a phone-only edit would have pushed with an empty changed set and
  been dropped on arrival.
- **Devices pair with a one-time code; tokens are hashed.** The server
  prints a code at first start and any paired device can mint the next;
  the desktop keeps its token in the encrypted database. Only SHA-256
  digests live on the server (`devices.token_hash`, `pair_codes`). Revoking
  a device is one command; disconnecting a device is one button, and
  keeps everything local.
- **No network in the engine.** `yanuka_db::sync` sees a `Transport` of
  two calls and a `Database` it borrows briefly; the whole protocol — two
  devices and a server — runs in one test process over three in-memory
  databases. HTTP is one file behind a feature; the desktop's worker never
  holds the database while it waits on a socket.

Rejected: Postgres now (a second dialect, a second migrations directory and
a service to operate, for nothing this archive needs); last-write-wins
(clocks on offline machines are not comparable, and it deletes what a human
typed); server-side merge (decides for the person or stores an undecided
state); CRDTs (a contact is not a text document — per-field merge with human
conflicts is the honest model at this scale); TLS terminated by the server
(a reverse proxy or a private network does it better, and the README says
which); an event stream over WebSocket (a five-minute poll plus a wake on
local change is indistinguishable for two or three people sharing one
archive).

Cost: migration 0005 (bookkeeping tables only); `sha2`, `getrandom` and an
optional `ureq` in the storage crate; `axum` and `tokio` in the server; a
thread in the desktop. Users and permissions are still not enforced
(ADR-020): the server authenticates *devices*; a person's role arrives with
the web client.

## ADR-040 — אנדרואיד: אותו קוד ב-Tauri, APK מצורף לשחרור, בלי Google Play

The user asked for the application on Android, privately — "how do I
download it? APK? do we upload to Google Play? I want it private for
real." ARCHITECTURE.md had pencilled in React Native for mobile, before the
desktop shell existed.

Decisions, and what each buys:

- **Tauri's Android target, not React Native.** The app is already Tauri 2,
  which builds for Android: the same React screens run in the system
  WebView, and the same `yanuka-db` — SQLite, the Hebrew search, notebook
  import, the sync engine — compiles for arm64. The phone gets a full local
  archive that works without a network and syncs through the server
  (ADR-039). React Native would have meant rewriting every screen without
  `@yanuka/ui`; a browser client would have meant a phone that works only
  online. Neither serves the product's first two priorities.
- **A sideloaded APK on the Releases page, no store.** Every release
  attaches `OtzarShlomo_<version>_android.apk` next to the Windows
  installer; the phone opens the link and installs, and updates the same
  way. Google Play's private tracks would add a developer account, a
  review, a published privacy policy and a Google account on every phone —
  for one thing the APK lacks, automatic updates. Not worth it for a
  private tool; possible later.
- **One signing key, kept in the repository's secrets.** Android installs
  an update only over the same signature, so the key is what makes
  "install the next APK over the old one" work and what keeps anyone else
  from shipping an "update" to that phone. The CI action signs with the
  key from `ANDROID_KEYSTORE_BASE64` when it is set and with a throwaway
  key otherwise — loudly, so a fork or a first run still produces an APK
  that installs, and the warning says why the next one will not update it.
  The keystore itself is never committed.
- **Two things compiled out on the phone, on purpose.** The embedding model
  (no Android binaries for the runtime, and 120 MB would triple the APK):
  search on the phone is the lexical layers — the same normalizer,
  phonetics and ranking — and "לפי משמעות" says it is desktop-only. And
  SQLCipher (a vendored OpenSSL cross-build for a benefit Android already
  provides): the phone's own file-based encryption protects app storage
  once the phone has a lock screen, and the database lives in the app's
  private directory that no other app can read. Both are Cargo target
  tables, not forks of the code: the shell compiles the same `state.rs`
  and `commands.rs` with `cfg(target_os = "android")` around the two
  spots that differ.
- **The phone layout follows the viewport, not the platform.** Below 768
  px the side rail becomes a bottom bar and a floating add button, facets
  move into a drawer, the contact table becomes tappable rows. A narrow
  desktop window gets the same, and the browser build tests it with a
  Pixel-sized Playwright project — the phone chrome never depends on a
  phone to be exercised.
- **Plain HTTP is allowed for the sync server.** Android blocks cleartext
  by default; a home server on the LAN speaks HTTP (server/README.md,
  shape 1). The manifest allows it; an internet server sits behind HTTPS
  regardless.
- **`gen/android` is committed.** Tauri generates it once; the icons, the
  signing configuration and the manifest permission are ours to keep, so
  it is a normal part of the source tree (the schemas directory stays
  generated and ignored).

Rejected: Google Play (above); a PWA (no local database worth the name, and
online-only); React Native (a second UI); bundling the model (APK size);
committing the keystore (SECURITY.md's first rule).

Cost: an Android job in CI (~10 minutes, cached), the `gen/android`
tree, `tauri.android.conf.json` with no bundled resources, and a few
`cfg(target_os = "android")` lines. The phone cannot yet take photos of
notebook pages straight into the importer — the file picker works, the
camera is a later plugin.

## ADR-041 — הממשק לעולם אינו ממתין לרשת

The owner reported that on the main computer, with no network, a save did
not happen — it went through only once the connection was back. The whole
point of the product (PRODUCT.md, promise 1) is that everything local works
without a network, and 0.1.0 through 0.11.0 all carried this defect.

What happened: TanStack Query, which every screen uses to read and write
through the repository, defaults to `networkMode: 'online'` — a query or a
mutation is *paused* while the window reports itself offline and resumes on
the next `online` event. The client in `main.tsx` never said otherwise. The
window's `offline` event fires when Windows loses its last connected adapter
(Wi-Fi off, cable out); an adapter that is connected but has no internet
behind it usually still counts as online — which is why the archive worked
at the desk and failed away from it. Nothing was lost: the save sat in the
browser and landed when the network came back, which is exactly the symptom
reported. A card never opened in the session showed "not found" for the same
reason: its read was paused, not loading.

Decision: **the UI layer never gates on browser connectivity.** The data
source is a local database over Tauri IPC (or the in-memory repository in a
browser); connectivity is not its business. `createQueryClient()` in
`apps/desktop/src/lib/query-client.ts` sets `networkMode: 'always'` for both
queries and mutations, and is a factory so a unit test can build the same
client without mounting the app. The sync worker is the one part that does
talk to the network, and it does so from Rust, off the UI thread, releasing
the database before every call (SYNC.md, "The worker").

Guards, so this stays fixed:

- `query-client.test.ts` forces the online manager offline and proves a
  mutation and a query still complete — and that with the library's defaults
  they would not.
- `e2e/offline.spec.ts` (and a case in `mobile.spec.ts`) takes the browser
  offline after the app has mounted and adds, edits, annotates and finds a
  contact through the real screens; a never-visited card opens instead of
  saying "not found".
- In `crates/yanuka-db/tests/sync.rs` the test transport asserts, on every
  call, that the device's database is not borrowed — a `RefCell` makes this
  deterministic — so holding the connection across a network call would fail
  every sync test at once. A cycle against an unreachable server is shown to
  fail cleanly, leave no transaction open and stay out of the way of local
  writes, which all go up in one cycle later; and a record held by an open
  conflict is shown to remain editable offline and to go up as it stands
  after a manual resolution.
- A cycle cut off half-way — the pull integrated changes, then the push found
  the link gone — used to drop its report with the error, so the desktop
  never re-embedded what had just arrived. `run_cycle_partial` hands the
  report back alongside the error; the worker reads the report first.

Not changed, on purpose: the Windows installer still downloads the WebView2
runtime on a machine that lacks it (`webviewInstallMode` default). That is a
one-time install step, the runtime is already present on Windows 11 and on
updated Windows 10, and an offline installer would add about 150 MB to every
release. Recorded here so it is a decision rather than an oversight.

## ADR-042 — מתקין Windows בלחיצה אחת, בתבנית NSIS משלנו

**הקשר.** המתקין היה אשף MUI הקלאסי של Tauri: מסך פתיחה עם תמונת צד,
מסך בחירת תיקייה, מסך "כבר מותקן, מה לעשות?", התקדמות עם יומן קבצים
ומסך סיום עם תיבות סימון. הבקשה: מראה של "התוכנות הגדולות" (Discord,
Zoom, Spotify): חלון אחד, כפתור אחד.

**ההחלטה.** `bundle.windows.nsis.template` מצביע על
`apps/desktop/src-tauri/windows/installer.nsi`, העתק של תבנית Tauri
(tauri-cli 2.11.4) עם שינויים מסומנים `MODERN` בלבד:

- **מראה.** חלון כחול כהה (ערכת הנושא הכהה של האפליקציה) עם זהב מהלוגו.
  רצועת הכותרת, התמונות וכפתורי הבא/הקודם/ביטול מוסתרים, ושטח הדף נמתח
  על כל החלון. הכול פקדי Win32 חיים ולא תמונות מוכנות: גופנים בנקודות,
  והלוגו נחתך מ־`icon.ico` בגודל הפיקסלים המדויק. כך הכול חד בכל קנה מידה
  של תצוגה (125%, 150%, 200%) בלי לשלוח תמונה לכל אחד.
- **כפתורים.** תווית לחיצה שטוחה בזהב. כפתור Win32 רגיל אינו מקבל צבע,
  ו־NSIS אינו מאפשר ציור עצמי.
- **זרימה.** פתיחה (התקנה, ו"שינוי" תיקייה) → התקדמות → סיום (פתיחה /
  סגירה). מסך התיקייה הוסר. מסך "כבר מותקן" לעולם אינו מוצג: הוא בוחר מה
  שהמעדכן של Tauri בוחר, התקנה מעל גרסה זהה או ישנה, והסרה לפני התקנה רק
  בהורדת גרסה (או במעבר מ־WiX). קיצור הדרך לשולחן העבודה נוצר תמיד, כמו
  שהתקנה פסיבית תמיד עשתה; `/NS` ועדכונים עדיין מדלגים עליו.
- **שפה.** `/LANG=1037` או `/LANG=1033` כופה שפה; בלי הדגל, כמו קודם, לפי
  שפת Windows. המחרוזות החדשות ב־`Hebrew.nsh` וב־`English.nsh`. את
  `English.nsh` של Tauri היה צריך להעתיק כולו, כי `customLanguageFiles`
  מחליף את הקובץ המובנה ולא מוסיף עליו.
- **מה לא השתנה.** הלוגיקה עצמה (קבצים, רישום, WebView2, ה־hooks, המסיר)
  היא של Tauri כמות שהיא. המסיר נשאר אשף MUI רגיל.

**המחיר.** תבנית מפוצלת צריכה תחזוקה: בכל שדרוג של `@tauri-apps/cli`
משווים את התבנית של Tauri בגרסה החדשה לזו שבכותרת הקובץ ומעבירים את
השינויים. כדי שזה יהיה זול, כל שינוי שלנו מסומן `MODERN`.

**בדיקה.** `.github/workflows/installer-preview.yml` בונה בכל שינוי
בתיקיית `windows/` מתקין־דמה מאותה תבנית (`scripts/installer-preview`:
מטען ריק ותוסף `nsis_tauri_utils` מדומה, שניות במקום `tauri build`),
מריץ אותו על Windows אמיתי, לוחץ על הכפתורים לפי הטקסט שלהם ומצלם את
שלושת המסכים בעברית ובאנגלית. הצילומים נשמרים כ־artifact של הריצה. ריצה
שלא מצליחה להגיע ממסך הפתיחה עד הסגירה נכשלת.

**חלופות שנדחו.** מתקין נפרד שנכתב בטכנולוגיית ווב (WebView): הכי יפה,
אבל עוד אפליקציה לתחזק, קובץ כבד יותר ותלות ב־WebView2 עוד לפני שהוא
הותקן. ליטוש תמונות האשף הקיים: זול, אבל נשאר אשף.
