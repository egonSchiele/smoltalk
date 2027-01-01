# Smoltalk monorepo

This repo hosts:

- **[`smoltalk`](./packages/smoltalk/)** — the core unified-API LLM client (cloud providers: OpenAI, Anthropic, Google, Ollama).
- **[`smoltalk-llama-cpp`](./packages/smoltalk-llama-cpp/)** — `node-llama-cpp` provider plugin for running models locally.

See each package's README for usage.

## Working in the repo

Use the pinned pnpm version (`12.6.0`). If `pnpm --version` shows a different
version here, use `corepack pnpm install`. The root `engines.pnpm` requirement
rejects versions older than 10.16, which lack the `minimumReleaseAge` setting.

```bash
pnpm install   # install everything
make           # build all packages
make test      # run tests in all packages
make publish   # build then `pnpm publish` in each package
```
