# Upstream synchronization

Frondova is a downstream distribution of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The upstream engine remains the source of truth; the product layer is intentionally thin.

## Baseline

- Upstream tag: `dsh-v0.2.2-rc.5`
- Upstream commit: `9c2670d3bce5275e0d1610272958121af87787bb`
- Product version: `0.1.83`
- The baseline is recorded in `product/version.json`.

## Public history

The public main history contains the product commits created from the reviewed public export. The official upstream tag was attached as an additional parent in a baseline merge; the merge keeps the public product tree unchanged and does not import private history or credentials.

## Synchronization

Only official upstream rc/stable tags are eligible. Alpha/beta tags are ignored. A synchronization must:

1. verify the official tag and commit against the upstream API;
2. create a dedicated sync branch and merge the upstream tag;
3. stop on conflicts and open an issue; never force a merge;
4. run fast gates, the full product build, installer smoke, and the full gate set;
5. auto-merge only when every required check passes;
6. leave release decisions to a human tag; synchronization never publishes a release.

The public tree must not contain private repository history, credentials, local paths, or internal decision notes. Product deviations remain recorded in `product/gates/allowlist.json` with reasons and removal conditions.
