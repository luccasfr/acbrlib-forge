# ACBrLib Forge

Builds the ACBrLib ConsoleMT libraries from a pinned revision of the public ACBr SVN. Includes a terminal interface for reviewing revisions and recording an SSH-signed approval backed by native test results. An independent project for [Projeto ACBr sources](https://projetoacbr.com.br/fontes/).

## Build

Install Git and Bun. On Linux and Windows, use Docker with a Linux engine. On macOS, install the Xcode command-line tools, then run `brew install fpc subversion openssl@3`. From a Git clone:

```sh
bun install --frozen-lockfile
bun run forge build
```

The CLI is also declared as `acbrlib-forge` in the package's bin entry. The default modules in `modules.json` are BAL, PosPrinter, NFe and AbecsPinpad. Builds use ConsoleMT, multithreading, cdecl and no GUI. The NFe module uses NOREPORT.

| Target | Build host | Library smoke test |
| --- | --- | --- |
| Linux x86_64 | Docker (Linux amd64) | In the container |
| Windows x86_64 | Docker cross-compiler (Linux amd64) | Windows x64 with Python x64 |
| macOS Apple Silicon | Native macOS | Native macOS |
| macOS Intel | Native macOS | Native macOS |

Windows x86 and Linux aarch64 are candidates. Each needs a complete build from a clean clone and a smoke test on its target before joining the matrix.

Set `ACBR_REV` to override the default SVN revision, `ACBR_MODULES` to select a space-separated list of ConsoleMT projects and `ACBR_TARGETS` to select compatible targets. Set `ACBR_OUT` for a custom destination. On macOS use `ACBR_DOCKER=1` for Linux and Windows cross-builds. The platform folders, NFe XSDs and JSON manifest land in `out/`. The manifest records SVN origin, forge commit, shared patch hash, toolchain metadata and SHA-256 for libraries, runtime dependencies and schemas.

On Windows, run the native smoke test with `python docker/smoke.py out windows-x86_64`. Linux requires OpenSSL 3 and libxml2 at runtime. On Windows the exported runtime DLLs go beside the libraries. The macOS build bundles OpenSSL 3 and uses the system libxml2.

## Review and approve a revision

```sh
bun run forge review
bun run forge review 48681
```

The first command opens the SVN browser and shows changes affecting the selected modules. The second builds a candidate in `out-candidate/`. Candidate builds leave the default output and the approved lock in place.

1. Configure Git for SSH signing in this clone. Register the public key and identity in `approvers` with the Git `allowed_signers` format, such as `maintainer@example.org namespaces="git" ssh-ed25519 AAAA…`. The first registration signs itself. Subsequent changes require the signature of a previously authorized key.
2. Run **Validate ACBrLib** manually against the candidate commit, giving the SVN revision. Review results from the four native targets and note the run ID.
3. In the terminal UI, select the revision and supply the run ID. The CLI equivalent is `bun run forge approve 48681 --run <run-id> --notes "review notes"`. The command writes the lock and report and creates a signed commit. Reapproval and rollback use the same steps with the revision to approve.
4. Run `bun run forge verify` on a clone with full Git history. Use `bun run forge verify --output out` to verify generated files from the current commit as well.

The initial SVN pin is r48681. The public lock starts without a maintainer approval. The workflow records only evidence by default. Windows native CI needs the Docker output transferred between runners, so set `ACBRLIB_DISTRIBUTION_REVIEWED=true` in the GitHub repository after reviewing redistribution terms.

## Credits and licensing

Initial build and approval tooling by Lucas Ferreira. Third-party components and patches retain the terms described in [Third-party notices](THIRD_PARTY_NOTICES.md). The proposed license for the original tooling is MIT, pending confirmation before public distribution.
