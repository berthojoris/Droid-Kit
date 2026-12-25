# DroidKit (OMD)

**DroidKit** adalah plugin workflow orkestrasi independen dan companion CLI untuk **Factory Droid CLI** yang ditulis dengan TypeScript (ESM, Node.js 24 LTS). Dirancang untuk pekerjaan coding skala besar agar tetap terstruktur, berbasis bukti (evidence-first), tahan terhadap context compaction, dan menghormati batas izin asli Droid.

> **Disclaimer:** Proyek ini independen dan **bukan** produk resmi Factory maupun Yeachan-Heo (`oh-my-codex`). Implementasi ini menyediakan paritas perilaku terdokumentasi terhadap baseline OMX v0.28.5 dengan arsitektur native Droid.

---

## Daftar Isi

1. [Ringkasan Fitur](#ringkasan-fitur)
2. [Autentikasi (Tanpa `FACTORY_API_KEY`)](#autentikasi-tanpa-factory_api_key)
3. [Mulai Cepat & Verifikasi Lokal](#mulai-cepat--verifikasi-lokal)
4. [Daftar 26 Slash Command `/dk-*`](#daftar-26-slash-command-dk-)
5. [Daftar 18 Native Role Droids](#daftar-18-native-role-droids)
6. [Panduan Companion CLI (`omd`)](#panduan-companion-cli-omd)
7. [Server MCP Stdio Opsional](#server-mcp-stdio-opsional)
8. [Katalog Migrasi Legacy](#katalog-migrasi-legacy)
9. [Arsitektur Keamanan & Penyimpanan State](#arsitektur-keamanan--penyimpanan-state)
10. [Status & Keterbatasan Saat Ini](#status--keterbatasan-saat-ini)
11. [Peta Dokumentasi](#peta-dokumentasi)

---

## Ringkasan Fitur

- **Plugin native ter-generate (`plugins/droidkit/` — 79 file):**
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

# 2. Build seluruh workspace & generate bundle plugin (79 file)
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

| Command | Kegunaan |
| --- | --- |
| `/dk-deep-interview` | Mengklarifikasi brief yang ambigu **satu pertanyaan per giliran** di parent session, menghitung skor kejelasan across 5 dimensi (`intent`, `scope`, `constraints`, `acceptance`, `dependencies`), berhenti pada batas profil (`quick` 5 / `standard` 12 / `deep` 20), dan menghasilkan `spec.md` tanpa mengedit source code. |
| `/dk-plan` | Membuat rencana implementasi terstruktur (affected paths, urutan dependency, acceptance criteria, rollback, risiko) dalam mode direct, interview-backed, atau review di `.dk/plans/`. |
| `/dk-ralplan` | Menjalankan review berurutan **Planner → Architect → Critic** yang terikat pada byte & SHA-256 rencana eksak. Receipt lama otomatis invalid jika rencana berubah. Mode advisory tidak mengotorisasi eksekusi. |
| `/dk-best-practice-research` | Mengumpulkan bukti dari sumber primer resmi beserta tanggal akses, versi, dan digest konten. Menandai sumber usang/tanpa tanggal dan memperlakukan teks eksternal sebagai data tidak tepercaya. |
| `/dk-analyze` | Analisis repositori **read-only** berperingkat (mulai dari #1), membedakan secara tegas antara `evidence` (file + nomor baris), `inference`, dan `unknown`. |
| `/dk-autoresearch` | Riset iteratif berbasis validator (`script` dengan exit code `0` atau `architect` independen — dilarang self-certification), maksimal 5 putaran, dengan sitasi primer terverifikasi. |

### B. Eksekusi & Orkestrasi

| Command | Kegunaan |
| --- | --- |
| `/dk-ultragoal` | Mengeksekusi DAG goal milik DroidKit (`.dk/goals/`) dengan revisi immutable, checkpoint berbasis bukti lulus, dan final gate ketat (cleanup, verifikasi pasca-cleanup, review kode & arsitektur independen). |
| `/dk-autopilot` | Mengorkestrasi rantai wajib **Deep Interview → Ralplan → Ultragoal → QA** dengan replan terbatas bila bukti QA membatalkan rencana. |
| `/dk-team` | Mengoordinasikan worker paralel terbatas (default 3, maks 8) dengan write scope terpisah, Git worktree terisolasi, lease fencing, dan integrasi serial oleh leader. *(Live multi-worker lane masih menunggu T004/T032).* |
| `/dk-cancel` | Mencatat stop intent permanen (`dk cancel <run-id>`) dan mencegah hook Stop me-relaunch workflow tanpa mematikan proses lain yang tidak dimiliki. |

### C. Kualitas, Review & Desain

| Command | Kegunaan |
| --- | --- |
| `/dk-ultraqa` | Menjalankan loop validator adversarial berbasis argv (`shell: false`), maksimal 5 siklus, melacak cakupan skenario & tes flaky, dan selalu menjalankan cleanup satu kali. |
| `/dk-code-review` | Review independen **read-only** dua jalur (kode & arsitektur) yang terikat pada snapshot SHA diff sebelum dan sesudah. Draft PR bersifat lokal; tidak pernah mempublikasi tanpa izin eksplisit. |
| `/dk-ai-slop-cleaner` | Pembersihan terbatas (maks 4 pass) khusus file yang berubah dengan baseline validator terlebih dahulu; otomatis rollback bila terjadi regresi atau perubahan net-zero. |
| `/dk-design` | Membuat atau memperbarui kontrak desain root **`DESIGN.md`** (14 bagian wajib, status `Draft\|Active\|Needs refresh`, panduan aksesibilitas WCAG 2.2 AA) tanpa mengedit source code. |
| `/dk-visual-ralph` | Evaluasi UI terhadap referensi visual yang disetujui (consent, viewport, mask terjustifikasi, kalibrasi noise, cek semantik & aksesibilitas). *(Capture Playwright live opsional/membutuhkan instalasi Playwright).* |
| `/dk-performance-goal` | Evaluasi performa berulang dengan kontrak workload, lingkungan, batas noise `(max-min)/median`, dan budget regresi sebelum dan sesudah perubahan. |

### D. Utilitas, Operator & Integrasi

| Command | Kegunaan |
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
| `/dk-migrate` | Menampilkan panduan pengganti untuk skill, role, dan perintah lama OMX v0.28.5 yang sudah deprecated/merged/retired (tidak pernah auto-execute). |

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

## Panduan Companion CLI (`omd`)

Jalankan setelah `pnpm build`:

```sh
node packages/cli/dist/main.js <command> [options]
```

Sebagian besar command mendukung flag `--json` untuk output terstruktur di stdout (error di stderr).

### 1. Auth, Diagnostik & Lifecycle Setup

```sh
# Cek backend aktif (exec via droid login vs sdk via FACTORY_API_KEY)
omd auth [--backend auto|exec|sdk] [--json]
omd doctor [--json]

# Setup, update, uninstall (dry-run secara default; tambahkan --apply untuk menulis)
omd setup --scope project|user [--project <path>] [--no-merge-agents] [--apply] [--json]
omd update --scope project|user [--project <path>] [--apply] [--json]
omd uninstall --scope project|user [--project <path>] [--apply] [--json]
```

### 2. Status Run, Goal, Cancel, Resume & Plan Card

```sh
omd status [run-id|goal-id] [--json]        # Read-only, tidak memodifikasi/memperbaiki state
omd cancel <run-id> [--reason text] [--json] # Menulis stop intent permanen
omd resume <run-id> [--authorize] [--json]   # Klasifikasi kelayakan resume
omd goal status [goal-id] [--json]           # Status ledger goal read-only
omd hud [--preset minimal|focused|full] [--json]
omd supervision [--project <path>] [--json]  # Scan read-only terbatas satu repo

# Review card perencanaan
omd plan card --project <abs-path> --plan <plan-id> [--require-approved] [--json]
```

### 3. Mission Runner (Batch Prompt Berurutan)

```sh
# Rencanakan dari Markdown checklist atau JSON
omd mission plan --project <path> --file mission.md [--approve] [--json]
omd mission status [mission-id] [--project <path>] [--json]
omd mission approve <mission-id> [--project <path>] [--json]

# Dry-run aman (tanpa eksekusi/mutasi)
omd mission run <mission-id> --dry-run [--project <path>] [--json]

# Eksekusi live via droid exec (memakai droid login, tanpa FACTORY_API_KEY)
omd mission run <mission-id> [--project <path>] [--json]
omd mission resume <mission-id> [--project <path>] [--json]

# Rekonsiliasi manual
omd mission mark <mission-id> --task <id> --status completed|failed|blocked|skipped [--json]
omd mission rerun <mission-id> --task <id> [--json]
```

### 4. Wiki Lokal & Observabilitas Sesi

```sh
# Wiki Markdown/JSON lokal di .dk/wiki/ (menolak secret otomatis)
omd wiki list [--project <path>] [--json]
omd wiki search --query <text> [--tag <tag>] [--project <path>] [--json]
omd wiki add --slug <kebab-case> --title "<judul>" --body "<isi>" [--tags a,b] [--project <path>]
omd wiki read --slug <slug> [--project <path>] [--json]
omd wiki lint [--project <path>] [--json]
omd wiki delete --slug <slug> --confirm [--project <path>] [--json]

# Analisis event sesi tersanitasi
omd session search --file events.json --query <text> [--json]
omd session usage --file events.json [--json]
omd session friction --file events.json [--json]
omd session timeline --file events.json [--json]
omd session export --file events.json      # Redaksi secret otomatis
```

### 5. Policy Gates, Code Intel & Migrasi

```sh
omd legacy [nama-lama] [--json]
omd git-master --action status|diff|commit|push|rebase [--explicit-approval] [--json]
omd ask --provider claude|gemini|throng|custom [--opt-in] [--consent] [--json]
omd notifications --channel webhook|discord|slack|telegram|openclaw|clawdbot [--enabled] [--secret-env ENV_NAME] [--json]
omd code-intel codegraph [--json]
omd code-intel sparkshell -- <argv...>     # Memblokir sh -c / cmd /c / powershell -Command
omd workstreams [--enabled] [--org-allowed] [--consent] [--json]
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

`packages/mcp/dist/server.js` menyediakan server MCP JSON-RPC 2.0 **read-only** yang **mati secara default** dan hanya melayani 3 tool sempit (`omd_list_runs`, `omd_get_run_status`, `omd_get_state_file` di dalam `.dk/`):

```sh
node packages/mcp/dist/server.js --enabled --project /path/ke/repo
```

---

## Katalog Migrasi Legacy

Perintah lama dari OMX v0.28.5 dipetakan tanpa pernah mengeksekusi runtime lama secara otomatis:

| Surface Lama | Status | Pengganti DroidKit |
| --- | --- | --- |
| `ralph`, `ralph-init` | deprecated | `/dk-ultragoal` |
| `ultrawork` | deprecated | `/dk-team` |
| `pipeline` | deprecated | `/dk-autopilot` |
| `autoresearch-goal` | deprecated | `/dk-autoresearch` |
| `prometheus-strict` | deprecated | `/dk-ralplan` |
| `configure-discord/telegram/slack/openclaw` | merged | `/dk-configure-notifications` |
| `tdd`, `build-fix` | merged | `/dk-ultraqa` |
| `security-review` | merged | `/dk-code-review` |
| `omx-explore` | retired | Droid `dk-explore` |
| `visual-verdict`, `web-clone` | retired | `/dk-visual-ralph` |
| `missions` | deprecated | `dk mission` |

---

## Arsitektur Keamanan & Penyimpanan State

- **State lokal terpisah dari `.factory`:** seluruh state disimpan di `.dk/` (`runs/`, `goals/`, `plans/`, `interviews/`, `research/`, `analysis/`, `missions/`, `wiki/`, `hooks/`).
- **Eksekusi proses aman:** selalu berbasis argv dengan `shell: false`, menolak NUL/newline, dan memblokir raw shell wrapper pada `sparkshell`.
- **Anti path-traversal:** validasi lexical + `realpath` containment terhadap symlink/junction escape di Windows dan POSIX.
- **Redaksi secret:** token/API key/private key dideteksi dan diredaksi pada wiki, advisor, log sesi, ekspor, dan notifikasi.
- **Integritas state:** JSONL hash-chained dengan fsync, atomic write (`temp` + `fsync` + `rename`), lock fencing token, dan evidence registry immutable.

---

## Status & Keterbatasan Saat Ini

- **Siap dipakai secara lokal:** seluruh 26 slash command `/dk-*`, 18 role droids, core engine (M1/M3/M5/M6), companion CLI, `dk mission` live `exec` (memakai `droid login`), `scripts/pack.mjs`, dan threat tests sudah terverifikasi.
- **Item `BLOCKED` yang menunggu lingkungan/otorisasi eksternal** (dicatat lengkap di [TASK.md](TASK.md#deferred-external--live-follow-ups-2026-12-25)):
  1. **Live `dk team` multi-worker & `SubagentStop` hook (`T004`, `T032`):** menunggu kebijakan tool `Task` dan uji host Linux/macOS.
  2. **Live Playwright screenshot-diff (`T041`):** membutuhkan instalasi Playwright eksplisit oleh pengguna.
  3. **Live SDK smoke (`T003`, `T015`):** hanya jika memilih `--backend sdk` dengan `FACTORY_API_KEY`.
  4. **Hosted CI & live E2E pilot (`T058`, `T059`, `T062`, `T064`, `T065`, `T066`):** Windows 11 & WSL2 Ubuntu lokal sudah hijau; menunggu runner `macos-latest`/`windows-latest` di GitHub Actions dan persetujuan publish rilis.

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
| [docs/PARITY_MATRIX.md](docs/PARITY_MATRIX.md) | Matriks paritas catalog OMX v0.28.5 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Batas modul, state machine & desain penyimpanan |
| [docs/WORKFLOWS.md](docs/WORKFLOWS.md) | Spesifikasi perilaku tiap workflow (W01–W15) |
| [docs/CLI_AND_CONFIG.md](docs/CLI_AND_CONFIG.md) | Kontrak CLI, exit code & skema konfigurasi |
| [docs/SECURITY.md](docs/SECURITY.md) | Trust boundary, model ancaman & kebijakan redaksi |
| [docs/PORTABILITY.md](docs/PORTABILITY.md) | Bukti portabilitas Windows / Linux / macOS |
| [docs/RELEASE.md](docs/RELEASE.md) | Panduan packaging, migrasi, rollback & rilis |
| [docs/ADR.md](docs/ADR.md) | Architecture Decision Records (ADR 001–017) |
