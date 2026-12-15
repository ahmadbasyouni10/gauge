# Decisions for Ahmad

## The name is on hold

Checked 15 December 2026 UTC. [The .com registry](https://rdap.verisign.com/com/v1/domain/willitcook.com) returned WILLITCOOK.COM, registered 1 December 2007, expiring 1 December 2029. No purchase, account, registration, rename or domain change was made. Gauge remains the product, CLI and repository name. The requested learning page keeps its requested filename.

Neither [will-it-cook](https://github.com/ahmadbasyouni10/will-it-cook) nor the unhyphenated name resolved under the owner's GitHub namespace. The respective [npm](https://registry.npmjs.org/will-it-cook) and [crates.io](https://crates.io/api/v1/crates/will-it-cook) lookups returned 404 for both spellings, as did RDAP for .app, .io and .ai. A failed lookup does not guarantee availability. No trademark conclusion.

## Five things only you can answer

1. Would you keep Gauge, or use Will It Cook with another address if available?
2. Which coding problem actually made you try a model locally? A sentence in your own words belongs at the start of the README.
3. What surprised you most about the two 9B coding failures? A concrete example would make a better About page than a biography.
4. What does an ordinary work session on this PC include, and which app would you never close to get a faster answer?
5. Is there a photograph of your machine you want published, cropped to exclude room details and screens?

## Release trust

Signing the Windows executable and notarizing a Mac build require your signing identity or certificates. No certificate, account or paid service has been obtained. Keep unsigned preview builds labeled and distribute their hashes.

Windows Application Control refused some unsigned development builds on the test PC. The [hosted Windows MSVC package](https://github.com/ahmadbasyouni10/gauge/actions/runs/49501660264) installed in a fresh isolated directory, opened, completed an in-app download and test, and returned a coding suggestion here without changing system policy. A different unsigned binary or PC may be refused. Please keep the protections enabled.

On 15 December at 12:50 UTC, Windows Code Integrity events 3077 and 3033 blocked the unsigned [comparison installer](https://github.com/ahmadbasyouni10/gauge/actions/runs/49541290713) here after digest verification. That same package launched in hosted Windows CI. A successful download and matching hash do not guarantee the local signing policy will accept it. The [separate Windows timing study](research/apps.md#windows-with-a-browser-open) used a previously installed CLI.

At 13:55 UTC on the same day, Windows Application Control also refused the separate [offline installer](https://github.com/ahmadbasyouni10/gauge/actions/runs/49551841998) on this PC. Both the GitHub archive digest and the installer checksum matched. Hosted Windows installed and launched it. I left the file and policy alone.

## A retail Windows check

To verify first use on retail Windows, we still need access to a fresh standard-user PC or VM with no developer tools installed. This PC runs Windows Home and already has developer tools. [Windows Sandbox](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/) isn’t supported on Home. [Hosted Windows runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) have administrator privileges. A restricted executable search path tests a useful failure mode but cannot establish the experience of that retail user. No Windows feature, account or system policy was changed.
