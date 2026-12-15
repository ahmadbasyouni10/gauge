# The memory vessel

[Source](../../desktop/src/fluid.ts) · [Numerical checks](../../desktop/spec/fluid.spec.mjs)

A reading sets the amount of liquid. Dragging the placement control also transfers momentum. Let go and the crest runs into the wall, returns, then dies away. An unchanged reading supplies no energy.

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
3. Gravity gives taller columns more pressure. Surface tension raises the pressure at a sharp crest using its curvature relative to the still waterline. A difference in pressure accelerates flow toward the lower-pressure side. Mass resists acceleration. Drag reduces the flow by `exp(−damping × dt)`.
4. Move the same amount out of one column and into its neighbor. Either side may take at most half the water or free space in a column. This prevents two simultaneous transfers from crossing a wall. The transfer sum cancels across the vessel, conserving the requested area throughout the wave.
5. Advance at 240 ticks per second using elapsed time. Subdivide each tick further for small cells or high surface tension. A frame gap over 200 ms pauses the solver. When both flow and displacement are below 0.0005 in normalized units, restore the exact resting profile and stop. No idle timer drives the surface.

This is a one-dimensional, depth-averaged approximation. It models a single connected surface. Overhangs, separate pools and breaking waves are outside its scope. It does not simulate the movement of bytes on a physical memory bus.

## Wiring and tuning

```ts
const gpu = new Vessel({fill: used / total})
gpu.set(projected / total, sliderDelta)
const needsNextFrame = gpu.step(elapsedSeconds)
```

Read the final frame even when `step` returns false. Heights in `levels` run from the bottom (0) to the top (1). Sample column `i` at `x = (i + 0.5) / n` and extend the end heights to both walls. For a bevel, pass `floor(x)` and `roof(x)` in the same coordinates. Use the case outline to clip the liquid. Draw `drops` outside the clip. Each has position, velocity in box dimensions per second, radius `r` in box heights and opacity `alpha`.

The signed `sliderDelta` is a change in the slider's normalized position. Reverse it for the other vessel. Omitting it uses the change in fill. Use `set(fill, 0)` to add no impulse, or `reset(fill)` to clear motion and drops immediately. Reduced motion keeps the same amount and overflow. It skips the simulation. A change in budget resets to the new amount without fabricating a spill.

Adjust one value with `tune({mass: 1.2})`. The exported `ranges` tuples contain minimum, maximum and step. These are illustration parameters.

| Setting | Default | Range | Effect of increasing it |
| --- | ---: | ---: | --- |
| Mass | 1 | 0.6–1.6 | Slower response to a push |
| Gravity | 2 | 1.4–3.6 | Faster return toward level and shorter drop flights |
| Damping | 4.6 | 4–6 | Less rebound |
| Tension | 0.6 | 0–3 | Greater resistance to short, sharp ripples |
| Momentum | 1.8 | 0–3 | Stronger push for the same slider motion |

Run `pnpm run build` and `node --test spec/fluid.spec.mjs` from `desktop`. The tests integrate the actual columns, compare time steps at different refresh rates, reverse an in-flight wave and check that an unchanged value eventually costs no simulation work. They verify the numerical solver. The running app still needs a separate visual review at its real display size.
