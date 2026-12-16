// Both routes follow the desktop after the hardware recommendation.
export function instrumentPaths(excerpt) {
  const app = 'desktop/src/app.ts'
  const inspector = 'desktop/src/machine.ts'
  const meter = 'desktop/src/meter.ts'
  const solver = 'desktop/src/fluid.ts'
  const runtime = 'native/xray/src/runtime.rs'
  const observer = 'native/xray/src/record.rs'
  const worker = 'native/xray/src/lib.rs'
  const machine = [
    {
      id: 'screen', title: 'Which number moves the liquid?',
      what: 'Open “Inspect memory”. The “With model” view estimates the cost of a setup against a dated snapshot. Switch to Live for new readings from the computer.',
      snippet: excerpt(app, 'if (inspector?.live &&', 'if (current === inspector) current.sample(machine)'),
      note: 'Only the Live view asks for periodic updates. A simulated profile never reads your PC through this branch.',
      why: 'Holding the baseline still makes it possible to see what your slider movement changed. Otherwise a browser tab could move the level at the same time.',
      deeper: {label: 'Try the motion controls in the desktop app', sections: [
        {
          text: 'Inside Inspect memory, press Ctrl + Shift + D. Select a simulated computer to examine low memory, heat or missing readings. Simulations disable testing and downloads. Close the panel to return to this computer.',
          snippet: excerpt(app, "if (view !== 'machine' || sheet.open", 'else motionPanel()')
        },
        {
          text: 'Change one setting, drag the slider, then use Reset motion to compare with the defaults. Higher damping should shorten the settling time. Higher mass should make the same movement produce a smaller initial push.',
          snippet: excerpt('desktop/src/tuning.ts', 'const labels = {', 'momentum:')
        }
      ]}
    },
    {
      id: 'plan', title: 'Budget memory for every split',
      what: 'For a dedicated GPU the planner evaluates each possible number of layers. It counts the output as an extra layer. Zero puts the model on the CPU.',
      snippet: excerpt('native/src/plan.rs', 'let placed = weight_bytes(', 'weights - placed + host + 384'),
      note: 'For a reviewed file on a dedicated CUDA or Vulkan device, Gauge uses the size of each group of tensors. When that information is missing the planner divides the file evenly. Both methods leave space for cache and working buffers. A shared-memory computer has one pool.',
      why: 'The slider and the launch check call the same planner. A separate formula in the interface could recommend a split the runner would reject.',
      deeper: {
        label: 'Follow one layer and check the estimate',
        sections: [
          {
            text: 'For a dedicated CUDA or Vulkan device, check the fingerprint of every part in order before using its layout. The first step asks for the output on the GPU. Each further step asks for another block, starting from the end. The host keeps the input tables. A file-backed lookup table can use fewer physical pages than the planner reserves.',
            snippet: excerpt('native/src/plan/layout.rs','fn placement_order(', 'pub(super) fn fit(')
          },
          {
            text: 'Move the slider by one. The output moves first. The next step brings block 31 of the 9B file with it. That block stores keys and values. Three more steps move recurrent state before another block with keys and values arrives.',
            snippet: excerpt('native/src/plan/cache.rs','pub fn split(&self, gpu_layers', 'bytes.device_state = other_device')
          },
          {
            text: 'Auto asks how many steps it can afford. It checks the same weight and cache costs you see as you drag. Solving for a fraction of the file used to miss valid splits by a single byte.',
            snippet: excerpt('native/src/plan/layout.rs','pub(super) fn fit(', 12)
          },
          {
            text: 'Rust asks for matching local measurements for each layer count. The newest one supplies a measured speed. A different quantization, cache, device, runtime, context or set of app categories can disqualify a measurement.',
            snippet: excerpt('native/src/plan/projection.rs','let mut runs = Vec::new()', 'let measurement = runs.pop()')
          },
          {
            text: 'For an untested split, find one tested GPU split on either side using the same build. Interpolate seconds per token between them, then invert to recover tokens per second. No extrapolation or guess between CPU and GPU runtimes.',
            snippet: excerpt('desktop/src/split.ts', 'for (let i = n-1;', 'const seconds =')
          }
        ]
      }
    },
    {
      id: 'screen', title: 'Push opposite ways',
      what: 'A step toward the GPU increases its share of the weights. The slider gives the two vessels opposite pushes. A fast drag produces a larger push.',
      snippet: excerpt(inspector, 'const impulse = drag', 'this.ram.read('),
      note: 'The signed change drives the motion. The planner supplies the amounts. A preview deliberately omits live heat and fan inputs.',
      why: 'The extra cache and runtime space can change when a backend changes. Treating each byte leaving RAM as one byte entering VRAM would be inaccurate.'
    },
    {
      id: 'screen', title: 'Fit the volume to the vessel',
      what: 'Imagine 72 narrow columns of liquid. The sides slope at the corners. Half the height there holds less liquid than half the height in the middle.',
      snippet: excerpt(solver, 'const target = fraction * this.capacity', 'else high = shift'),
      note: 'The solver tries a common vertical shift and clips every column to the vessel. It keeps halving the search interval until the sum matches the target within floating-point precision.',
      why: 'Changing the amount can preserve a moving surface. Resetting it to a flat bar on every input would erase its momentum.'
    },
    {
      id: 'screen', title: 'Keep every transfer balanced',
      what: 'Gravity pulls high spots down. Surface tension smooths sharp bends. Pressure differences move liquid between neighboring columns, and damping removes energy as it settles.',
      snippet: excerpt(solver, 'const flux = drag*', 'levels[flow.length] ='),
      note: 'The outgoing amount from one column becomes the next column’s incoming amount. Summing over all columns cancels every transfer. Only a new target changes the total.',
      why: 'A looping wave would keep moving on a motionless machine. The solver carries velocity across frames and comes to rest.',
      deeper: {
        label: 'Where mass and surface tension enter',
        sections: [
          {
            text: 'The same slider movement produces less acceleration with more mass. A second movement can reinforce the first or reverse it.',
            snippet: excerpt(solver, 'const kick = clamp(', 'peak = Math.max(peak, Math.abs(this.flow')
          },
          {
            text: 'The center height relative to its two neighbors measures curvature. The solver uses it to apply surface tension.',
            snippet: excerpt(solver, 'pressure[i] = gravity*', 1)
          },
          {
            text: 'Elapsed time drives fixed ticks. More substeps keep a stiff surface stable. Damping applies to every substep, so the response does not depend on a particular monitor refresh rate.',
            snippet: excerpt(solver, 'const parts = Math.ceil(n *', 'this.advance(')
          }
        ]
      }
    },
    {
      id: 'screen', title: 'Spill only the excess',
      what: 'The existing allocation stays in the vessel. A model can fill the remaining free space up to a reserve for other apps. An increase beyond the budget can send drops over the edge.',
      snippet: excerpt(meter, 'const available = reading.free', 'else this.vessel.set('),
      note: 'The number tells you the predicted shortfall. The drops are an illustration. Nothing has been loaded or spilled into a page file.',
      why: 'A fit check must leave room for the desktop. Reaching the physical maximum is already too late.',
      deeper: {label: 'Follow the limit into the solver', sections: [{
        text: 'The solver clamps the requested volume to the budget. Only an increase in overflow can trigger a spill.',
        snippet: excerpt(solver, 'const volume = Math.min(fill, this.budget)', 'this.spill(')
      }]}
    },
    {
      id: 'screen', title: 'Draw the same surface two ways',
      what: 'The TypeScript solver computes the heights. WebGL2 receives two heights for each column, plus heat and fan angle. A shader draws the copper and refracts the chassis behind it.',
      snippet: excerpt('desktop/src/copper.ts', 'for (let i = 0; i < surface.length; i++)', 'gl.drawArrays('),
      note: 'If WebGL2 is unavailable or the context is lost, a 2D canvas draws the same heights. Reduced motion shows the resting level without slosh or spinning fans.',
      why: 'One source of heights keeps the memory reading independent of graphics support. A shader needs no access to the runtime or its model weights.',
      deeper: {label:'Check the two drawing paths', sections: [
        {text:'The darker liquid represents the original allocation. When the surface tips, the boundary moves too. Without this correction a sudden reversal could show over 5 GiB for a model allocation of 0.375 GiB.', snippet:excerpt(solver,'baseline(fraction: number)', 'return seam')},
        {text:'Both renderers receive the same solved levels.', snippet:excerpt(meter, 'if (this.renderer) this.renderer.draw', 2)},
        {text:'In an Ubuntu test the shader had drawn the new level, yet the window still showed the previous frame. On Linux we ask WebGL to retain its buffer while the replay is paused.', snippet:excerpt('desktop/src/copper.ts',"const gl = canvas.getContext('webgl2'", 'powerPreference:')},
        {text:'The regression check reads a strip from the visible window and compares the copper portion with the recording. It allows for the bright edge and the cut corners.', snippet:excerpt('packaging/linux/replay.py','pixels = Gdk.pixbuf_get_from_window','if abs(fraction-expected)')},
        {text:'A lost WebGL context leaves a canvas that cannot switch to 2D. Replace only the canvas and keep the simulation.', snippet:excerpt(meter, 'const next = this.canvas.cloneNode', "this.plain = this.canvas.getContext('2d')")}
      ]},
      link: ['#sensor/0','Follow a temperature from the driver']
    }
  ]

  const xray = [
    {
      id: 'screen', title: 'Open a fresh forward pass',
      what: 'Run X-ray appears in Setup details for an installed model and a compatible runtime when the computer is available. The standalone Windows CPU server has no library for inspecting operations.',
      snippet: excerpt('desktop/src/panels.ts', 's.installed && !s.bundledCpu && !s.runtimeBytes', 'data-action="xray"'),
      note: 'Replay reads saved measurements. X-ray runs a separate calculation that needs memory again.',
      why: 'Inspecting each operation can change execution speed. Keeping it separate protects the writing measurement.'
    },
    {
      id: 'guard', title: 'Branch before the timed server',
      what: 'The usual lock, file checks and memory checks still apply. The X-ray branch hands a verified launch configuration to its own worker.',
      snippet: excerpt('native/src/session.rs', 'if offer.job == Job::Xray', 'return Ok(Outcome::Graph'),
      note: 'The desktop receives the graph in the completed status. It never joins the speed history.',
      why: 'A forward pass describes a calculation. The writing test measures a rate. A graph with no timing cannot rank speed.'
    },
    {
      id: 'guard', title: 'Isolate native library calls',
      what: 'The parent starts a second copy of its own executable in worker mode. It clears the inherited environment, adds the request and restores a short list of system and device variables.',
      snippet: excerpt(worker, 'let mut cmd = Command::new(env::current_exe()', '.stderr(Stdio::null())'),
      note: 'Only the worker loads the pinned llama.cpp libraries for this job. It returns a bounded graph over its output pipe.',
      why: 'Separating the native callback from the desktop limits the damage of a driver failure. The worker still runs with your account’s permissions.',
      deeper: {label: 'What comes back over the pipe?', sections: [{
        text: 'The parent checks the byte limit, parses the response and validates both passes. An incomplete graph fails the job.',
        snippet: excerpt(worker, 'fn parse(bytes:', 'Ok(trace)')
      }]}
    },
    {
      id: 'runtime', title: 'Run the prompt, then one token',
      what: 'The model reads “The next number after one is”. A greedy sampler picks the highest scoring continuation. A second pass processes that token with the state from the first.',
      snippet: excerpt(runtime, 'let prefill = run(&tokens', 'let decode = run('),
      note: 'A forward pass applies the learned weights to the input. The last position produces a score for each candidate token.',
      why: 'Using a fixed phrase avoids recording personal input. Comparing prompt and continuation shows how a whole batch can become a single position.'
    },
    {
      id: 'runtime', title: 'Catch a completed operation',
      what: 'llama.cpp asks which operations the observer wants. When a pass is active it asks for all of them. On the completion call the observer copies metadata from the tensor.',
      snippet: excerpt(observer, 'if ask {', 'graph.push(||'),
      note: 'A tensor is an array with dimensions. A node records an operation, its output shape and available hints about stage, layer and output buffer. The tensor values stay in the worker.',
      why: 'A buffer location cannot identify which processor ran a kernel. An unlabeled operation keeps its layer unknown.',
      deeper: {label: 'Find the callback and its limit', sections: [
        {text:'The runtime gives llama.cpp the callback function and the recorder state it should use.', snippet: excerpt(runtime,'opts.cb_eval = Some(observe)',2)},
        {text:'A large graph reports how many operations were omitted after the limit.', snippet: excerpt(observer,'if self.nodes.len() < MAX_NODES', 'self.omitted =')}
      ]}
    },
    {
      id: 'screen', title: 'Read the shape, then the scale',
      what: 'The desktop marks operations in completion order. Each height uses the logarithm of the output element count. The four exact dimensions are shown next to the illustration.',
      snippet: excerpt('desktop/src/xray.ts', 'function operationMap(graph:', 'const path = heights.map('),
      note: 'A view can reuse storage. A tall mark need not represent a large allocation or a slow operation.',
      why: 'A compressed scale lets you find both small and large outputs. Comparing operation numbers alone cannot prove they perform the same work.'
    }
  ]
  return {machine,xray}
}
