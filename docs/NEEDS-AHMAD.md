# Decisions for Ahmad

Everything here needs your name, your money, your account or hardware we don’t have. Nothing in this list stops the app from working on your PC. The first two help other people most.

## 1. Sign the Windows app

**Why.** Windows shows a warning for every unsigned app. On PCs with Smart App Control on, including yours, it refuses to open Gauge and [offers no exception](https://support.microsoft.com/en-us/topic/what-is-smart-app-control-285ea03d-fa88-4d56-882e-6698afdb7003).

**Try the free route first.** [SignPath Foundation](https://signpath.org/) signs open-source projects at no charge. Read [its terms](https://signpath.org/terms) and apply with your GitHub account. You need two-factor sign-in, a short signing policy in this repository and one approval for each release. Windows would show SignPath Foundation as the publisher, not you. They decide who gets in.

**If they say no.** [Azure Artifact Signing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/) is a monthly subscription. Check the price and whether you’re eligible as an individual before you create the account, because billing starts then.

**What’s left after that.** One signing step in `.github/workflows/check.yml`. The release job already checks and publishes whatever that step produces.

## 2. Sign the Mac app

This needs the [Apple Developer Program](https://developer.apple.com/programs/), which charges a yearly fee, and your Apple account. Until then Mac users follow the **Open Anyway** steps in the README.

## 3. Try it on a clean Windows PC

The build machines install and open every release, but they run with administrator rights and have developer tools. We still need one ordinary Windows 11 PC that has never had Git or Node, with Smart App Control off. Install from the release page, start a stopwatch, and note when Home names a model and when the first test ends. The goal is under a minute for the first. This PC can’t do it. It has developer tools, and [Windows Sandbox](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/) isn’t available on Windows Home.

## 4. Find someone with a Mac, an AMD card or an Intel card

Those paths are tested with recorded and simulated machines. Nobody has run a model through Gauge on the real hardware. One report from each would change what the README can say.

## 5. Settle the name

Gauge is the name in the app and the repository. Will It Cook was the other idea. Checked on 15 December 2026, willitcook.com was [already registered](https://rdap.verisign.com/com/v1/domain/willitcook.com) until December 2029. The .app, .io and .ai addresses and the npm and crates.io names returned nothing, which doesn’t prove they’re free. We made no trademark search. Settle this before you post, because links and screenshots will carry the name.

## 6. Answer five questions in your own words

The README has a marked place for each answer.

1. Which coding problem made you try a model on your own PC? One sentence opens the README.
2. What surprised you most about the 9B model that wrote fast and fixed nothing?
3. What does a normal work session on this PC look like, and which app would you never close to get a faster answer?
4. Is there a photo of your PC you’re happy to publish, without room details or screens?
5. Do you want your full name on the About page?

## 7. Optional

- Post the film. The video, three drafts and a short checklist are in [docs/launch](launch/README.md). Nothing has been posted.
- Open the starter tasks in CONTRIBUTING as GitHub issues with the existing “good first issue” label. People look there first.
- Turn on GitHub Pages for the browser demo so people can try the interface from a link. The demo uses saved data and can’t run a model.

## What Windows blocked here

Windows Application Control refused some unsigned development builds on the test PC. The [hosted Windows MSVC package](https://github.com/ahmadbasyouni10/gauge/actions/runs/49501660264) installed in a fresh isolated directory, opened, completed an in-app download and test, and returned a coding suggestion here without changing system policy. A different unsigned binary or PC may be refused. Please keep the protections enabled.

On 15 December at 12:50 UTC, Windows Code Integrity events 3077 and 3033 blocked the unsigned [comparison installer](https://github.com/ahmadbasyouni10/gauge/actions/runs/49541290713) here after digest verification. That same package launched in hosted Windows CI. A successful download and matching hash do not guarantee the local signing policy will accept it. The [separate Windows timing study](research/apps.md#windows-with-a-browser-open) used a previously installed CLI.

At 13:55 UTC on the same day, Windows Application Control also refused the separate [offline installer](https://github.com/ahmadbasyouni10/gauge/actions/runs/49551841998) on this PC. Both the GitHub archive digest and the installer checksum matched. Hosted Windows installed and launched it. I left the file and policy alone.
