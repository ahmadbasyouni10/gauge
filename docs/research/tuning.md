# Motion controls

Open **Inspect memory**, then press **Ctrl+Shift+D**. The controls sit below the instrument so you can still move the layer slider. Choose **This computer** to leave a simulation. **Reset motion** restores the solver defaults without changing the profile.

Under **With model**, move the layer slider quickly, reverse it and let go. For a spill, choose a file larger than the simulated graphics budget and drag toward the GPU. The layer slider only appears when separate graphics and system memory can share the file. Under reduced motion, changing the split still updates the amounts immediately.

| Control | What to watch |
| --- | --- |
| Mass | How much the same drag displaces the surface |
| Gravity | How quickly a crest travels back |
| Damping | How long it takes the surface to settle |
| Surface tension | How sharply the surface can bend |
| Momentum | How strongly a change of split pushes the liquid |

The [panel](../../desktop/src/tuning.ts) takes bounds, steps and defaults directly from [the solver](../../desktop/src/fluid.ts). The numbers are coefficients in the simulation. They do not specify a physical fluid or change hardware settings.

## Synthetic readings

The [fixture revision](../../native/src/plan/simulation.rs) is dated 15 December 2026 UTC. Its fixed timestamp identifies the fixture. None of these readings came from a device. The development panel uses the bundled model metadata and normal placement rules. It supplies no installations, test results or speed predictions. A simulation carries a distinct runtime identifier and cannot satisfy a real launch offer.

| Profile | Check |
| --- | --- |
| Apple silicon, 8 and 128 GiB | Only one pool, with 4 or 96 GiB available. A file can exceed one budget and fit the other. |
| AMD graphics on Linux | Vulkan placement on an 8 GiB card. The missing fan reading must not turn into a guessed speed. |
| Processor only | A single RAM reading. No GPU placement slider. |
| Missing sensors | The graphics budget is readable while usage and available system RAM are unknown. Unknown must never become zero. |
| Low memory | Only 640 MiB available. Check how the view explains a blocked setup. |
| Offline | The bundled catalog still supports memory estimates. The profile contains no installed files. This does not exercise network failures. |
| Near the heat limit | The simulated driver reports 92 °C and a 95 °C limit. This tests the thermal response without heating a machine. |
