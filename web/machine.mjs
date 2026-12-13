const count = (n) => Number.isSafeInteger(n) && n >= 0
const label = (s) => typeof s === 'string' && s.length > 0 && s.length < 200
export function inspectMachine(report) {
  const m = report?.machine
  if (
    report?.schema !== 'gauge.machine.v1' ||
    !label(m?.platform) ||
    !label(m.arch) ||
    !count(m.unix_seconds) ||
    m.unix_seconds > 8640000000000
  )
    throw Error('Choose a JSON snapshot from gauge doctor.')
  if (
    m.available_kib !== null &&
    (!count(m.available_kib) || !count(m.total_kib) || m.available_kib > m.total_kib)
  )
    throw Error('Invalid RAM counters.')
  const gpu = m.nvidia ?? []
  if (
    !Array.isArray(gpu) ||
    gpu.length > 128 ||
    gpu.some(
      (g) => !label(g?.name) || !count(g.used_mib) || !count(g.total_mib) || g.used_mib > g.total_mib,
    )
  )
    throw Error('Invalid GPU counters.')
  return {
    name: m.platform + ' · ' + m.arch + (m.wsl ? ' · WSL' : ''),
    captured: new Date(m.unix_seconds * 1000).toLocaleString(),
    ram: m.available_kib === null ? null : m.available_kib / 1048576,
    devices: gpu.map((g) => ({ name: g.name, free: (g.total_mib - g.used_mib) / 1024 })),
    bench: report.runtime?.bench === true,
  }
}
export function machineControl(root, apply) {
  root.innerHTML = `<div class="wrap"><button id="pickMachine">Import hardware JSON</button><input hidden type="file" accept=".json" id="machineFile"><select aria-label="GPU from snapshot" hidden id="machineGpu"></select><span role="status" id="machineName"></span></div>
 <details><summary>Measure a different computer</summary>
 <p>Run Gauge’s Rust CLI on that computer and import the snapshot here. Each GPU is a separate budget. Unknown counters require manual input.</p>
 <pre>Windows PowerShell, from Bench
.\\native\\dist\\gauge.exe doctor --runtime-dir ..\\LocalAI --nvidia-smi "$env:SystemRoot\\System32\\nvidia-smi.exe" > machine.json

Linux with NVIDIA
./gauge doctor --nvidia-smi /usr/bin/nvidia-smi > machine.json

Other hardware
./gauge doctor > machine.json</pre>
 <p>For Apple silicon, choose unified memory and use the available system RAM. For CPU inference, choose CPU only.</p></details>`
  const file = root.querySelector('#machineFile'),
    gpu = root.querySelector('#machineGpu'),
    status = root.querySelector('#machineName')
  root.querySelector('button').onclick = () => file.click()
  file.onchange = async () => {
    const f = file.files[0]
    if (!f) return
    file.value = ''
    try {
      if (f.size > 256000) throw Error('Expected a small hardware snapshot.')
      const bytes = new Uint8Array(await f.arrayBuffer())
      const text = new TextDecoder(bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : 'utf-8').decode(
        bytes,
      )
      const m = inspectMachine(JSON.parse(text))
      gpu.replaceChildren(
        ...m.devices.map((g, i) => new Option(g.name + ' · ' + g.free.toFixed(1) + ' GiB free', i)),
      )
      gpu.hidden = m.devices.length < 2
      gpu.onchange = () => apply(m, m.devices[gpu.selectedIndex])
      gpu.onchange()
      status.textContent =
        m.name +
        ' · ' +
        m.captured +
        ' · ' +
        (m.bench ? 'llama-bench found' : 'Runtime path unconfirmed')
    } catch (err) {
      status.textContent = err.message
    }
  }
}
