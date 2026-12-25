# smoltalk-llama-cpp

`node-llama-cpp` provider plugin for [smoltalk](https://github.com/egonSchiele/smoltalk).

## Install

```bash
pnpm add smoltalk smoltalk-llama-cpp
```

## Zero-wiring use from smoltalk (>= 0.11.0)

Install this package next to smoltalk and call:

```typescript
import { textSync, userMessage } from "smoltalk";

await textSync({
  provider: "llama-cpp",
  model: "/path/to/model.gguf",
  messages: [userMessage("Hello!")],
});
```

smoltalk auto-loads and registers this provider on first use. Manual
`registerProvider` wiring is no longer needed (but still works and takes
precedence over the auto-loader).

## Downloading models

This package depends on [`node-llama-cpp`](https://node-llama-cpp.withcat.ai/), which ships a CLI with a `pull` command for downloading `.gguf` model files. Because `node-llama-cpp` is already installed as a dependency of `smoltalk-llama-cpp`, you can run its CLI through `npx` without installing anything else:

```bash
# Download a model into ./models
npx --no node-llama-cpp pull --dir ./models <model-file-url>
```

The `--no` flag tells `npx` to use the already-installed copy rather than fetching one. Pass a direct URL to a `.gguf` file (e.g. a Hugging Face download link). The `--dir` flag controls where the file is saved — point it at the same directory you pass as `metadata.llamaCppModelDir` below.

Not sure which model to grab? Run the interactive picker, which lists recommended models:

```bash
npx --no node-llama-cpp chat
```

See the [node-llama-cpp getting-a-model guide](https://node-llama-cpp.withcat.ai/guide/#getting-a-model-file) for more.

From code, `resolveModel` downloads a model into a folder and returns the `.gguf` path. A path to a file you already have comes back as it is. Pass `onProgress` to show the download your own way:

```ts
import { resolveModel } from "smoltalk-llama-cpp";

const modelPath = await resolveModel("hf:unsloth/Qwen3.5-0.8B-GGUF:Q8_0", "./models", {
  onProgress: ({ downloadedSize, totalSize }) => {
    console.log(`${downloadedSize} of ${totalSize} bytes`);
  },
});
```

Without `onProgress`, a download draws a progress bar when stdout is a terminal or `CI` is set, and shows nothing otherwise. The bar is written to stdout, so it stays out of a program's output when that output is piped or sent to a file. Before 0.10.0, the bar was always drawn.

In CI the bar is drawn even when stdout is a pipe, since a CI log that goes quiet for minutes looks hung. So a CI test that checks a program's stdout gets the bar's lines in it whenever the model isn't downloaded yet. Pass `onProgress`, or set `CI=false` for that program, to keep them out.

## Structured output and thinking models

Pass `responseFormat` as usual and the reply is held to the schema with a
llama.cpp grammar. A thinking model such as Qwen3.5 is left free inside its
`<think>` block, and only the text after it has to fit the schema, so the
thought still arrives in `thinkingBlocks` and `output` holds the JSON. When
tools are passed as well, the call is made as two requests, because
node-llama-cpp cannot apply a grammar and functions together. The first
request carries the tools and no grammar. If the model calls a tool, that is
the result. Once it answers instead, a second request sends the same
conversation with no tools, and asks for that answer in the schema. Set
`responseFormatOptions.separateFromTools` to `false` to send one request and
leave the schema unenforced; a streamed call is always one request. A model told not to think
(below) is held to the schema from its first token.

node-llama-cpp reads a narrower JSON Schema than zod writes, so the reply
schema and every tool's parameters are rewritten on the way to it. A union
(`anyOf`, which zod writes for every optional parameter) becomes `oneOf`, or
`enum` for a union of string literals. A schema for any value (`{}`, which
zod writes for `z.any()`) becomes a `oneOf` of every JSON type. Without the
rewrite, node-llama-cpp makes the model write `null` for those parts and then
rejects the tool call.

`thinking` and `reasoningEffort` work here the way they do on the hosted
providers:

```ts
import { text, userMessage } from "smoltalk";

const call = {
  model: "Qwen3.5-4B-Q4_K_M.gguf",
  provider: "llama-cpp",
  metadata: { llamaCppModelDir: "./models" },
  messages: [userMessage("What is 17 times 23?")],
};

// No thought block at all: the answer comes straight away.
await text({ ...call, thinking: { enabled: false } });

// Think for at most 2048 tokens, then answer.
await text({ ...call, thinking: { enabled: true, budgetTokens: 2048 } });

// The budgets the google client uses for each effort: 2048, 8192, 16384.
await text({ ...call, reasoningEffort: "low" });
```

Turning thinking off uses the chat wrapper's own switch where it has one:
Qwen, Gemma 4, and Seed. Harmony (gpt-oss) takes an effort instead, so off
is its lowest effort. DeepSeek always thinks, so off is a budget of zero,
which closes the block as soon as it opens. `thinking: { enabled: true }`
asks a wrapper that would otherwise leave it to the model to open the block.
A call that says nothing gets node-llama-cpp's default budget, three
quarters of the context.

The budget and `maxTokens` come out of one pool. When the call sets no
`maxTokens`, it is raised to leave 4096 tokens for the answer after the
budget. When the call sets one, an eighth of it (at least 256 tokens) is kept
for the answer, and a budget that would take that is cut down, with a
warning. That is the rule Agency's MLX server applies too.

## Speculative decoding

A smaller model of the same family can draft tokens for the main model to
check, which is speculative decoding. The main model checks a whole draft in
one pass, at about the cost of producing one token, and keeps every token it
agrees with. The reply is what the main model would have written on its own,
only sooner. Typical gains are 1.5x to 2x on decode; a grammar-constrained
reply gains less, because the draft guesses wrong more often.

```ts
import { text, userMessage } from "smoltalk";

await text({
  model: "Qwen3-32B-Q4_K_M.gguf",
  provider: "llama-cpp",
  metadata: {
    llamaCppModelDir: "./models",
    llamaCppDraftModel: "Qwen3-0.6B-Q4_K_M.gguf",
  },
  messages: [userMessage("Hello")],
});
```

The draft must share the main model's tokenizer, so pick the smallest member
of the same family. The pair is checked when the draft loads (vocabulary
type, start and end tokens, and whether they are added), and a mismatch
fails the load with the reason rather than failing every later call. A
relative draft path is resolved against `llamaCppModelDir`, like the model.

The draft has to be much smaller than the model it drafts for: a 0.6B for
a 30B is the shape this is for. A draft half the size of its model costs
nearly what it saves and is rarely ready before the main step needs it, so
it cannot win. In testing on Apple Silicon a Qwen3.5 2B drafting for the 4B,
which is that shape, reported no predictions used and ran slower than the
4B alone. Measure before relying on a draft: after each call the accepted
and rejected counts are logged at debug level, and
`metadata.llamaCppDraftOptions` tunes how many tokens the draft guesses at a
time (`maxTokens`, default 16) and how sure it must be of each
(`minConfidence`, default 0.6).

A drafted model is safest run greedy (`temperature: 0`). With node-llama-cpp
3.21.1, a Qwen3.5 model that samples on a draft never returns from the call,
so a call with a temperature above zero on a drafted Qwen3.5 model is refused
with an error. On a Qwen3 pair (0.6B drafting for the 8B) the same call
returned as usual, so other families get a warning, once per model, that a
hang has been seen. `llamaCppDraftOptions.allowSampling: true` turns off both
the refusal and the warning. In that Qwen3 test the predictor reported no
predictions used at any temperature and was slower than the 8B alone, so a
draft on llama.cpp is not a speed-up today; measure your own pair.

Like the context size, the first call for a model decides whether it has a
draft, and smoltalk makes a new client per call. A call without the setting
before the first call with it locks the draft out for the process, with a
warning that says how to change it. When a program should always draft,
call `new LlamaCPP(config).setup()` at startup. The draft's memory is added
to the main model's for as long as the model stays loaded.

## Tool calls

A chain of tool calls is shown to the model as one turn, whatever the
messages look like: an assistant message that follows only tool messages
continues the model turn before it. Gemma 4 needs this, and it also gets the
tool markers from its own chat template rather than the ones node-llama-cpp
3.21.1 gives it, which the model did not recognise after a result.

## Model families

Everything the plugin knows about a family lives in one profile in
`lib/familyProfiles.ts`, looked up by the architecture named in the GGUF
file: how its wrapper is told about thinking, whether its reply is one
thought block then the answer (which the typed-reply grammar can wrap) or
channels (which it cannot), tool markers to use in place of the wrapper's
own, and whether a draft model is safe when it samples. Qwen3, Qwen3.5,
Gemma 4, and gpt-oss have profiles. Any other architecture gets the
default, which tells every wrapper about thinking and judges the layout
from the wrapper class node-llama-cpp picks. A new family that misbehaves
gets a profile, not a special case elsewhere; a fact about one model, such
as its sampling, belongs with the caller's catalog.

## Choosing the chat wrapper

node-llama-cpp picks a chat wrapper for a model by reading its template, and
the thinking controls above go through that wrapper. For a model it gets
wrong, such as a fine-tune with a changed template, name the wrapper
yourself with `metadata.llamaCppChatWrapper`, using node-llama-cpp's name for
it (`qwen`, `gemma4`, `harmony`, `chatML`, and the rest of
`resolvableChatWrapperTypeNames`, except `auto` and `template`, which cannot
name a usable wrapper). The thinking settings still apply to the
wrapper you name, and the typed-reply grammar is built for it. A name
node-llama-cpp does not know is refused when the client is made.

```ts
import { text, userMessage } from "smoltalk";

await text({
  model: "my-qwen-finetune.gguf",
  provider: "llama-cpp",
  metadata: { llamaCppModelDir: "./models", llamaCppChatWrapper: "qwen" },
  messages: [userMessage("Hello")],
  thinking: { enabled: false },
});
```

## Usage

Register the provider before your first call, then use `smoltalk` normally:

```ts
import { registerProvider, text, userMessage } from "smoltalk";
import { LlamaCPP } from "smoltalk-llama-cpp";

registerProvider("llama-cpp", LlamaCPP);

const result = await text({
  model: "your-local-model.gguf",
  provider: "llama-cpp",
  metadata: { llamaCppModelDir: "./models" },
  messages: [userMessage("Hello")],
});
```

`metadata.llamaCppModelDir` points to a directory containing your `.gguf` model files.

## Embeddings

With smoltalk >= 0.14.0, `embed()` works the same zero-wiring way:

```ts
import { embed } from "smoltalk";

const result = await embed("some text", {
  provider: "llama-cpp",
  model: "/path/to/nomic-embed-text.gguf",
});
```

The vector is computed in process by node-llama-cpp. `model` must be a local
`.gguf` path; `resolveModel` turns an `hf:` URI into one. A few caveats:

- `dimensions` truncates the vector and renormalizes it. That is only
  meaningful for models trained for it (nomic-embed-text v1.5, the Qwen3
  embedding family); any other model returns a degraded vector with no error.
- Chat and embedding contexts are held separately. Passing the same `.gguf`
  to both `text()` and `embed()` loads it twice; use a dedicated embedding
  model.
- Embedding contexts follow the lifecycle rules below: one per model file,
  calls serialized, freed by `disposeAll()` / `disposeModel()`.

## Decisions

Needs `node-llama-cpp` >= 3.22 (this package requires ^3.22.3) and a smoltalk
whose `decide()` has the `llama-cpp` provider. `decide()` asks typed questions
about a state and gets probabilities back; see smoltalk's "Decision models"
section. With this plugin installed it works the same zero-wiring way:

```ts
import { decide } from "smoltalk";

const result = await decide(
  "I was charged twice for my subscription.",
  {
    team: {
      type: "choice",
      instructions: "Which team should handle this?",
      criteria: { billing: "payments, refunds", support: "bugs, help" },
    },
    refund: { type: "noul", instructions: "Is the customer asking for money back?" },
  },
  { provider: "llama-cpp", model: "/path/to/Qwen3.5-0.8B.Q8_0.gguf" },
);
```

node-llama-cpp reads how likely each answer is from an ordinary chat model;
no dedicated decision model is needed. Its guide recommends, smallest first:

| Model | File size | URI |
| --- | --- | --- |
| Qwen 3.5 0.8B (Q8_0) | 0.8 GB | `hf:unsloth/Qwen3.5-0.8B-GGUF:Q8_0` |
| Qwen 3.5 2B (Q4_K_M) | 1.3 GB | `hf:unsloth/Qwen3.5-2B-GGUF:Q4_K_M` |
| Gemma 4 E2B (Q6_K) | 3.9 GB | `hf:giladgd/gemma-4-E2B-it-GGUF:Q6_K` |
| Gemma 4 E2B (Q8_0) | 5.0 GB | `hf:giladgd/gemma-4-E2B-it-GGUF:Q8_0` |

`model` must be a local `.gguf` path; `resolveModel` turns an `hf:` URI into
one. A few caveats:

- The decision context is node-llama-cpp's default, at most **4,096 tokens**,
  and the state plus the questions must fit in it. A document that does not
  fit fails with node-llama-cpp's error; it is never truncated, because a
  decision on a cut-off document is worse than none. (A support ticket and
  three questions use about 170 tokens on Qwen 3.5 0.8B.)
- node-llama-cpp allows at most 10 score levels and 256 choices per question;
  more fails the call.
- The probabilities come from a general chat model and are not calibrated
  the way a dedicated decision model's are. Pick a confidence floor by
  testing on your own data.
- Chat and decision contexts are held separately. Passing the same `.gguf`
  to both `text()` and `decide()` loads it twice.
- Decision contexts follow the lifecycle rules below: one per model file,
  calls serialized, freed by `disposeAll()` / `disposeModel()`.
- The first call pays for loading the model and evaluating for the first
  time: about a second for Qwen 3.5 0.8B, against under 200 ms afterwards.
  For a fast first answer, load and warm the model at startup:

  ```ts
  import { acquireDecisionEntry } from "smoltalk-llama-cpp";

  const entry = await acquireDecisionEntry("/path/to/Qwen3.5-0.8B.Q8_0.gguf");
  await entry.context.warmup();
  ```

  `decide()` then reuses that entry for the same path.
- Dedicated decision models published as GGUF files (Laya, Julia-1, and
  others) do not work here, and `decide()` refuses them. node-llama-cpp's
  decision context loads Julia-1 (`hf:ggml-org/Julia-1-GGUF`) but answers
  every question uniformly (1/3 per option, 0.5 for a yes/no). These files
  declare `{architecture}.decision.type` in their GGUF metadata, so the plugin
  checks for it after loading and fails with "is a dedicated decision model;
  serve it with llama-server". They are meant for llama.cpp's own HTTP server
  and its `/v1/systemone` route.

The integration test `lib/decide.integration.test.ts` loads a real model only
when `LLAMA_CPP_DECIDE_MODEL` holds the path of a local `.gguf`:

```bash
LLAMA_CPP_DECIDE_MODEL=/path/to/Qwen3.5-0.8B.Q8_0.gguf pnpm vitest run lib/decide.integration.test.ts
```

## Lifecycle & concurrency

Native model state is expensive to allocate and cannot be safely torn down
mid-request, so this plugin keeps it alive and reuses it:

- Each model is loaded **once per process** and cached (keyed by its resolved
  path). The context and sequence are created once and reused across every
  `text()` / `textStream()` call — smoltalk constructs a fresh client per call,
  but the heavy native state is shared behind the scenes.
- Requests to the **same model are serialized** (one generation at a time on
  the shared sequence). Concurrent `text()` calls are safe but run one after
  another; different models run independently.
- Native state is retained until process exit. For long-lived embedders (and
  tests), call `disposeAll()` when nothing is in flight to free every loaded
  model, or `disposeModel(modelKey(dir, file))` for a single one:

  ```ts
  import { disposeAll } from "smoltalk-llama-cpp";
  await disposeAll();
  ```
- `loadedChatModelPaths()` lists the chat models that are loaded and ready, by
  file path. It loads nothing, so it is safe to call to show which models are
  in memory. A model still loading is not listed.

> Why reuse instead of a fresh context per call: disposing a `LlamaContext`
> immediately after generation races `node-llama-cpp`'s internal checkpoint
> worker on SWA/hybrid models (Qwen3, Gemma), causing a native use-after-free
> crash (`SIGSEGV`). Reusing the context removes that crash class entirely.
