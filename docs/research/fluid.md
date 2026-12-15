# The memory vessel

[Source](../../desktop/src/fluid.ts) · [Numerical checks](../../desktop/spec/fluid.spec.mjs)

A reading sets the amount of liquid. Dragging the placement control also transfers momentum. Let go and the crest runs into the wall, returns, then dies away. An unchanged memory reading supplies no new momentum. A hot reading can also supply heat.

## What is measured

Pass `fill = bytes / capacityBytes`. A projection can exceed one. An optional `budget` uses the same denominator and defaults to one. The caller owns the byte values, their labels and the distinction between measured and projected memory.

```text
                         requested fraction
                        /                  \
       min(fill, budget)                    max(0, fill − budget)
                ↓                                    ↓
   area inside the vessel                        overflow
                ↓                                    ↓
    a moving free surface             a burst when the excess grows
```

The numeric excess remains available after the last drop falls. Drops are an illustration of crossing a limit. Their count and size carry no byte value. A fast wave alone cannot cause a spill.

## How one frame works

1. Divide the vessel into equal-width columns. Each stores a height. Each boundary between two columns stores a signed flow. A positive drag pushes toward the right wall, a negative drag toward the left. The force peaks slightly before the wall and tapers to zero at both ends.
2. When the amount changes, find the vertical shift that gives the requested area after clipping each column against the floor and roof. Bisection also finds the still waterline for a beveled case. The fraction is `sum(height − floor) / sum(roof − floor)`. Simply multiplying the case height by the fraction would misread the cut corners.
3. Gravity gives taller columns more pressure. Surface tension raises the pressure at a sharp crest using its curvature relative to the still waterline. A difference in pressure accelerates flow toward the lower-pressure side. Mass resists acceleration. Viscosity couples neighboring velocities. It damps the finest ripples faster than the broad wave from a drag. Drag reduces the flow by `exp(−damping × dt)`.
4. Move the same amount out of one column and into its neighbor. Either side may take at most half the water or free space in a column. This prevents two simultaneous transfers from crossing a wall. The transfer sum cancels across the vessel, conserving the requested area throughout the wave.
5. Advance at 240 ticks per second using elapsed time. Subdivide each tick further for small cells or high surface tension. A frame gap over 200 ms pauses the solver. When both flow and displacement are below 0.0005 in normalized units, restore the exact resting profile and stop. No idle timer drives the surface.

This is a one-dimensional, depth-averaged approximation. It models a single connected surface. Overhangs, separate pools and breaking waves are outside its scope. It does not simulate the movement of bytes on a physical memory bus.

## Both colors must conserve area

A fixed line between the existing allocation and the model once gave a false impression during a fast drag. In a [recorded 33-layer sweep](../../desktop/spec/recorded-splits.json) the bright region on RAM covered 5.27 GiB three frames after the drag. At that split RAM needed just 0.375 GiB for the model and buffers. The total area was correct.

The [solver](../../desktop/src/fluid.ts) now moves the boundary with the wave. In a rectangular tank each column keeps the correct fraction of existing memory. For a bevel, the solver projects the lower region against the moving surface, correcting for the clipped corners. Both the 2D and WebGL2 paths receive those paired heights. The [regression](../../desktop/spec/fluid.spec.mjs) checks both colors on every frame, including a reversal with an exhausted reserve.

The dashed limit during an overrun is the **still** waterline at usable capacity. Unreported bytes and the reserve are excluded. If a desktop already exceeds that limit, the existing allocations stay in the drawing. The bar shows the retained model portion. “Model needs” gives the entire additional requirement.

## Wiring and tuning

```ts
const gpu = new Vessel({fill: used / total})
gpu.set(projected / total, sliderDelta)
const needsNextFrame = gpu.step(elapsedSeconds)
```

