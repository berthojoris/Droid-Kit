# Packaging, installation and release
All commands named omd are proposed until implemented. Build and test exact native plugin package, not just development directory. User requested documentation, no repo or npm has been published.

## Packaging
- Root plugins/droidkit contains .factory-plugin/plugin.json and sibling skills/, droids/, hooks/, output-styles/, mcp.json, runtime dist/. One catalog generates and verifies mirrors, version same in package/manifest; no hidden generated-only artifacts.
- Compile TS to JS; native hooks call node with documented plugin root and exec args (validate Windows). No requiring pnpm/ts-node on end-user machine. Package lock dependencies and license notices. Marketplace metadata verified against official Droid docs; name/version/paths match install artifact. NPM companion CLI optional, not claim scoped package available.
- Validate artifact allowlist: no .omd state, credentials, private config, .git logs, test secrets or uncompiled broken entrypoint. Test using clean fixture and installed package. Check npm pack dry-run listing, SHA-256, provenance where supported.
- Official Droid commands examples after repository/marketplace exists:
```sh
droid plugin marketplace add <authorized-source>
droid plugin install <plugin-name>@<marketplace-name> --scope project
droid plugin list --scope project
```
Do not run these placeholder commands. Use actual registered name; user scope alternative. Consult /plugins for enablement; verify exact installed version.
- Local development use .factory scoped skills/droids in isolated fixture first, then marketplace install smoke with artifact. Keep plugin normal names prefixed. Native settings and AGENTS ownership separate; scope ownership migration backed up.

## Migration, upgrade, rollback
Pin baseline OMX license/hash and actual dependency versions. If importing permitted code, preserve MIT copyright+permission notices and separate third-party license inventory; no misleading official branding. Do not copy source unnecessarily. Deprecated skill aliases map with explicit guidance. DroidKit state schema version migration backups, preserve immutable events, dry-run and atomic migration; refuse incompatible downgrade and provide backup restore instructions. Update check opt-in, no silent auto install; running workflows unaffected until safe stop. Uninstall only owned artifacts and managed region; state retained by default. User chooses data removal explicitly.

## Release workflow
1. Check clean source, version, changelog, documented compatibility and task/parity evidence; no unknown critical gaps.
2. Frozen install, lint, tsc, unit/contract/mock E2E, OS matrix, security scan, manifest verification.
3. Pack and clean-profile install; authorized real smoke; test cancel/resume/uninstall, signed hash. If live unavailable, mark experimental and do not label production-ready.
4. Review release notes, license and migration. Create local release candidate dry-run. Actual publish, tag/push or marketplace update requires owner approval and correct account authority. Never use token from repository file.
5. After explicit publication, verify exact npm registry/plugin version and installation, rollback plan. On failure, stop and report; don't delete prior package/release automatically.

## Version policy
0.x iterative experimental, beta only once native plugin and core state proven. v1.0 feature parity scoped to pinned reference; changes in upstream after snapshot create new parity tasks. Semantic versioning for CLI/config/storage; deprecated flags produce migration messages. Release notes distinguish native equivalent, optional disabled and unsupported features. No claimed exact behavior with proprietary internal APIs.
