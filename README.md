# Oh My Droid (OMD) — Engineering Documentation Pack
**Baseline riset:** 24 Desember 2026 | **Status:** proposal implementasi, belum diuji | **Target:** plugin native Factory Droid CLI, TypeScript, Windows-first dengan Linux/macOS.

Nama OMD, nama package dan command adalah working names; periksa konflik nama, izin trademark, npm availability sebelum release. Ini bukan produk resmi Factory/Yeachan-Heo. Semua status task PENDING sampai ada bukti.

## Mulai
1. Salin isi folder ini ke root repository baru (jangan overwrite AGENTS.md existing tanpa review).
2. Baca AGENTS.md, TECHSTACK.md, PRD.md dan PLAN.md.
3. Baca docs/SOURCES.md dan docs/DROID_CAPABILITIES.md; jalankan discovery spike T001 dahulu.
4. Gunakan TASK.md sebagai backlog ber-ID dan docs/PARITY_MATRIX.md sebagai kontrak kelengkapan.
5. Jalankan pekerjaan sesuai gates dalam docs/TESTING.md, SECURITY.md dan RELEASE.md. Implementasi belum termasuk dalam pack ini.

## Peta dokumen
| File | Fungsi |
|---|---|
| AGENTS.md | Rules wajib coding agent dan autonomous boundaries |
| TECHSTACK.md | Stack, versi target, role/model routing, commands |
| PRD.md | Tujuan, scope, persona, requirement dan acceptance |
| PLAN.md | Milestone, dependency, gates, sequencing |
| TASK.md | Backlog implementasi detail, status awal |
| docs/DROID_CAPABILITIES.md | Surface asli Droid, batas dan integrasi |
| docs/PARITY_MATRIX.md | Setiap skill/role catalog OMX, runtime dan legacy |
| docs/ARCHITECTURE.md | Modul, adapter, state, orchestration, lifecycle |
| docs/WORKFLOWS.md | Kontrak tiap mode |
| docs/CLI_AND_CONFIG.md | API, CLI dan format config usulan |
| docs/TESTING.md | Unit, contract, E2E, CI, acceptance |
| docs/SECURITY.md | Trust, permissions, crash, credentials dan privacy |
| docs/RELEASE.md | Instalasi, distribusi, migrasi, backward compatibility |
| docs/OPERATIONS.md | Monitoring, recovery, wiki, integrations |
| docs/ADR.md | Keputusan teknis dan alternatif |
| DESIGN.md | Canonical product, interaction and accessibility design contract |
| docs/SOURCES.md | Evidence snapshot dan known unknowns |
| examples/ | Draft config, manifest dan acceptance examples (non-installable) |

## Status yang jujur
Coverage target = seluruh catalog yang ditemukan dan surface publik OMX pada baseline. Parity perilaku belum dibuktikan. Fitur yang inherently Codex-specific diganti equivalent behavior; legacy diberi migrasi, bukan menghidupkan ulang fitur retired. Tidak menyalin hidden API atau memakai token auth Codex. Plugin menggunakan Droid yang telah terautentikasi.