Read the final frame even when `step` returns false. Heights in `levels` run from the bottom (0) to the top (1). Sample column `i` at `x = (i + 0.5) / n` and extend the end heights to both walls. For a bevel, pass `floor(x)` and `roof(x)` in the same coordinates. Use the case outline to clip the liquid. Draw `drops` outside the clip. Each has position, velocity in box dimensions per second, radius `r` in box heights and opacity `alpha`.

The signed `sliderDelta` is a change in the slider's normalized position. Reverse it for the other vessel. Omitting it uses the change in fill. Use `set(fill, 0)` to add no impulse, or `reset(fill)` to clear motion and drops immediately. Reduced motion keeps the same amount and overflow. It skips the simulation. `set(fill, sliderDelta, budget)` updates the limit and the volume together. This preserves momentum and airborne drops on the way through processor-only placement. Editing the limit alone in the tuning API resets the solver.

Adjust one value with `tune({mass: 1.2})`. The exported `ranges` tuples contain minimum, maximum and step. These are illustration parameters.

| Setting | Default | Range | Effect of increasing it |
| --- | ---: | ---: | --- |
| Mass | 1.25 | 0.6–1.6 | Slower response to a push |
| Gravity | 2 | 1.4–3.6 | Faster return toward level and shorter drop flights |
| Damping | 4.2 | 4–6 | Less rebound |
| Tension | 1.1 | 0–3 | Greater resistance to short, sharp ripples |
| Momentum | 2.15 | 0–3 | Stronger push for the same slider motion |

Run `pnpm run build` and `node --test spec/fluid.spec.mjs` from `desktop`. The tests integrate the actual columns, compare time steps at different refresh rates, reverse an in-flight wave and check that an unchanged value eventually costs no simulation work. They verify the numerical solver. Use [the recording tool](../../desktop/spec/motion.mjs) to compare the moving surface at actual display size.

## Tuning on the RTX 3060

On 15 December 2026 the same pointer pass over a saved 30B placement projection was recorded twice with hardware WebGL2. The first pass used mass 1, damping 4.6, tension 0.6 and momentum 1.8. The second used the values in the table via Ctrl+Shift+D. At 4.62 to 4.88 seconds the second pass still carried a visible trough across system memory after the pointer stopped. It recovered to the same resting level. The additional gravity control stayed at 2.

Frame review caught a spill cut off by the case boundary. A first correction kept drops inside the gutter but made them look like a column of separate beads. Now successive inputs feed a single stream over the lip. It narrows before a heavy tip breaks off. Gravity and outward speed carry the drops away, with drag limiting their travel in the gutter. Reversing the slider drains the stream while the tip continues to fall. Only an increase in excess can start a spill.

The first high-temperature test produced sharp peaks across the entire card. A viscous term now damps short wavelengths. A bubble can move liquid to neighboring columns as it breaks. It never adds or removes area. Heat is encoded by color and bubble frequency. The driver threshold sets the upper end. If it is unknown, 55–90 °C maps to only the lower half of the scale. No temperature means no heat effects. Fan motion uses relative speed capped at 100% for illustration. The [driver reading](trace.md) retains the original value.

## Repeat the review

In the installed app open **Inspect memory**. Change the model at the top to see a different placement. Moving the slider never downloads files. **Ctrl+Shift+D** opens the motion controls. Select a simulated computer to view a fixed sample. Closing the panel ends the simulation. Reduced motion keeps numerical and budget feedback.

From the repository root, build the frontend first. In PowerShell use an absolute result directory for each recording. Select an installed Playwright browser with the GAUGE_BROWSER variable when necessary.

```powershell
pnpm --dir desktop run build
$env:GAUGE_HARDWARE_RENDER = "1"
cargo run --manifest-path native/Cargo.toml --example simulate -- hot amd cpu apple-8 apple-128 low missing offline > profiles.json
node desktop/spec/profiles.mjs profiles.json ./profile-review --record
```

The capture reads the same Rust simulations used by the native hidden panel. Its opening state is a separate recorded 9B fixture. All simulation screens disable launches. Keep the simulated temperature out of real test results and launch footage.
