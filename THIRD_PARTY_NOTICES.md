# Third-party notices

- ACBr and ACBrLib sources are obtained from the public SVN at the pinned revision. Projeto ACBr describes its code as LGPL. Preserve the notices and terms of each upstream file, including patches to ACBr sources under `patches/`. [Projeto ACBr sources](https://projetoacbr.com.br/fontes/)
- The Darwin patches also touch bundled Synapse sources. Those changes follow the terms and notices of the affected Synapse files.
- The build obtains Lazarus and Free Pascal from their upstream projects. They provide the compiler and units used during compilation.
- Windows OpenSSL, libxml2, auxiliary DLLs and the NFe schemas come from the pinned ACBr tree. The macOS package uses Homebrew OpenSSL and the system libxml2.

Before distributing binaries, reconcile every generated or bundled file with its notices and source obligations. Provide the corresponding sources and applied patches as required by those terms. The GitHub workflow keeps binary artifact transfer disabled until that review is recorded.
