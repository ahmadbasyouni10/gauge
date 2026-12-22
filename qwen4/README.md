# Qwen4 trial on a 12 GiB RTX 3060

Study data from one computer. The app doesn’t use this folder. Your speeds and the right number of CPU expert layers will differ.

**Measured on Windows, llama.cpp b13171.** The Busy run used 29 CPU expert layers and Q8_0 cache. Across three trials at depth zero, 512-token prefill averaged 493.44 ± 30.81 tokens/s (1.04 s), and 128-token generation averaged 23.61 ± 0.39 tokens/s (5.42 s). Busy is a user-selected profile. This run did not measure frame rate, model accuracy or the effect of a particular game.

To recreate the measured setup, run `.\Qwen4.ps1 -Action Bench -CpuExperts 29 -Scenario Busy`. The optional `-AllowGaming` switch removes only the game check. Using it can reduce game performance. The interactive menu defaults to 24 CPU expert layers. Those defaults need a separate measurement.

1. From the repository root, run `pwsh -File qwen4/Qwen4.ps1 -Action Menu` in PowerShell 7 and choose **1** to download. Allow 37.30 GB (34.74 GiB) on the SSD plus 2 GiB of headroom. Ctrl+C interrupts a transfer. Choose 1 again to resume. No model starts during download.
2. Finish the game. Use the power button next to Qwen in Gauge to unload the 9B model. Closing a chat tab leaves its process running.
3. Run the menu again and choose **3**. Each timed test runs three times with an empty context. Refresh Gauge, open **Results**, and compare the new run with the 9B baseline at depth zero. Look at both prompt processing and generation. The benchmark exits when finished.
4. Choose **4** for a separate interactive test. After the server reports that it is listening, open [Qwen4 chat](http://127.0.0.1:8081/). Stop it with **Ctrl+C in that terminal** before restarting 9B from Gauge. The Gauge chat control and Web tools use the 9B endpoint on port 8080.

## What the launcher changes

The [manifest](files.json) pins a Hugging Face revision and both files' byte lengths and SHA-256 checksums. Each transfer goes into a temporary file in the sibling LocalAI/qwen4 folder. Verification precedes renaming. The Q8_0 n-gram table becomes shard 2 so both programs can find it, with no hard link or extra copy. Launch checks both hashes again, so allow time to read 37 GB from disk.

The 35B model routes roughly 3B active parameters per token. The other experts still need storage. The IQ3_XXS build has about 14.03 decimal GB of GPU-targeted weights before CPU placement. The preset keeps the experts of the first 24 layers on the CPU and requests GPU placement elsewhere. Each additional CPU layer trades GPU headroom for CPU work. Cache keys and values use Q8_0, distinct from both the weight quantization and the n-gram table format.

Interactive chat starts with one 8,192-token slot and low reasoning effort. The optional benchmark sweep allocates its own cache. It can need more memory. If CUDA allocation fails, try 28 CPU expert layers. If there is comfortable headroom, compare 22 under the same profile. Change one setting at a time. Example commands from this folder in PowerShell 7:

```powershell
.\Qwen4.ps1 -Action Plan
.\Qwen4.ps1 -Action Bench -CpuExperts 28 -Scenario Quiet
.\Qwen4.ps1 -Action Bench -CpuExperts 24 -Scenario Desktop -Sweep
.\Qwen4.ps1 -Action Chat -CpuExperts 24
```

The 9B baseline used FP16 cache and a different architecture. This compares whole setups. To compare coding ability, give both the same clean task, tests, tool permissions and time limit. Record correctness separately. DASLab used the larger BF16 n-gram table and maximum reasoning effort for its published quality results, so those results cannot be assumed for this preset.

[DASLab release and instructions](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/tree/5ad37d0645bfce69cab202c1077fad1243e25bed) · [Benchmark flags, b13171](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/llama-bench/README.md) · [Server flags, b13171](https://github.com/ggml-org/llama.cpp/blob/b13171/tools/server/README.md)
## Use the measured coding preset

Choose **5** in the menu or run `.\Qwen4.ps1 -Action Coding`. This selects 29 CPU expert layers, 16,384 context tokens and one slot, disables reasoning and the auxiliary RAM prompt cache, and listens on 127.0.0.1:8081. Wait until the server is listening. Run `node coding/suggest.mjs --interactive` from the repository root with model **35b** to request a proposed edit. Do not start two servers on this GPU. Press Ctrl+C in the server terminal after the request finishes.
