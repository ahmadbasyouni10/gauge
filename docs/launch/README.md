# Launch kit

[![A frame from the film. The fastest model got all three answers wrong.](poster.jpg)](gauge-film.mp4)

[The film](gauge-film.mp4) is 49 seconds, silent, 1920 × 1080 at 60 frames a second. [Three LinkedIn drafts](posts.md) are ready for Ahmad to edit. Nothing has been posted.

## What the film shows

| Time | On screen | Where it comes from |
| --- | --- | --- |
| 0–3 s | Which AI model works best on your computer? | |
| 3–10 s | The graphics card fills as Qwen3.5 9B is added. | 1.2 GiB in use is a reading. 5.7 GiB for the model is the app’s estimate, and the film says so. |
| 10–20 s | Three models write a reply. The fastest gets every answer wrong. | Saved tests from 15 December 2026 on one RTX 3060. Each mark appears when that token arrived. The checks are the first three of the longer test. |
| 21–29 s | 80 attempts to fix a bug, 6 fixes. | The paired coding study of 15 December 2026. Four model files, two coding tools, five bugs, twice each. |
| 29–43 s | The app ranks the tests, moves the memory split and changes theme. | The real interface with those saved tests loaded. The camera moves are added. |
| 43–49 s | The name and the address. | |

This is an edited film. It replays saved results and doesn’t run a model while you watch. For a live run, use the steps below.

## Make it again

The film is a web page. A script moves its clock one frame at a time, so a slow computer makes the same film as a fast one.

```sh
cd desktop && pnpm install && pnpm run build && cd ..
node docs/launch/film/render.mjs frames
ffmpeg -framerate 60 -i frames/%05d.jpg -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart gauge-film.mp4
```

Use `--still 18.5` for one picture or `--fps 10` for a quick look. The words and times are in [film.js](film/film.js) and [film.html](film/film.html). The render stops if the coding headline no longer matches the saved study.

## Show it live

1. Open Gauge before anyone is watching. Close games and other AI apps.
2. On **Home**, point at the model it picked and the memory it needs. Choose **Test this model**. It takes under a minute for a file already on the computer.
3. While it runs, point at the graphics memory and the reply being timed. The drawing is simpler during a test so it doesn’t take time from the graphics card.
4. Read the verdict out loud, even if it’s bad. Open a wrong answer and read out what the check found.
5. Open **Results** and switch the ranking from **Speed** to **Answers**. The order changes. That is the point of the app.
6. Open **Machine** and drag **Where the model runs**. Nothing is loaded while you drag.

**If something fails,** say what the app says and play the film. Don’t download a model in front of an audience. If you chat, choose **Stop & free memory** before you open a game.
