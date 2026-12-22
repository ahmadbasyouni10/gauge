# Using Gauge

Start with the [README](../README.md) if you haven’t run a test yet.

Open **Test history** to replay a run or find older tests. Coming from the browser version? Choose **Import earlier Gauge results** and pick your original `runs` folder. A speed test tells you how fast the file wrote. It can’t tell you if an answer was right.

To test one job, change **What should the model do?** under the first recommendation. Try JSON extraction, tool requests, arithmetic or record lookup. Each asks [three questions](research/checks.md). A tool test checks what the model would request. Nothing runs on its behalf. [Inspect the answers](../Inside-Will-It-Cook.html#concepts/jobs) from five measured files in the offline guide.

Gauge [verifies downloads](../native/acquire/README.md) from Hugging Face and GitHub. Tests and chat run locally. Stop clears the conversation and draft. They also clear ten minutes after opening chat or receiving the last reply, even if you’re typing.

Open **Machine** to see how a different split would fit before starting anything. In a result, **Replay writing test** shows the recorded readings. In Test history, choose **Replay test**. On supported NVIDIA GPUs the recording also shows [energy during one reply](research/energy.md).

Want to keep a browser or editor open? Choose **Compare open apps** in a result to repeat the test under different conditions. The [Windows and Linux measurements](research/apps.md) show how much a background video encode changed writing time.

To [save a result as an image](research/kitchen-ticket.png), open **Test history → a result → Kitchen ticket** under **Measured setup**. Review the picture and choose **Save PNG**. Give it a new name. Gauge won’t replace an existing file.

Open [Explore](inventory.md) to compare files on this computer. Pick a task under **For you** to see what passed here. Choose **All files** to see failures and files you haven’t tested. A selection goes back to Home for a fresh estimate.

Choose **Explore → Sources & updates → Check GitHub** to see [which reviewed files changed](research/reviewing.md#same-app-new-choices). Turn on the daily check there to refresh the list when you open Explore. The [public catalog check](research/freshness.md) runs independently of community submissions. The first recommendation works offline.

For [new listings](research/listings.md), open **Explore → New → Find on Hugging Face**. Check the latest public files directly or paste a repository like `unsloth/Qwen3.5-0.8B-GGUF`. Gauge can [check other sizes](research/publishers.md) of a reviewed model. For some unfamiliar files, **[Estimate memory](research/memory.md)** checks the original model’s settings without downloading weights. Other files keep their size and source. **GitHub releases** checks a tool without installing it.

In Explore, [Rigs like yours](rigs.md) compares reviewed reports by hardware. The five initial reports came from Gauge’s own Windows tests. You can inspect the exact data before sharing a result. Submitting it takes a separate action on GitHub.
