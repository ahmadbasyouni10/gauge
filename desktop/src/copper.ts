import { chambers, type Shape } from './chassis.js'

// The solver supplies the surface. The shader only shades that surface.
const vertex = `#version 300 es
out vec2 xy;
void main() {
  xy = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(xy * 2. - 1., 0., 1.);
}`

const fragment = `#version 300 es
precision highp float;
uniform vec2 levels[72];
uniform float heat;
uniform float height;
uniform sampler2D plate;
uniform bool ready;
uniform vec4 windowRect;
uniform vec2 dimensions;
uniform float angle;
in vec2 xy;
out vec4 color;
vec2 surface(float x) {
  float pos = clamp(x * 72. - .5, 0., 71.);
  int i = int(pos);
  float f = fract(pos);
  vec2 a = levels[max(i-1,0)], b = levels[i];
  vec2 c = levels[min(i+1,71)], d = levels[min(i+2,71)];
  return b + .5*f*((c-a) + f*((2.*a-5.*b+4.*c-d) + f*(3.*(b-c)+d-a)));
}
vec2 turn(vec2 p, vec2 center) {
  vec2 local = p-center;
  if (length(local) > 103.) return p;
  float c = cos(angle), s = sin(angle);
  return center + mat2(c,-s,s,c)*local;
}
vec3 material(vec2 p, float blur) {
  vec2 coord = windowRect.xy + vec2(p.x,1.-p.y)*windowRect.zw;
  if (angle != 0.) {
    coord = turn(coord, vec2(177.,159.));
    coord = turn(coord, vec2(421.,159.));
  }
  return textureLod(plate, coord/dimensions, blur).rgb;
}
void main() {
  float x = xy.x, wall = min(x,1.-x);
  vec2 column = surface(x);
  float y = column.x, baseline = min(y,column.y);
  float depth = y - xy.y;
  float h = max(height,1.);
  float wet = min(y*32.,1.);
  float contact = .017*exp(-wall*96.)*wet;
  float edge = depth + contact;
  float before = surface(x-.014).x, after = surface(x+.014).x;
  float slope = clamp(18.*(after-before), -.85,.85);
  float curvature = clamp(21.*(before+after-2.*y), -.6,.6);
  float width = (.012 + .018*abs(slope) + .008*(1.-y))*wet;
  float aa = max(.0008,.65/h);
  float lip = 1.-smoothstep(-aa,aa,abs(edge)-width);
  if (edge < -width-aa || y <= .00001) discard;
  float thickness = smoothstep(-width, max(.0003,width), edge);
  float distanceFromRim = max(0., edge);
  float reflectance = exp(-distanceFromRim*18.);
  float normal = slope + sign(.5-x)*contact*15.;
  // Refract the actual card or DIMM through the moving surface.
  vec2 deflection = vec2(-.061*normal,.068+.036*curvature);
  vec2 uv = xy + deflection*reflectance;
  uv += vec2(.003*normal,-.014)*smoothstep(.0,.26,edge);
  float smallPlate = 1.-smoothstep(80.,190.,height);
  float blur = .9 + smallPlate*.86 + 1.15*smoothstep(.0,.52,edge) + lip*.6;
  vec3 metal = ready ? material(uv, blur) : vec3(.20);
  float shine = clamp(.80 - .48*normal - .19*x, .28, 1.);
  vec3 deep = mix(vec3(.43,.135,.017),vec3(.74,.122,.03),heat);
  vec3 near = mix(vec3(.99,.48,.08),vec3(1.,.21,.034),heat);
  float density = .19 + .51*exp(-distanceFromRim*5.) + .21*reflectance;
  vec3 body = mix(deep,near,density);
  vec3 tint = mix(vec3(1.12,.96,.65),vec3(1.18,.68,.40),heat);
  vec3 submerged = min(metal,vec3(.48));
  body += (submerged-.15)*tint*mix(1.13,.66,smoothstep(.0,.82,edge))*(1.-smallPlate*.3);
  float seal = .19*exp(-wall*160.) + .27*exp(-xy.y*42.);
  float bell = exp(-abs(edge-.055-.025*curvature)*62.);
  body += vec3(1.,.55,.19)*(seal + bell*(.05+.24*abs(curvature)));
  float face = smoothstep(.28,.74,thickness);
  vec3 cap = mix(metal*.8+vec3(.48,.19,.012),vec3(1.,.755,.36),face);
  cap += vec3(.4,.24,.09)*pow(shine,5.);
  body = mix(body,cap,lip*.87);
  float line = (1.-smoothstep(.3,1.45,abs(edge-width*.76)*h));
  body = mix(body,vec3(1.,.92,.68),line*(.56+.44*shine));
  float back = 1.-smoothstep(.15,1.,abs(edge+width*.85)*h);
  body += vec3(.24,.13,.06)*back;
  // Both interfaces follow the same wave. Fade the seam where they touch.
  float base = baseline < 0. ? 0. : 1.-smoothstep(-.5,.5,(xy.y-baseline)*h);
  body = mix(body, body*vec3(.68,.77,.84), base*(1.-lip));
  float seam = baseline < 0. ? 0. : 1.-smoothstep(.15,1.1,abs(xy.y-baseline)*h);
  float opacity = smoothstep(-width-aa,-width+aa,edge)*(ready ? .94 : .71);
  color = vec4(mix(body,vec3(1.,.83,.59),seam*.5*smoothstep(.0,1.,(y-baseline)*h)),opacity);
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

export function copper(canvas: HTMLCanvasElement, lost: () => void, repaint: () => void) {
  const gl = canvas.getContext('webgl2', {
    alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
    // WebKitGTK can present the previous draw indefinitely after a seek
    // on non-DMABUF surfaces. https://bugs.webkit.org/show_bug.cgi?id=324549
    preserveDrawingBuffer: navigator.userAgent.includes('Linux'),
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
  const height = gl.getUniformLocation(program, 'height')
  const angle = gl.getUniformLocation(program, 'angle')
  const ready = gl.getUniformLocation(program, 'ready')
  const assembly = canvas.closest<HTMLElement>('.assembly')!
  const {glass, view} = chambers[assembly.dataset.shape as Shape]
  gl.uniform4fv(gl.getUniformLocation(program, 'windowRect'), [...glass])
  gl.uniform2fv(gl.getUniformLocation(program, 'dimensions'), [...view])
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
  const art = assembly.querySelector<SVGSVGElement>('svg.device')!.cloneNode(true) as SVGSVGElement
  art.setAttribute('width', String(2*view[0]))
  art.setAttribute('height', String(2*view[1]))
  const image = new Image()
  image.onload = () => {
    if (gl.isContextLost()) return
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.uniform1i(ready, 1)
      canvas.dataset.plate = 'ready'
      repaint()
    } catch {
      lost()
    }
  }
  image.onerror = lost
  image.src = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(new XMLSerializer().serializeToString(art))
  const values = new Float32Array(72*2)
  canvas.addEventListener('webglcontextlost', lost, {once: true})
  canvas.dataset.renderer = 'webgl2'
  return {
    draw(surface: Float64Array, heat: number, baseline: Float64Array | undefined, spin: number) {
      for (let i = 0; i < surface.length; i++) {
        values[2*i] = surface[i]!
        values[2*i+1] = baseline?.[i] ?? -1
      }
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform1f(height, canvas.height)
      gl.uniform1f(temperature, heat)
      gl.uniform1f(angle, spin*Math.PI/180)
      gl.uniform2fv(levels, values)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      canvas.removeEventListener('webglcontextlost', lost)
      image.onload = image.onerror = null
      gl.deleteTexture(texture)
      gl.deleteProgram(program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}
