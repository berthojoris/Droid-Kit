# DroidKit

**DroidKit** adalah plugin workflow orkestrasi independen dan companion CLI untuk **Factory Droid CLI** yang ditulis dengan TypeScript (ESM, Node.js 24 LTS). Dirancang untuk pekerjaan coding skala besar agar tetap terstruktur, berbasis bukti (evidence-first), tahan terhadap context compaction, dan menghormati batas izin asli Droid.

> **Disclaimer:** Proyek ini independen dan **bukan** produk resmi Factory maupun Yeachan-Heo (`oh-my-codex`). Implementasi ini menyediakan paritas perilaku terdokumentasi terhadap baseline OMX v0.28.5 dengan arsitektur native Droid.

---

## Daftar Isi

1. [Ringkasan Fitur](#ringkasan-fitur)
2. [Autentikasi (Tanpa `FACTORY_API_KEY`)](#autentikasi-tanpa-factory_api_key)
3. [Mulai Cepat & Verifikasi Lokal](#mulai-cepat--verifikasi-lokal)
4. [Daftar 26 Slash Command `/dk-*`](#daftar-26-slash-command-dk-)
5. [Daftar 18 Native Role Droids](#daftar-18-native-role-droids)
6. [Panduan Companion CLI (`dk`)](#panduan-companion-cli-dk)
7. [Server MCP Stdio Opsional](#server-mcp-stdio-opsional)
8. [Katalog Migrasi Legacy](#katalog-migrasi-legacy)
9. [Arsitektur Keamanan & Penyimpanan State](#arsitektur-keamanan--penyimpanan-state)
10. [Status & Keterbatasan Saat Ini](#status--keterbatasan-saat-ini)
11. [Peta Dokumentasi](#peta-dokumentasi)

---

## Ringkasan Fitur

- **Plugin native ter-generate (`plugins/droidkit/` — 80 file):**
  - **26 slash command `/dk-*`** dan skill terkait tanpa tabrakan nama lintas surface.
  - **18 native role droids** dengan batas tool ketat (`read-only` tidak pernah mendapat `Edit`, `Write`, atau `Execute`).
  - **9 lifecycle hook registrations** (`hooks/hooks.json`) dengan runtime continuation bridge bebas dependensi (`hooks/dk-hook.mjs`).
  - **2 output styles** (`dk-evidence` dan `dk-concise`).
  - Metadata runtime bebas TypeScript (`runtime/dk.mjs` + `runtime/catalog.json`).
- **Core engine tahan banting (`@droidkit/core`):**
  - Schema Zod ketat, event journal append-only dengan hash chain & fsync, atomic snapshot, lock & lease fencing, policy/budget guard, evidence registry immutable, dan Git worktree isolation.
- **Companion CLI (`@droidkit/cli`):**
  - Kontrol lifecycle run/goal/mission, manajemen setup/update/uninstall, wiki lokal, analisis sesi, HUD read-only, diagnostik, dan policy gate keamanan.
- **Adapter Droid (`@droidkit/droid-adapter`):**
  - Mendukung `exec` backend (default, memakai `droid login`) dan `sdk` backend (opsional, memakai `FACTORY_API_KEY`).

---

## Autentikasi (Tanpa `FACTORY_API_KEY`)

**Pengguna plugin DroidKit tidak wajib membuat `FACTORY_API_KEY`.**

Secara default, `selectDroidBackend({ preference: 'auto' })` memilih backend secara otomatis:

| Backend | Auth yang digunakan | Perlu `FACTORY_API_KEY`? | Keterangan |
| --- | --- | --- | --- |
| **`exec`** *(default)* | Sesi **`droid login`** native | **Tidak** | Dipakai otomatis oleh `dk mission run\|resume` dan `dk doctor` |
| **`sdk`** *(opsional)* | `FACTORY_API_KEY` env var | **Ya** | Batasan resmi `@factory/droid-sdk` 0.12.0 yang tidak membaca `droid login` |

Untuk memeriksa backend aktif:

```sh
node packages/cli/dist/main.js auth
node packages/cli/dist/main.js auth --backend sdk
node packages/cli/dist/main.js doctor
```

> API key mentah **tidak pernah** disimpan di `.dk/settings.json`, file plugin, log, atau argumen CLI. Jika Anda ingin memakai `--backend sdk`, ekspor `FACTORY_API_KEY` di environment shell atau simpan di OS keychain.

---

## Mulai Cepat & Verifikasi Lokal

Prasyarat: **Node.js >= 24.0.0**, **pnpm 11.24.0**, **Git**, dan **Factory Droid CLI** (sudah login via `droid login`).

```sh
# 1. Install dependensi terkunci
pnpm install --frozen-lockfile

# 2. Build seluruh workspace & generate bundle plugin (80 file)
pnpm build

# 3. Verifikasi tipe, lint, bundle plugin, manifest & allowlist packaging
pnpm typecheck
pnpm lint
pnpm check:plugin
pnpm verify:plugin
node scripts/pack.mjs --dry-run

# 4. Jalankan pengujian
pnpm test -- --maxWorkers=4
```

Pasang plugin dari clone ini (nama marketplace adalah nama foldernya):

```sh
droid plugin marketplace add <path-ke-repo>
droid plugin install droidkit@<nama-folder> --scope project
```

Instalasi ini membuat `.factory/settings.json` di proyek. Commit atau abaikan file itu dulu, karena `goal create` dan `autopilot` menolak checkout yang tidak bersih.

Uji live opt-in (butuh `droid login` dan memakai kredit model):

```sh
DK_LIVE_SMOKE=1 node scripts/e2e-live.mjs
```

Pengujian Git worktree riil (opt-in):

```powershell
# Windows PowerShell
$env:DK_TEST_GIT='1'; pnpm exec vitest run packages/core/test/worktrees/node-git.test.ts
```

```sh
# Linux / macOS
DK_TEST_GIT=1 pnpm exec vitest run packages/core/test/worktrees/node-git.test.ts
```

---

## Daftar 26 Slash Command `/dk-*`

Semua command memakai prefix `/dk-*` (ADR-006) agar tidak bentrok dengan perintah bawaan Droid seperti `/plan`, `/review`, atau `/cancel`.

### A. Perencanaan & Riset

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Command&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Kegunaan |
| --- | --- |
| `/dk-grill-me` | Membaca kode lalu menanyakan satu keputusan yang masih terbuka per giliran. Pilihan pertama berisi rekomendasi dan alasannya. Pilih nomor, tulis jawaban sendiri, atau ketik `Skip`. Hasilnya tersimpan di `.dk/interviews/<id>/spec.md`. |
| `/dk-plan` | Membuat rencana implementasi terstruktur (affected paths, urutan dependency, acceptance criteria, rollback, risiko) dalam mode direct, interview-backed, atau review di `.dk/plans/`. |
| `/dk-ralplan` | Menjalankan review berurutan **Planner → Architect → Critic** yang terikat pada byte & SHA-256 rencana eksak. Receipt lama otomatis invalid jika rencana berubah. Mode advisory tidak mengotorisasi eksekusi. |
| `/dk-best-practice-research` | Mengumpulkan bukti dari sumber primer resmi beserta tanggal akses, versi, dan digest konten. Menandai sumber usang/tanpa tanggal dan memperlakukan teks eksternal sebagai data tidak tepercaya. |
| `/dk-analyze` | Analisis repositori **read-only** berperingkat (mulai dari #1), membedakan secara tegas antara `evidence` (file + nomor baris), `inference`, dan `unknown`. |
| `/dk-autoresearch` | Riset iteratif berbasis validator (`script` dengan exit code `0` atau `architect` independen — dilarang self-certification), maksimal 5 putaran, dengan sitasi primer terverifikasi. |

Contoh penggunaan Grill Me mengikuti [alur Antigravity CLI](https://antigravity.google/docs/commands/grill-me/).

- `/dk-grill-me Tambahkan batas unduhan per akun` menggali keputusan yang belum jelas sebelum melanjutkan tugas. Tanpa deskripsi, Droid menanyakan tujuan setelah membaca proyek.
- `/dk-grill-me Buat rencana untuk batas unduhan, tunggu persetujuan saya` meminta rencana dari hasil wawancara. Untuk menggabungkan kedua alur secara eksplisit, sertakan `/dk-plan` dalam permintaan.

DroidKit memakai antarmuka tanya jawab yang tersedia di Droid atau daftar bernomor dalam percakapan. Pintasan keyboard Antigravity bergantung pada aplikasi host. Sesi yang sudah tersimpan tetap memakai perintah internal `dk interview`.

### B. Eksekusi & Orkestrasi

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Command&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Kegunaan |
| --- | --- |
| `/dk-ultragoal` | Mengeksekusi DAG goal milik DroidKit (`.dk/goals/`) dengan revisi immutable, checkpoint berbasis bukti lulus, dan final gate ketat (cleanup, verifikasi pasca-cleanup, review kode & arsitektur independen). |
| `/dk-autopilot` | Mengorkestrasi rantai wajib **Grill Me → Ralplan → Ultragoal → QA** dengan replan terbatas bila bukti QA membatalkan rencana. |
| `/dk-team` | Mengoordinasikan worker paralel terbatas (default 3, maks 8) dengan write scope terpisah, Git worktree terisolasi, lease fencing, dan integrasi serial oleh leader. |
| `/dk-cancel` | Mencatat stop intent permanen (`dk cancel <run-id>`) dan mencegah hook Stop me-relaunch workflow tanpa mematikan proses lain yang tidak dimiliki. |

### C. Kualitas, Review & Desain

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Command&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Kegunaan |
| --- | --- |
| `/dk-ultraqa` | Menjalankan loop validator adversarial berbasis argv (`shell: false`), maksimal 5 siklus, melacak cakupan skenario & tes flaky, dan selalu menjalankan cleanup satu kali. |
| `/dk-code-review` | Review independen **read-only** dua jalur (kode & arsitektur) yang terikat pada snapshot SHA diff sebelum dan sesudah. Draft PR bersifat lokal; tidak pernah mempublikasi tanpa izin eksplisit. |
| `/dk-ai-slop-cleaner` | Pembersihan terbatas (maks 4 pass) khusus file yang berubah dengan baseline validator terlebih dahulu; otomatis rollback bila terjadi regresi atau perubahan net-zero. |
| `/dk-design` | Membuat atau memperbarui kontrak desain root **`DESIGN.md`** (14 bagian wajib, status `Draft\|Active\|Needs refresh`, panduan aksesibilitas WCAG 2.2 AA) tanpa mengedit source code. |
| `/dk-visual-ralph` | Evaluasi UI terhadap referensi visual yang disetujui (consent, viewport, mask terjustifikasi, kalibrasi noise, cek semantik & aksesibilitas). *(Capture Playwright live opsional/membutuhkan instalasi Playwright).* |
| `/dk-performance-goal` | Evaluasi performa berulang dengan kontrak workload, lingkungan, batas noise `(max-min)/median`, dan budget regresi sebelum dan sesudah perubahan. |

### D. Utilitas, Operator & Integrasi

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Command&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Kegunaan |
| --- | --- |
| `/dk-doctor` | Diagnostik read-only yang memisahkan kesiapan statis (`installedReady`), runtime (`runtimeReady`), dan produksi (`productionReady`) beserta backend aktif. |
| `/dk-setup` | Pratinjau atau terapkan setup DroidKit ber-scope (`project`/`user`) dengan backup, blok terkelola `AGENTS.md`, dan pencatatan kepemilikan di `.dk/install.json`. |
| `/dk-hud` | Menampilkan ringkasan status run read-only (`minimal`, `focused`, `full`) beserta jumlah worker, freshness, dan blocker. |
| `/dk-wiki` | Mengelola knowledge base Markdown lokal di `.dk/wiki/` dengan pencarian keyword, tag, lint link rusak, dan penolakan secret. |
| `/dk-skill` | Menemukan, memvalidasi, dan mengelola skill milik DroidKit tanpa menimpa perintah bawaan Droid (`/cancel`, `/help`, `/settings`, `/review`, dll.). |
| `/dk-git-master` | Saran Git read-only, scoped local commit (menjaga file kotor milik pengguna), dan approval wajib untuk rewrite/push. |
| `/dk-ask` | Konsultasi opsional ke CLI advisor eksternal lokal yang sudah terpasang (`claude`, `gemini`, `throng`, `custom`) dengan opt-in eksplisit, consent data-sharing, dan redaksi secret. |
| `/dk-configure-notifications` | Konfigurasi notifikasi opt-in (default mati) untuk webhook, Discord, Telegram, Slack, OpenClaw, Clawdbot, atau custom command dengan `secretEnvRef`, deduplikasi, dan rate limit. |
| `/dk-roles` | Menampilkan katalog lengkap 18 native role droids beserta policy dan tier masing-masing. |
| `/dk-migrate` | Menampilkan panduan pengganti untuk skill, role, dan perintah lama yang sudah deprecated/merged/retired (tidak pernah auto-execute). |

---

## Daftar 18 Native Role Droids

Semua droid default menggunakan `model: inherit` (mengikuti model host Droid pengguna):

| Droid | Role | Policy | Tier |
| --- | --- | --- | --- |
| `dk-explore` | Explore | `read-only` | `light` |
| `dk-analyst` | Analyst | `read-only` | `heavy` |
| `dk-planner` | Planner | `read-only` | `heavy` |
| `dk-architect` | Architect | `read-only` | `heavy` |
| `dk-verifier` | Verifier | `read-only` | `heavy` |
| `dk-code-reviewer` | Code Reviewer | `read-only` | `heavy` |
| `dk-researcher` | Researcher | `read-only` | `heavy` |
| `dk-critic` | Critic | `read-only` | `heavy` |
| `dk-vision` | Vision | `read-only` | `heavy` |
| `dk-debugger` | Debugger | `scoped-write` | `medium` |
| `dk-executor` | Executor | `scoped-write` | `medium` |
| `dk-team-executor` | Team Executor | `scoped-write` | `medium` |
| `dk-dependency-expert` | Dependency Expert | `scoped-write` | `medium` |
| `dk-test-engineer` | Test Engineer | `scoped-write` | `medium` |
| `dk-designer` | Designer | `scoped-write` | `medium` |
| `dk-writer` | Writer | `scoped-write` | `medium` |
| `dk-git-master` | Git Master | `scoped-write` | `medium` |
| `dk-code-simplifier` | Code Simplifier | `scoped-write` | `medium` |

- Role **`read-only`** hanya memiliki: `Read`, `Grep`, `Glob`, `LS`, `WebSearch`, `FetchUrl`.
- Role **`scoped-write`** menambahkan: `Edit`, `Write`, `Execute`.

---

## Panduan Companion CLI (`dk`)

Jalankan setelah `pnpm build`:

```sh
node packages/cli/dist/main.js <command> [options]
```

Sebagian besar command mendukung flag `--json` untuk output terstruktur di stdout (error di stderr).

### 1. Auth, Diagnostik & Lifecycle Setup

```sh
# Cek backend aktif (exec via droid login vs sdk via FACTORY_API_KEY)
dk auth [--backend auto|exec|sdk] [--json]
dk doctor [--json]

# Setup, update, uninstall (dry-run secara default; tambahkan --apply untuk menulis)
dk setup --scope project|user [--project <path>] [--no-merge-agents] [--apply] [--json]
dk update --scope project|user [--project <path>] [--apply] [--json]
dk uninstall --scope project|user [--project <path>] [--apply] [--json]
```

### 2. Status Run, Goal, Cancel, Resume & Plan Card

```sh
dk status [run-id|goal-id] [--json]        # Read-only, tidak memodifikasi/memperbaiki state
dk cancel <run-id> [--reason text] [--json] # Menulis stop intent permanen
dk resume <run-id> [--authorize] [--json]   # Klasifikasi kelayakan resume
dk goal status [goal-id] [--json]           # Status ledger goal read-only
dk hud [--preset minimal|focused|full] [--json]
dk supervision [--project <path>] [--json]  # Scan read-only terbatas satu repo

# Review card perencanaan
dk plan card --project <abs-path> --plan <plan-id> [--require-approved] [--json]
```

### Workflow (dipanggil oleh skill)

```sh
dk run start [--session <id>]
dk interview start|answer|finalize --run <id> --input <file>
dk plan create --run <id> --input <file>
dk ralplan start|review|run|revise --plan <id>
dk goal create|start|finish|steer|close

# Menjalankan sesi Droid terpisah dan memakai kredit model
dk team run --run <id> --workers 2
dk ultraqa run --run <id> --input <file> [--repair]
dk code-review run --base <ref>
dk autopilot run --run <id> --interview <id> --checks <file>
```

### 3. Mission Runner (Batch Prompt Berurutan)

```sh
# Rencanakan dari Markdown checklist atau JSON
dk mission plan --project <path> --file mission.md [--approve] [--json]
dk mission status [mission-id] [--project <path>] [--json]
dk mission approve <mission-id> [--project <path>] [--json]

# Dry-run aman (tanpa eksekusi/mutasi)
dk mission run <mission-id> --dry-run [--project <path>] [--json]

# Eksekusi live via droid exec (memakai droid login, tanpa FACTORY_API_KEY)
dk mission run <mission-id> [--project <path>] [--json]
dk mission resume <mission-id> [--project <path>] [--json]

# Rekonsiliasi manual
dk mission mark <mission-id> --task <id> --status completed|failed|blocked|skipped [--json]
dk mission rerun <mission-id> --task <id> [--json]
```

### 4. Wiki Lokal & Observabilitas Sesi

```sh
# Wiki Markdown/JSON lokal di .dk/wiki/ (menolak secret otomatis)
dk wiki list [--project <path>] [--json]
dk wiki search --query <text> [--tag <tag>] [--project <path>] [--json]
dk wiki add --slug <kebab-case> --title "<judul>" --body "<isi>" [--tags a,b] [--project <path>]
dk wiki read --slug <slug> [--project <path>] [--json]
dk wiki lint [--project <path>] [--json]
dk wiki delete --slug <slug> --confirm [--project <path>] [--json]

# Analisis event sesi tersanitasi
dk session search --file events.json --query <text> [--json]
dk session usage --file events.json [--json]
dk session friction --file events.json [--json]
dk session timeline --file events.json [--json]
dk session export --file events.json      # Redaksi secret otomatis
```

### 5. Policy Gates, Code Intel & Migrasi

```sh
dk legacy [nama-lama] [--json]
dk git-master --action status|diff|commit|push|rebase [--explicit-approval] [--json]
dk ask --provider claude|gemini|throng|custom [--opt-in] [--consent] [--json]
dk notifications --channel webhook|discord|slack|telegram|openclaw|clawdbot [--enabled] [--secret-env ENV_NAME] [--json]
dk code-intel codegraph [--json]
dk code-intel sparkshell -- <argv...>     # Memblokir sh -c / cmd /c / powershell -Command
dk workstreams [--enabled] [--org-allowed] [--consent] [--json]
```

### Konvensi Exit Code CLI

| Exit Code | Arti |
| --- | --- |
| `0` | Sukses |
| `1` | Kegagalan state / IO / eksekusi |
| `2` | Input atau argumen tidak valid |
| `3` | Blocked / tidak didukung / tidak ditemukan |
| `4` | Dibatalkan (`cancelled`) |
| `7` | Konflik kepemilikan state / ID ambigu / lock sedang dipakai |

---

## Server MCP Stdio Opsional

`packages/mcp/dist/server.js` menyediakan server MCP JSON-RPC 2.0 **read-only** yang **mati secara default** dan hanya melayani 3 tool sempit (`dk_list_runs`, `dk_get_run_status`, `dk_get_state_file` di dalam `.dk/`):

```sh
node packages/mcp/dist/server.js --enabled --project /path/ke/repo
```

---

## Katalog Migrasi Legacy

Semua perintah lama sudah digantikan oleh perintah berikut:

| Pengganti DroidKit | Kegunaan |
| --- | --- |
| `/dk-ultragoal` | Eksekusi goal dengan checkpoint |
| `/dk-team` | Worker paralel terbatas |
| `/dk-autopilot` | Orkestrasi dari interview sampai QA |
| `/dk-autoresearch` | Riset iteratif berbasis validator |
| `/dk-ralplan` | Review rencana berurutan |
| `/dk-configure-notifications` | Konfigurasi semua channel notifikasi |
| `/dk-ultraqa` | Loop tes dan perbaikan build |
| `/dk-code-review` | Review kode dan arsitektur |
| `/dk-visual-ralph` | Evaluasi UI terhadap referensi visual |
| `dk mission` | Batch prompt berurutan |

Untuk mencari pengganti dari nama perintah lama, jalankan `dk legacy [nama-lama]` atau `/dk-migrate`. Runtime lama tidak pernah dieksekusi otomatis.

---

## Arsitektur Keamanan & Penyimpanan State

- **State lokal terpisah dari `.factory`:** seluruh state disimpan di `.dk/` (`runs/`, `goals/`, `plans/`, `interviews/`, `research/`, `analysis/`, `missions/`, `wiki/`, `hooks/`).
- **Eksekusi proses aman:** selalu berbasis argv dengan `shell: false`, menolak NUL/newline, dan memblokir raw shell wrapper pada `sparkshell`.
- **Anti path-traversal:** validasi lexical + `realpath` containment terhadap symlink/junction escape di Windows dan POSIX.
- **Redaksi secret:** token/API key/private key dideteksi dan diredaksi pada wiki, advisor, log sesi, ekspor, dan notifikasi.
- **Integritas state:** JSONL hash-chained dengan fsync, atomic write (`temp` + `fsync` + `rename`), lock fencing token, dan evidence registry immutable.

---

## Status & Keterbatasan Saat Ini

Setiap fitur punya satu dari tiga status. Rincian, bukti, dan batasannya ada di [docs/STATUS.md](docs/STATUS.md).

| Status | Arti | Fitur |
| --- | --- | --- |
| `LIVE` | Sudah dijalankan dengan Droid CLI asli | plan, ralplan, ultragoal, team, autopilot, ultraqa, code-review, cancel |
| `WIRED` | Bisa dipanggil lewat `dk` dan diuji dengan Git serta file asli, tetapi belum dengan Droid asli | grill-me, setup, doctor, status, hud, wiki, mission, session, git-master, ask, notifications, migrate |
| `CORE` | Engine diuji, tetapi skill-nya baru berupa instruksi dan belum memanggil engine itu | autoresearch, best-practice-research, analyze, ai-slop-cleaner, design, visual-ralph, performance-goal, skill |

- **Fitur baru dibekukan.** Yang diterima hanya perbaikan bug dan pekerjaan yang menaikkan status fitur yang sudah ada.
- Uji live hanya dilakukan di Windows 11. macOS dan runner GitHub Actions belum terbukti.
- Worker lewat SDK dan tool `Task` native tetap terblokir; `dk` memakai `droid exec`.

---

## Peta Dokumentasi

| File | Fungsi |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Aturan engineering & batas otonomi agent |
| [TECHSTACK.md](TECHSTACK.md) | Stack teknologi, layout workspace & strategi routing model |
| [PRD.md](PRD.md) | Kebutuhan fungsional/non-fungsional (R01–R20) |
| [PLAN.md](PLAN.md) | Milestone gates & strategi sequencing |
| [TASK.md](TASK.md) | Backlog T001–T066, bukti verifikasi & catatan deferred follow-up |
| [DESIGN.md](DESIGN.md) | Kontrak desain produk, interaksi & aksesibilitas |
| [docs/STATUS.md](docs/STATUS.md) | Status `CORE`/`WIRED`/`LIVE`, bukti & batasan |
| [docs/PARITY_MATRIX.md](docs/PARITY_MATRIX.md) | Matriks paritas catalog OMX v0.28.5 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Batas modul, state machine & desain penyimpanan |
| [docs/WORKFLOWS.md](docs/WORKFLOWS.md) | Spesifikasi perilaku tiap workflow (W01–W15) |
| [docs/CLI_AND_CONFIG.md](docs/CLI_AND_CONFIG.md) | Kontrak CLI, exit code & skema konfigurasi |
| [docs/SECURITY.md](docs/SECURITY.md) | Trust boundary, model ancaman & kebijakan redaksi |
| [docs/PORTABILITY.md](docs/PORTABILITY.md) | Bukti portabilitas Windows / Linux / macOS |
| [docs/RELEASE.md](docs/RELEASE.md) | Panduan packaging, migrasi, rollback & rilis |
| [docs/ADR.md](docs/ADR.md) | Architecture Decision Records (ADR 001–017) |
