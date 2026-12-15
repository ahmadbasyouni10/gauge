// The solver supplies the surface. The shader only shades that surface.
const vertex = `#version 300 es
out vec2 xy;
void main() {
  xy = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(xy * 2. - 1., 0., 1.);
}`

const fragment = `#version 300 es
precision highp float;
uniform float levels[72];
uniform float heat;
uniform float height;
uniform float baseline;
in vec2 xy;
out vec4 color;
float surface(float x) {
  float pos = clamp(x * 72. - .5, 0., 71.);
  int i = int(pos);
  float f = fract(pos);
  float a = levels[max(i-1,0)], b = levels[i];
  float c = levels[min(i+1,71)], d = levels[min(i+2,71)];
  return b + .5*f*((c-a) + f*((2.*a-5.*b+4.*c-d) + f*(3.*(b-c)+d-a)));
}
void main() {
  float x = xy.x;
  float wall = min(x, 1.-x);
  float y = surface(x);
  float depth = y - xy.y;
  float h = max(height,1.);
  if (depth < -.5/h || y <= .00001) discard;
  float slope = clamp(36.*(surface(x+.007)-surface(x-.007)), -1., 1.);
  float edge = 1. - smoothstep(.5, 1.6, depth*h);
  float gloss = exp(-abs(depth-.013)*125.);
  float rim = exp(-depth*18.);
  float angle = clamp(.82 - .36*slope - .25*x, .28, 1.);
  float floorLight = .21 * exp(-xy.y*22.);
  float seal = .22 * exp(-wall*120.);
  float band = .095 * smoothstep(.45,.50,x) * (1.-smoothstep(.50,.64,x));
  vec3 deep = mix(vec3(.57,.19,.035),vec3(.84,.14,.04),heat);
  vec3 near = mix(vec3(1.,.54,.125),vec3(1.,.25,.065),heat);
  vec3 body = mix(deep, near, .22 + .54*exp(-depth*3.) + .24*rim);
  body += vec3(1.,.82,.45) * (floorLight + band + seal + gloss*.28*angle);
  // Existing usage is submerged below the proposed allocation.
  float base = baseline < 0. ? 0. : 1.-smoothstep(-.5,.5,(xy.y-baseline)*h);
  body = mix(body, body*vec3(.63,.72,.8), base);
  float seam = baseline < 0. ? 0. : 1.-smoothstep(.15,1.1,abs(xy.y-baseline)*h);
  vec3 ink = mix(body,vec3(1.,.80,.5),edge);
  color = vec4(mix(ink,vec3(1.,.83,.59),seam*.55),
               min(1.,.48 + .14*angle + .21*rim + .15*edge + gloss*.08 + seal));
}`

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader
  gl.deleteShader(shader)
  return null
}

export function copper(canvas: HTMLCanvasElement, lost: () => void) {
  const gl = canvas.getContext('webgl2', {
    alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
    powerPreference: 'low-power', failIfMajorPerformanceCaveat: true,
  })
  if (!gl) return
  const program = gl.createProgram()
  if (!program) return
  for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = compile(gl, type, code)
    if (!shader) { gl.deleteProgram(program); return }
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return }
  gl.useProgram(program)
  const levels = gl.getUniformLocation(program, 'levels[0]')
  const temperature = gl.getUniformLocation(program, 'heat')
  const base = gl.getUniformLocation(program, 'baseline')
  const height = gl.getUniformLocation(program, 'height')
  const values = new Float32Array(72)
  canvas.addEventListener('webglcontextlost', lost, {once: true})
  canvas.dataset.renderer = 'webgl2'
  return {
    draw(surface: Float64Array, heat: number, baseline: number) {
      values.set(surface)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform1f(height, canvas.height)
      gl.uniform1f(temperature, heat)
      gl.uniform1f(base, baseline)
      gl.uniform1fv(levels, values)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      canvas.removeEventListener('webglcontextlost', lost)
      gl.deleteProgram(program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}
