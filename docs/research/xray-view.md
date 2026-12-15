# Reading a forward pass

X-ray’s job is to show what changes when a model reads a prompt, then takes one more token. It opens on the first completed operation. Use the pass switch to change the explanation and the graph underneath. Both drawings follow the same position in the callback sequence. Compare the printed operation names before comparing the outputs. Different positions can serve the same purpose in different graphs.

## Follow a token

1. Find **Embedding** in the stage menu. The recorded output dimensions under each drawing show how many rows the lookup returned. Decode processes the newly chosen token with the earlier state available.
2. Choose **Attention** or **Recurrent state**, if present. These stages incorporate earlier information in different ways. Step forward to see the individual operations. Layer numbers start at zero and appear only when the [recorder](../../native/xray/src/record.rs) recognizes a label.
3. Drag the marker to the end, or focus the graph and press End. For an output matrix multiplication, the resulting scores can be used to pick a token. X-ray stores the shape and omits the scores. Pressing the Home key on the focused slider returns to the first operation.

## What is measured

[The callback](xray.md) reports the operation, dimensions and, when available, the output buffer. Host means host-accessible memory. A CUDA buffer may hold the result of a step whose executing processor was never reported. Neither location nor operation count establishes speed. “Received” is the time the desktop opened the returned graph in this session. This view does not write to test history.

The [viewer](../../desktop/src/xray.ts) places operations in completion order and scales mark height by the logarithm of one plus the product of the four output dimensions. Each pass uses its own largest output as the scale. Positions are ordinal. No timing is inferred. When the capture reaches its limit the viewer reports how many later operations were omitted and only offers the retained positions.

The drawing is an illustration. It groups wide columns and shows up to eight rows as plates. The last two dimensions control plate depth. The four numbers beneath it are the real dimensions in [GGML order](https://github.com/ggml-org/llama.cpp/blob/88405c1afe4557e6e90e078650d94d61a3a568aa/ggml/include/ggml.h#L1445-L1453). A zero dimension corresponds to an empty output. Products use exact integer arithmetic. A view can share storage with its source, so multiplying element counts by a file’s bits per weight would give a misleading memory estimate.

## What was checked

On 15 December 2026 UTC, two local recordings supplied input to an isolated Edge render with hardware acceleration disabled. A Qwen2.5 0.5B CPU trace contained 825 operations per pass. Its first lookup returned 896 × 6 and 896 × 1 values, with two trailing dimensions of one. A Qwen3.5 9B CUDA trace contained 2,050 operations per pass. Its first lookup returned 4,096 × 6 and 4,096 × 1 values in host buffers. Its sixteenth operation was a real empty view. The viewer did not run the model or time these passes.

The [browser checks](../../desktop/spec/xray.spec.mjs) use separate test data to exercise mismatched passes, empty dimensions, partial recordings, anonymous layers, keyboard navigation, disposal and narrow layouts. Run `pnpm run build` and `node --test spec/xray.spec.mjs` from `desktop`. Set `GAUGE_BROWSER=msedge` to use an existing Edge installation.

The design rejects an automatic playback clock and inferred layers. The final pass removed a redundant buffer label and the highlighted warning on every anonymous node. Manual stepping preserves callback order without suggesting a duration.
