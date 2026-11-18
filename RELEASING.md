# Preparar um release da ACBrLib Forge

O workflow **Prepare release** roda em uma tag `vX.Y.Z`, recompila a revisão aprovada nos quatro alvos e cria um rascunho em GitHub Releases. O mantenedor publica o rascunho depois de revisar os arquivos e as notas.

## 1. Preparar a distribuição

- Confira os termos dos binários, dependências, schemas e patches em [avisos de terceiros](THIRD_PARTY_NOTICES.md). Registre a revisão da distribuição e disponibilize os fontes correspondentes, incluindo as alterações e os avisos exigidos pelos componentes incluídos.
- Nas variáveis do repositório em **Settings → Secrets and variables → Actions**, defina `ACBRLIB_DISTRIBUTION_REVIEWED=true` e `ACBRLIB_CORRESPONDING_SOURCE_URL` com um endereço HTTPS público. O endereço deve apontar para os fontes da revisão em teste ou para um índice que os identifique. A URL acompanha tanto o artefato de teste do Windows quanto os pacotes de release.
- Use o GitHub CLI autenticado na conta que mantém o repositório. Configure a assinatura SSH do Git e registre a chave pública em `approvers` no formato `allowed_signers`. O primeiro cadastro é assinado pela própria chave. Alterações posteriores exigem assinatura de um aprovador anterior.

## 2. Aprovar a revisão

1. Atualize a versão de `package.json` e confirme a receita que será publicada antes de validar. No GitHub Actions, execute manualmente **Validate ACBrLib** nesse commit, passando a revisão do SVN.
2. Confira os resultados de Linux x64, Windows x64, macOS Apple Silicon e macOS Intel. Anote o ID da execução.
3. No clone com histórico Git completo, execute os comandos abaixo. A interface `bun run forge review` também permite selecionar a revisão e informar o ID.

```sh
bun run forge approve 48681 --run <id-da-execucao>
bun run forge verify
```

O Forge compara a revisão, a receita, os patches e o commit de origem da evidência antes de assinar o lock e o relatório. Para reaprovar ou voltar, execute o mesmo fluxo com a revisão nas evidências novas. Alterações na receita após a validação exigem uma nova execução.

## 3. Publicar a tag e revisar o rascunho

Envie o commit de aprovação à branch `main`. Crie a tag no commit aprovado, com a mesma versão de `package.json`:

```sh
git tag -a v0.1.0 -m "ACBrLib Forge v0.1.0"
git push origin v0.1.0
```

O workflow confere a tag, a assinatura e as condições de distribuição antes da matriz. Ele gera quatro arquivos `.tar.gz`, um `SHA256SUMS` e atestações de procedência. Os pacotes contêm bibliotecas, dependências, schemas, manifesto e os avisos de distribuição. Os logs de compilação ficam fora dos pacotes.

Em **Releases**, confira os quatro arquivos, o `SHA256SUMS` e as notas antes de publicar o rascunho. Se o envio falhar depois de criar o rascunho, inspecione os assets existentes antes de repetir o envio. O workflow preserva releases existentes.

Para verificar a procedência de um arquivo já publicado:

```sh
gh attestation verify <arquivo.tar.gz> --repo luccasfr/acbrlib-forge
```

## Validação entre releases

PRs e atualizações em `main` executam typecheck e testes. A matriz de compilação roda no disparo manual da validação e na preparação de release. Antes da revisão de redistribuição, a validação pode compilar os binários, mas só disponibiliza as evidências que podem ser geradas sem transferir binários entre runners.
