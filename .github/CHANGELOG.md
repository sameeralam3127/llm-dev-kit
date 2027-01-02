# Changelog

Every release of LLM Dev Kit, newest first. Versions follow
[Semantic Versioning](https://semver.org): `fix:` commits make a patch
release, `feat:` a minor one, and a breaking change a major one. Entries are
written by [release-please](https://github.com/googleapis/release-please) from
the [Conventional Commits](https://www.conventionalcommits.org) on `main`.

## [1.6.0](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.5.0...v1.6.0) (2027-01-02)


### Features

* **admin:** modernize admin dashboard shell, overview, and modules ([#268](https://github.com/sameeralam3127/llm-dev-kit/issues/268)) ([b9d9a63](https://github.com/sameeralam3127/llm-dev-kit/commit/b9d9a63210502767695add668e6925a0ebbac39e))
* **core-api:** add workspace membership management API ([#72](https://github.com/sameeralam3127/llm-dev-kit/issues/72)) ([#280](https://github.com/sameeralam3127/llm-dev-kit/issues/280)) ([019caf9](https://github.com/sameeralam3127/llm-dev-kit/commit/019caf9a3684e58dd57b1520bfb582e47b1f8dc5))


### Bug fixes

* **deps:** bump the base-images group across 2 directories with 2 updates ([#269](https://github.com/sameeralam3127/llm-dev-kit/issues/269)) ([a0741f7](https://github.com/sameeralam3127/llm-dev-kit/commit/a0741f75251db3935f851e3c28554c842b06a6f8))
* **deps:** bump the web-minor-and-patch group in /web with 3 updates ([#271](https://github.com/sameeralam3127/llm-dev-kit/issues/271)) ([129a202](https://github.com/sameeralam3127/llm-dev-kit/commit/129a2021b0a427414d1b346bbaa55d74152198f7))
* **deps:** update litellm requirement in /services/plugins/litellm ([#275](https://github.com/sameeralam3127/llm-dev-kit/issues/275)) ([1157a8a](https://github.com/sameeralam3127/llm-dev-kit/commit/1157a8a7b07f5be4bbc2eeeea301be5f41d41a52))
* **deps:** update mcp requirement from &lt;2 to &lt;3 ([#272](https://github.com/sameeralam3127/llm-dev-kit/issues/272)) ([fd63259](https://github.com/sameeralam3127/llm-dev-kit/commit/fd632595aef1082ae06c230cebc377bf7b81bf86))
* **deps:** update mcp requirement from &lt;2 to &lt;3 in /services ([#273](https://github.com/sameeralam3127/llm-dev-kit/issues/273)) ([9334d59](https://github.com/sameeralam3127/llm-dev-kit/commit/9334d59df57d83ad7f198989c6133a12111c5119))
* **deps:** update mcp requirement from &lt;2 to &lt;3 in /services/mcp_service ([#274](https://github.com/sameeralam3127/llm-dev-kit/issues/274)) ([0881a24](https://github.com/sameeralam3127/llm-dev-kit/commit/0881a240ec68db7377f122a146267c7c7e65c134))
* **security:** address OWASP A03 injection hardening gaps ([#221](https://github.com/sameeralam3127/llm-dev-kit/issues/221)) ([#278](https://github.com/sameeralam3127/llm-dev-kit/issues/278)) ([bab5706](https://github.com/sameeralam3127/llm-dev-kit/commit/bab5706db1f5e246cc0ed88d0698244caeb44202))
* **security:** resolve all 7 CodeQL and 2 Dependabot alerts ([#279](https://github.com/sameeralam3127/llm-dev-kit/issues/279)) ([3d383ea](https://github.com/sameeralam3127/llm-dev-kit/commit/3d383eae557b3405b9b753f91cb65db572f35bd0))
* **security:** restrict web URL env schemes and disable server-side redirects ([#228](https://github.com/sameeralam3127/llm-dev-kit/issues/228)) ([#282](https://github.com/sameeralam3127/llm-dev-kit/issues/282)) ([2c1fed1](https://github.com/sameeralam3127/llm-dev-kit/commit/2c1fed1277af33652e4912b89181b4336a22fdaf))
* **security:** validate OIDC discovery jwks_uri origin and disable redirects ([#228](https://github.com/sameeralam3127/llm-dev-kit/issues/228)) ([#281](https://github.com/sameeralam3127/llm-dev-kit/issues/281)) ([a5f9b1b](https://github.com/sameeralam3127/llm-dev-kit/commit/a5f9b1b08ca696645dbbeaff5e9ab8f73ac2ceb3))
* **web:** re-derive auto-generated chat title when editing first question ([#70](https://github.com/sameeralam3127/llm-dev-kit/issues/70)) ([#277](https://github.com/sameeralam3127/llm-dev-kit/issues/277)) ([3a052dc](https://github.com/sameeralam3127/llm-dev-kit/commit/3a052dca321c6f5c26e0f39f34c8be5577dc4920))

## [1.5.0](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.4.0...v1.5.0) (2026-12-27)


### Features

* add cloud egress overlay, deploy/compose.yml, and lite restore-after-wipe CI ([#13](https://github.com/sameeralam3127/llm-dev-kit/issues/13)) ([#248](https://github.com/sameeralam3127/llm-dev-kit/issues/248)) ([1129f9d](https://github.com/sameeralam3127/llm-dev-kit/commit/1129f9dd3df503a940127ea176e23d24402c300d))
* **dist:** multi-arch publishing, image size budgets, and single-file install ([#264](https://github.com/sameeralam3127/llm-dev-kit/issues/264)) ([e4a4fd8](https://github.com/sameeralam3127/llm-dev-kit/commit/e4a4fd888321ca0ec358a3aa7a63b842ea939251))
* harden sovereign mode, backups, egress checks, and privacy docs ([#13](https://github.com/sameeralam3127/llm-dev-kit/issues/13)) ([#246](https://github.com/sameeralam3127/llm-dev-kit/issues/246)) ([0177b68](https://github.com/sameeralam3127/llm-dev-kit/commit/0177b682a80f70a1ef30e94484afb41a7c02f875))
* **k8s:** add Helm chart for v3 stack, kind smoke test, and docs ([#41](https://github.com/sameeralam3127/llm-dev-kit/issues/41)) ([#267](https://github.com/sameeralam3127/llm-dev-kit/issues/267)) ([04f2817](https://github.com/sameeralam3127/llm-dev-kit/commit/04f28172d08d77724dbe95764cdde4bcec22e34a))
* **loader:** add text and Markdown document loader plugin ([#29](https://github.com/sameeralam3127/llm-dev-kit/issues/29)) ([#254](https://github.com/sameeralam3127/llm-dev-kit/issues/254)) ([4627b8a](https://github.com/sameeralam3127/llm-dev-kit/commit/4627b8a0d4e592f761a84117855b112fdafd6684))
* per-user workspaces, chunker selection, chunk preview, SSE progress, and recall tests ([#15](https://github.com/sameeralam3127/llm-dev-kit/issues/15)) ([#253](https://github.com/sameeralam3127/llm-dev-kit/issues/253)) ([aa4fed5](https://github.com/sameeralam3127/llm-dev-kit/commit/aa4fed574b12c20d209ef8a4cb9f1613465d81e7))
* sync v3 UI modernization, plugin controls, and signed marketplace ([#18](https://github.com/sameeralam3127/llm-dev-kit/issues/18)) to main ([#263](https://github.com/sameeralam3127/llm-dev-kit/issues/263)) ([15debdb](https://github.com/sameeralam3127/llm-dev-kit/commit/15debdb673552402ca2a6cd43376bfba266dbc97))
* **web:** configurable instance branding with Admin -&gt; Branding UI ([#39](https://github.com/sameeralam3127/llm-dev-kit/issues/39)) ([#266](https://github.com/sameeralam3127/llm-dev-kit/issues/266)) ([89b752e](https://github.com/sameeralam3127/llm-dev-kit/commit/89b752ea9849d635d9ed8774cbb267615b63f193))


### Bug fixes

* **deps:** bump the web-minor-and-patch group in /web with 30 updates ([#250](https://github.com/sameeralam3127/llm-dev-kit/issues/250)) ([63d7dcd](https://github.com/sameeralam3127/llm-dev-kit/commit/63d7dcd7e10bba1bc77f17109d04f6473e9efd04))
* **deps:** update litellm requirement in /services/plugins/litellm ([#251](https://github.com/sameeralam3127/llm-dev-kit/issues/251)) ([be6db82](https://github.com/sameeralam3127/llm-dev-kit/commit/be6db82ca44c60f7764509e873d9b0bcd82e844a))
* **security:** resolve 13 open CodeQL code-scanning alerts ([#245](https://github.com/sameeralam3127/llm-dev-kit/issues/245)) ([#252](https://github.com/sameeralam3127/llm-dev-kit/issues/252)) ([a1456fb](https://github.com/sameeralam3127/llm-dev-kit/commit/a1456fbb264245f943ea6ad098ec9a3b6c193951))


### Documentation

* remove obsolete markdown docs and rewrite README without issue tracking ([#265](https://github.com/sameeralam3127/llm-dev-kit/issues/265)) ([ebda7f5](https://github.com/sameeralam3127/llm-dev-kit/commit/ebda7f5b693c1195eebd492e43e6bd40dbfc835f))

## [1.4.0](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.3.0...v1.4.0) (2026-12-16)


### Features

* distributed rate limits, full OTel, prompt redaction, and document audit ([#243](https://github.com/sameeralam3127/llm-dev-kit/issues/243)) ([639d20a](https://github.com/sameeralam3127/llm-dev-kit/commit/639d20a39c02b27f8e617181185e58f3f21fcd8f))


### Bug fixes

* **deps:** bump node in /web in the base-images group across 1 directory ([#232](https://github.com/sameeralam3127/llm-dev-kit/issues/232)) ([e3dfd69](https://github.com/sameeralam3127/llm-dev-kit/commit/e3dfd69ec6f58e9dd8d5f841b6824c26334bba19))
* **deps:** bump the web-minor-and-patch group in /web with 20 updates ([#234](https://github.com/sameeralam3127/llm-dev-kit/issues/234)) ([916868a](https://github.com/sameeralam3127/llm-dev-kit/commit/916868a584fe786a4a4e9888447bb750aa745b15))
* **deps:** update opentelemetry-api requirement ([#236](https://github.com/sameeralam3127/llm-dev-kit/issues/236)) ([26edacf](https://github.com/sameeralam3127/llm-dev-kit/commit/26edacfc4a5b5584c271785c6ed0cec42aeefdc9))
* **deps:** update opentelemetry-api requirement in /services ([#237](https://github.com/sameeralam3127/llm-dev-kit/issues/237)) ([a628e3d](https://github.com/sameeralam3127/llm-dev-kit/commit/a628e3da94edc810c1017447958ecb3ec9a611dd))
* **deps:** update opentelemetry-api requirement in /services/core ([#238](https://github.com/sameeralam3127/llm-dev-kit/issues/238)) ([bd743df](https://github.com/sameeralam3127/llm-dev-kit/commit/bd743df2a2b819900e28a2d1b86939d0cb95f628))
* **deps:** update opentelemetry-api requirement in /services/core_api ([#240](https://github.com/sameeralam3127/llm-dev-kit/issues/240)) ([892469a](https://github.com/sameeralam3127/llm-dev-kit/commit/892469ab6c2b87933e13da354c796638f4d6d4da))
* **deps:** update opentelemetry-exporter-otlp-proto-grpc requirement ([#235](https://github.com/sameeralam3127/llm-dev-kit/issues/235)) ([90d1c9c](https://github.com/sameeralam3127/llm-dev-kit/commit/90d1c9c4e60dff7784c7b8ae8e6ce422dedd3a3d))

## [1.3.0](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.2.0...v1.3.0) (2026-12-13)


### Features

* **ingestion:** add a recursive, sentence-aware chunker plugin ([#202](https://github.com/sameeralam3127/llm-dev-kit/issues/202)) ([9f7d770](https://github.com/sameeralam3127/llm-dev-kit/commit/9f7d7705252652ec97f20930d0d89ef5f0a0ab6e))
* integrate v3 Milestone 1 (secure core) ([#231](https://github.com/sameeralam3127/llm-dev-kit/issues/231)) ([357bc8f](https://github.com/sameeralam3127/llm-dev-kit/commit/357bc8fa515da39a06fa20ee5a89649012aef742))
* **loader:** add DOCX document loader ([#207](https://github.com/sameeralam3127/llm-dev-kit/issues/207)) ([3724d1b](https://github.com/sameeralam3127/llm-dev-kit/commit/3724d1bf424b091b0ede4252439a965ebe54c48c))
* rotate container logs and add opt-in retention for chats, share links and API keys ([#209](https://github.com/sameeralam3127/llm-dev-kit/issues/209)) ([33228b4](https://github.com/sameeralam3127/llm-dev-kit/commit/33228b45121b60e9d19bf6d963117d7e0631dfeb))
* **web:** apply schema changes with committed Prisma migrations, once, before web starts ([#210](https://github.com/sameeralam3127/llm-dev-kit/issues/210)) ([d96a171](https://github.com/sameeralam3127/llm-dev-kit/commit/d96a17174297178719b8ab94994e64844188af61))


### Bug fixes

* **deps:** bump python ([#211](https://github.com/sameeralam3127/llm-dev-kit/issues/211)) ([66aebf1](https://github.com/sameeralam3127/llm-dev-kit/commit/66aebf18fd56612a05e0b7e3059d9e089e50f932))
* **deps:** bump the web-minor-and-patch group in /web with 4 updates ([#213](https://github.com/sameeralam3127/llm-dev-kit/issues/213)) ([81c26bf](https://github.com/sameeralam3127/llm-dev-kit/commit/81c26bf3cea219c5241ee41cfa4685da04552573))
* **deps:** update litellm requirement in /services/plugins/litellm ([#216](https://github.com/sameeralam3127/llm-dev-kit/issues/216)) ([d29878c](https://github.com/sameeralam3127/llm-dev-kit/commit/d29878c7c130628e41c5e0acf5b55364c17946c9))
* **web:** refuse a placeholder AUTH_SECRET, and check it before the server starts ([#215](https://github.com/sameeralam3127/llm-dev-kit/issues/215)) ([e7afb07](https://github.com/sameeralam3127/llm-dev-kit/commit/e7afb07e3497d7434c5c7f77ee4df5afc29b017b))


### Documentation

* **readme:** bring the project status up to 1.2.0, 1.3.0 and the v3 branch ([#218](https://github.com/sameeralam3127/llm-dev-kit/issues/218)) ([003aefe](https://github.com/sameeralam3127/llm-dev-kit/commit/003aefe4afe5868d6c5dc15d71eb11581b6eb489))

## [1.2.0](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.1.1...v1.2.0) (2026-12-05)


### Features

* make backup and make restore, and persist Chroma's index in its volume ([#194](https://github.com/sameeralam3127/llm-dev-kit/issues/194)) ([73b86d9](https://github.com/sameeralam3127/llm-dev-kit/commit/73b86d9cb939b958e8843a0a295e5dde4010add8))
* make quickstart, one command from a fresh clone to a timed, cited answer ([#196](https://github.com/sameeralam3127/llm-dev-kit/issues/196)) ([0d444a8](https://github.com/sameeralam3127/llm-dev-kit/commit/0d444a8c6332a163b7bf840ac0c6753792cd5fae))
* **web:** use the bracketed-spark logo for the favicon and brand mark ([#183](https://github.com/sameeralam3127/llm-dev-kit/issues/183)) ([#184](https://github.com/sameeralam3127/llm-dev-kit/issues/184)) ([2bc9854](https://github.com/sameeralam3127/llm-dev-kit/commit/2bc98544fa1506071115a444e32226c26029de44))


### Bug fixes

* **deps:** bump cross-spawn to 7.1.2 in the web lockfile ([#200](https://github.com/sameeralam3127/llm-dev-kit/issues/200)) ([58a72ab](https://github.com/sameeralam3127/llm-dev-kit/commit/58a72abc2ecb93c968d572811b7d1d1d60e4e3b5))
* **deps:** bump node from `e9f565d` to `be979e5` in /web in the base-images group across 1 directory ([#187](https://github.com/sameeralam3127/llm-dev-kit/issues/187)) ([1ebd468](https://github.com/sameeralam3127/llm-dev-kit/commit/1ebd468e9e3720436662c2aa1289b4dbbfa10428))
* **deps:** bump the web-minor-and-patch group in /web with 5 updates ([#189](https://github.com/sameeralam3127/llm-dev-kit/issues/189)) ([fe38cd3](https://github.com/sameeralam3127/llm-dev-kit/commit/fe38cd3368fb4711e08a6cdf0c8f300edffe5954))
* **deps:** update litellm requirement from &lt;1.111.0,&gt;=1.106.3 to &gt;=1.106.3,&lt;1.112.0 in /services/plugins/litellm ([#190](https://github.com/sameeralam3127/llm-dev-kit/issues/190)) ([37ac633](https://github.com/sameeralam3127/llm-dev-kit/commit/37ac6339bc9cfc6f44210bc51348f0ec6d88f5f6))
* **gateway:** fail over quickly when a rag-service replica dies ([#179](https://github.com/sameeralam3127/llm-dev-kit/issues/179)) ([e778483](https://github.com/sameeralam3127/llm-dev-kit/commit/e778483691cc0cbd5f01ad48df18857fe7b7c58d))


### Documentation

* explain the RAG pipeline from upload to answer ([#191](https://github.com/sameeralam3127/llm-dev-kit/issues/191)) ([b8d7b59](https://github.com/sameeralam3127/llm-dev-kit/commit/b8d7b594a00021d6571045a211e3799596471354))
* list v1.1.0 and v1.1.1 in the README's project status ([#174](https://github.com/sameeralam3127/llm-dev-kit/issues/174)) ([77d92c2](https://github.com/sameeralam3127/llm-dev-kit/commit/77d92c2c4a2c497a3a3e7519d915dc50db18e943))
* retake the README screenshots with the new logo ([#186](https://github.com/sameeralam3127/llm-dev-kit/issues/186)) ([243b24c](https://github.com/sameeralam3127/llm-dev-kit/commit/243b24c117662feeb4b6eb370a134ce4c95ce9e4))
* say the RAG cache key includes the conversation history ([#199](https://github.com/sameeralam3127/llm-dev-kit/issues/199)) ([7805ba4](https://github.com/sameeralam3127/llm-dev-kit/commit/7805ba4fd01ee5456f96125a4a10ade0d1f019c4))

## [1.1.1](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.1.0...v1.1.1) (2026-11-28)


### Bug fixes

* **deps:** bump minimatch and typescript-eslint in /web ([#164](https://github.com/sameeralam3127/llm-dev-kit/issues/164)) ([3008305](https://github.com/sameeralam3127/llm-dev-kit/commit/3008305bdaac6914daa310165eb88d62220b84ea))
* **deps:** bump the web-minor-and-patch group in /web with 2 updates ([#162](https://github.com/sameeralam3127/llm-dev-kit/issues/162)) ([7e854e1](https://github.com/sameeralam3127/llm-dev-kit/commit/7e854e113c67a26286d45342f6813322cf12e0ff))
* **rag:** embed documents in bounded batches, and cap /embed ([#167](https://github.com/sameeralam3127/llm-dev-kit/issues/167)) ([ea7ee8a](https://github.com/sameeralam3127/llm-dev-kit/commit/ea7ee8ac05eaa0b88047454a460ef7758043cfa6))
* **rag:** run /v1 through the shared RAG pipeline and its answer cache ([#166](https://github.com/sameeralam3127/llm-dev-kit/issues/166)) ([5030c4c](https://github.com/sameeralam3127/llm-dev-kit/commit/5030c4c05f56eacc03a034b78236c0bc8f584ee3))
* single-flight the JWKS refresh, API key exchange and Chroma client creation ([#165](https://github.com/sameeralam3127/llm-dev-kit/issues/165)) ([7181d07](https://github.com/sameeralam3127/llm-dev-kit/commit/7181d07160eb127dd81e2e07997b903bc034efa7))
* **web:** build a standalone image instead of copying all of node_modules ([#169](https://github.com/sameeralam3127/llm-dev-kit/issues/169)) ([57ad119](https://github.com/sameeralam3127/llm-dev-kit/commit/57ad1194cd3cb738c382f3d1270b2f13c22dd6a6))

## [1.1.0](https://github.com/sameeralam3127/llm-dev-kit/compare/v1.0.0...v1.1.0) (2026-11-22)


### Features

* **auth:** make the first admin need a one-time setup code ([#106](https://github.com/sameeralam3127/llm-dev-kit/issues/106)) ([1fcade8](https://github.com/sameeralam3127/llm-dev-kit/commit/1fcade842fc83d83d86cce577bf7b50916476205))
* merge v3 secure core groundwork ([347a39c](https://github.com/sameeralam3127/llm-dev-kit/commit/347a39cd09d3b3cb4559e4c53f8fe0e0b43c4aab))


### Bug fixes

* **auth:** ALLOW_REGISTRATION=false also stops GitHub and SSO sign-ups ([2d8ec50](https://github.com/sameeralam3127/llm-dev-kit/commit/2d8ec501396d64b152a02b70417082a7a9649aab))
* **auth:** ALLOW_REGISTRATION=false also stops GitHub and SSO sign-ups ([6df70b1](https://github.com/sameeralam3127/llm-dev-kit/commit/6df70b11a093096e54ba7cffe836c7beaa1fb87b))
* **auth:** prevent open redirect via backslash in callbackUrl (issue [#57](https://github.com/sameeralam3127/llm-dev-kit/issues/57)) ([340ed82](https://github.com/sameeralam3127/llm-dev-kit/commit/340ed82de5f6649d44d60b2e0269595c1ad65ef7))
* **auth:** rate limit password sign-in before bcrypt runs ([0fc1b13](https://github.com/sameeralam3127/llm-dev-kit/commit/0fc1b13b8132ad6d0c802b36e477c4b009a03d5f))
* **auth:** rate limit password sign-in before bcrypt runs ([0bff687](https://github.com/sameeralam3127/llm-dev-kit/commit/0bff687cb730f3ac6eb038486fc874d90e5df689))
* **auth:** refuse ALLOW_LEGACY_ANONYMOUS unless the gateway is loopback ([#107](https://github.com/sameeralam3127/llm-dev-kit/issues/107)) ([cc9a7d6](https://github.com/sameeralam3127/llm-dev-kit/commit/cc9a7d6f552576e7bc43f50c84581ce5a3629ba6))
* **chat:** stop simultaneous sends to one chat failing or sharing positions ([#115](https://github.com/sameeralam3127/llm-dev-kit/issues/115)) ([deb27cd](https://github.com/sameeralam3127/llm-dev-kit/commit/deb27cde4921312704ebdbc0a0828de128bbe3ca))
* **deps:** bump the web-minor-and-patch group in /web with 30 updates ([#118](https://github.com/sameeralam3127/llm-dev-kit/issues/118)) ([c1be56d](https://github.com/sameeralam3127/llm-dev-kit/commit/c1be56d0ce08fb0a0d1c5a1150da2598e79c669b))
* **deps:** bump the web-minor-and-patch group in /web with 9 updates ([#148](https://github.com/sameeralam3127/llm-dev-kit/issues/148)) ([d69f69b](https://github.com/sameeralam3127/llm-dev-kit/commit/d69f69b197c661542a8eadaad2b38b36eaa0ff85))
* **deps:** raise floors for five Python packages with published advisories ([9fd0451](https://github.com/sameeralam3127/llm-dev-kit/commit/9fd04516f8840d94f71004a60979b8f3af0e99c3))
* **deps:** raise floors for five Python packages with published advisories ([7e45a44](https://github.com/sameeralam3127/llm-dev-kit/commit/7e45a449d5fc0b74d14eed20c22c3cdfe1bca5a2))
* **deps:** update litellm requirement from &lt;1.107.0,&gt;=1.106.3 to &gt;=1.106.3,&lt;1.111.0 in /services/plugins/litellm ([dbe718b](https://github.com/sameeralam3127/llm-dev-kit/commit/dbe718b877dd5aa7ba96b6c18af32be4b50fc3d7))
* **deps:** update litellm requirement in /services/plugins/litellm ([d745c24](https://github.com/sameeralam3127/llm-dev-kit/commit/d745c24d62405daffe14df74770a11043713d5c3))
* **dev:** default OLLAMA_HOST to host.docker.internal; down removes orphans ([e04b6c0](https://github.com/sameeralam3127/llm-dev-kit/commit/e04b6c013b0fb21e357cdc50e7c9929e6aa91a4c)), closes [#7](https://github.com/sameeralam3127/llm-dev-kit/issues/7)
* **dev:** default OLLAMA_HOST to host.docker.internal; make down removes orphans ([96f3b03](https://github.com/sameeralam3127/llm-dev-kit/commit/96f3b03a43066d10c143b80e182fd0ce4d80651d))
* **gateway:** real status codes for web API routes, and send the client address to web ([79160fa](https://github.com/sameeralam3127/llm-dev-kit/commit/79160fa1db190ead9c47920f32400949449acc84))
* **gateway:** return real 502/503/504 for the web app's API routes ([17d64a6](https://github.com/sameeralam3127/llm-dev-kit/commit/17d64a61173ecc74d1fa34ba6da0e5039d444ca9))
* **gateway:** send the client's address to web and Keycloak ([f6da3e0](https://github.com/sameeralam3127/llm-dev-kit/commit/f6da3e06ef59e089a4df4b53f107c2f61860e155))
* **identity:** rate limit only invalid keys at the token exchange ([#108](https://github.com/sameeralam3127/llm-dev-kit/issues/108)) ([71d7393](https://github.com/sameeralam3127/llm-dev-kit/commit/71d739319a0aff8464c2d1da799d54c49c694773))
* **ingest:** limit PDF pages, text and parse time, and cap chunks ([#112](https://github.com/sameeralam3127/llm-dev-kit/issues/112)) ([7c32828](https://github.com/sameeralam3127/llm-dev-kit/commit/7c32828ab292b960e6a7ba8755e2563bbfb76ea1))
* keep LiteLLM model map local by default ([220dead](https://github.com/sameeralam3127/llm-dev-kit/commit/220dead49c261068fefdccc802020878f34dfd9b))
* **llm:** accept only bounded temperature and max_tokens on /generate ([#109](https://github.com/sameeralam3127/llm-dev-kit/issues/109)) ([8b3fd32](https://github.com/sameeralam3127/llm-dev-kit/commit/8b3fd32a3f421a1205573fe678570a1a4a1dc84e))
* **rag:** report failed /v1 streams as errors, never as finished answers ([#113](https://github.com/sameeralam3127/llm-dev-kit/issues/113)) ([5044d80](https://github.com/sameeralam3127/llm-dev-kit/commit/5044d80aafc95851a1b689e1959acaf9cb04cf07))
* **rag:** tie the answer cache to the document set and surface retrieval failures ([9572969](https://github.com/sameeralam3127/llm-dev-kit/commit/95729696f0333a7ae2604314d451ce5b3a3be953))
* **rag:** tie the answer cache to the document set and surface retrieval failures ([f03e263](https://github.com/sameeralam3127/llm-dev-kit/commit/f03e263d37ea9fdf99cdd10c39bd8475afa187d7))
* **security:** resolve actionable CodeQL alerts ([#154](https://github.com/sameeralam3127/llm-dev-kit/issues/154)) ([7c94e89](https://github.com/sameeralam3127/llm-dev-kit/commit/7c94e892d3c97ddc1554c45828c79a92693cff80))
* **web:** add a nonce-based CSP and cross-origin isolation headers ([#110](https://github.com/sameeralam3127/llm-dev-kit/issues/110)) ([18b48a3](https://github.com/sameeralam3127/llm-dev-kit/commit/18b48a31db6a80c4776ae9f54610c041ea32d729))
* **web:** upgrade vulnerable frontend dependencies ([8fd3d2d](https://github.com/sameeralam3127/llm-dev-kit/commit/8fd3d2d6b1133fd3407df4ba8da780e0d14582e9))


### Performance

* **compose:** show the app in 3 s instead of 16 s on startup ([c449954](https://github.com/sameeralam3127/llm-dev-kit/commit/c44995448cd0009dc8b3197810ed1019dc6daf1e))
* **compose:** show the app in 3 s instead of 16 s on startup ([07f91f9](https://github.com/sameeralam3127/llm-dev-kit/commit/07f91f9031c7dd927e1ef377c3ef8d428442a973))


### Documentation

* add a contributing guide for newcomers ([272fd05](https://github.com/sameeralam3127/llm-dev-kit/commit/272fd057ccef76baaca829c60c3c8ae7ca5c3c82))
* add a security policy and code of conduct ([#111](https://github.com/sameeralam3127/llm-dev-kit/issues/111)) ([c9d882d](https://github.com/sameeralam3127/llm-dev-kit/commit/c9d882dabe05e20e8ff9ac159e99c5e8d9482fb1))
* bring the README and roadmap up to date, with admin console screenshots ([27d78b3](https://github.com/sameeralam3127/llm-dev-kit/commit/27d78b355a7a060cecb1aa1a483486d7f241b54b))
* clarify architecture and contribution roadmap ([972689f](https://github.com/sameeralam3127/llm-dev-kit/commit/972689fc9d1d282c1b86a535814493b0701352c4))
* let the commits pick every version (strict semver) ([6cc8491](https://github.com/sameeralam3127/llm-dev-kit/commit/6cc8491b9daaad72fc53073fe903e71681f025ab))
* let the commits pick every version (strict semver) ([57b4ca7](https://github.com/sameeralam3127/llm-dev-kit/commit/57b4ca7da1eecf94a30b8e9038d6b32087a67793))
* link the reranking row to its issue ([4019e65](https://github.com/sameeralam3127/llm-dev-kit/commit/4019e653d4eae050951431441efc6a76ebb01713))
* **readme:** add the v1 and v3 architecture diagrams as images ([fa69628](https://github.com/sameeralam3127/llm-dev-kit/commit/fa69628fe57828e55223291f2443d5fb58e2f8bd))
* **readme:** add the v1 and v3 architecture diagrams as images ([a33c605](https://github.com/sameeralam3127/llm-dev-kit/commit/a33c605edf53ac5f244b33da7f08789fbfc94bb2))
* **readme:** show where state lives and where the architecture is heading ([4548db0](https://github.com/sameeralam3127/llm-dev-kit/commit/4548db048d06fde97f6136f80d3259a2ecebbe3a))
* **readme:** show where state lives and where the architecture is heading ([93a727d](https://github.com/sameeralam3127/llm-dev-kit/commit/93a727d9ab65e9b489d8362edc0cb5580ca15d5f))
* record the review's verified findings in the architecture and roadmap ([338a2d6](https://github.com/sameeralam3127/llm-dev-kit/commit/338a2d6567bf4e048208041cd66dc279398daa4c))
* record the review's verified findings in the architecture and roadmap ([c7e1f5f](https://github.com/sameeralam3127/llm-dev-kit/commit/c7e1f5f0ff039c08eecc2e684cd94aa4b902f3da))
* remove issue references from the README; treat [#35](https://github.com/sameeralam3127/llm-dev-kit/issues/35), [#36](https://github.com/sameeralam3127/llm-dev-kit/issues/36), [#37](https://github.com/sameeralam3127/llm-dev-kit/issues/37) as v1 fixes ([d93f557](https://github.com/sameeralam3127/llm-dev-kit/commit/d93f557aa9a192b57073732c4af8690b210a32b5))
* remove issue references from the README; treat [#35](https://github.com/sameeralam3127/llm-dev-kit/issues/35), [#36](https://github.com/sameeralam3127/llm-dev-kit/issues/36), [#37](https://github.com/sameeralam3127/llm-dev-kit/issues/37) as v1 fixes ([954a405](https://github.com/sameeralam3127/llm-dev-kit/commit/954a405d3fb52ba64bcfcc265a85b00fa0cefec2))
* say the cache and retrieval limit is fixed, not "fixed in this change" ([e526432](https://github.com/sameeralam3127/llm-dev-kit/commit/e5264324afff85d4ec12ffd89dfe6b59df6b8fe3))
* sharpen the README and make the repo inviting for contributors ([2c2f6ec](https://github.com/sameeralam3127/llm-dev-kit/commit/2c2f6ecbee4f7cd08f1d46776cb6a18dde656ba5))
* sharpen the README's pitch and invite contributors ([5f800c0](https://github.com/sameeralam3127/llm-dev-kit/commit/5f800c0c990b835be412189161c7cd4df3619fcc))
* streamline contributor issue map ([991d321](https://github.com/sameeralam3127/llm-dev-kit/commit/991d3213ed4c8fcd8afaf1cf2477a29f1cc8e884))
* tidy the repository root and bring the README up to date for 1.1.0 ([#153](https://github.com/sameeralam3127/llm-dev-kit/issues/153)) ([3753e27](https://github.com/sameeralam3127/llm-dev-kit/commit/3753e278174df1a0e0b8b0535b3d2c2b4394b712))

## [1.0.0](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.0.0) (2026-10-25)

The first release: chat grounded in your PDFs, accounts, roles, API keys,
single sign-on, the admin console, an OpenAI-compatible `/v1` and an MCP
server. The v3 secure core (`core_api`, `ingest_worker`, `model_gateway`) is in
the repository but not yet started by Compose. See the
[release notes](https://github.com/sameeralam3127/llm-dev-kit/releases/tag/v1.0.0).
