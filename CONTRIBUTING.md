# Contributing

English | [中文](CONTRIBUTING.zh.md)

Frondova (元多叶) is an independent downstream distribution of DeepSeek Harness (DSH). The upstream engine remains the source of truth; this repository adds the Frondova product layer.

## Where to report

- Frondova product-layer bugs, packaging issues, desktop behavior, documentation, and release verification: open an issue in this repository.
- Upstream DSH engine bugs: report them to the [upstream project](https://github.com/deepseek-ai/deepseek-harness) when they reproduce in unmodified DSH.
- Security vulnerabilities: use GitHub private vulnerability reporting, not a public issue. See [SECURITY.md](SECURITY.md).

Do not paste credentials, tokens, private feeds, local absolute paths, or personal account details into issues, logs, or screenshots.

## Pull requests

This project is a downstream distribution maintained around upstream releases. External pull requests are not accepted at this stage. You may fork the repository under its MIT license and maintain your own downstream. If you want to propose a product-layer change, open an issue first.

## Development

Start with the [README](README.md) and the upstream engine documentation under `docs/`. Product-layer changes belong in `product/` or `apps/desktop/`; run the available repository checks before proposing a change.

## Scope

- Keep upstream packages and contracts intact; product changes belong in `product/`, `apps/desktop/`, or the documented product layer.
- Do not add local machine paths, personal identifiers, credentials, or private release infrastructure to tracked files.
- Third-party components keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

By contributing product-layer code, you agree that it is provided under the repository's MIT license. Upstream and third-party components remain under their original licenses.
