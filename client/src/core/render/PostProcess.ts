/* -------------------------------------------------------------------------- *
 *  Full-screen post-processing: bright-pass -> two-level gaussian bloom ->
 *  composite with radial chromatic aberration, vignette, grain and white flash.
 *
 *  The gameplay is drawn with Canvas2D into an offscreen canvas; that canvas is
 *  uploaded as a texture once per frame and everything after it happens on the GPU.
 *  If WebGL is unavailable the Renderer falls back to blitting the 2D canvas directly,
 *  so the game stays playable without post effects.
 * -------------------------------------------------------------------------- */

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG_BRIGHT = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uThreshold;
uniform float uKnee;
void main() {
  vec3 c = texture2D(uTex, vUv).rgb;
  float l = max(max(c.r, c.g), c.b);
  // Soft knee so the bloom ramps in instead of popping at the threshold.
  float soft = clamp((l - uThreshold + uKnee) / (2.0 * uKnee + 1e-4), 0.0, 1.0);
  float w = max(l - uThreshold, soft * soft * uKnee) / max(l, 1e-4);
  gl_FragColor = vec4(c * w, 1.0);
}`;

const FRAG_BLUR = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
void main() {
  vec3 s = texture2D(uTex, vUv).rgb * 0.2270270270;
  s += texture2D(uTex, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  s += texture2D(uTex, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  s += texture2D(uTex, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  s += texture2D(uTex, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(s, 1.0);
}`;

const FRAG_COMPOSITE = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloomA;
uniform sampler2D uBloomB;
uniform float uBloom;
uniform float uChroma;
uniform float uFlash;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;

void main() {
  vec2 d = vUv - 0.5;
  float r2 = dot(d, d);

  // Radial chromatic aberration: zero at the centre, strongest at the corners.
  vec2 off = d * uChroma * (0.30 + r2 * 1.9);
  vec3 col;
  col.r = texture2D(uScene, clamp(vUv + off, 0.0, 1.0)).r;
  col.g = texture2D(uScene, vUv).g;
  col.b = texture2D(uScene, clamp(vUv - off, 0.0, 1.0)).b;

  vec3 bloom = texture2D(uBloomA, vUv).rgb + texture2D(uBloomB, vUv).rgb * 0.85;
  col += bloom * uBloom;

  if (uGrain > 0.0) {
    float g = fract(sin(dot(vUv * 823.7 + uTime, vec2(12.9898, 78.233))) * 43758.5453);
    col += (g - 0.5) * uGrain;
  }

  col *= 1.0 - uVignette * r2 * 1.35;
  col = mix(col, vec3(1.0), clamp(uFlash, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}`;

interface Target {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

export interface PostParams {
  bloom: number;
  chroma: number;
  flash: number;
  vignette: number;
  grain: number;
  time: number;
  threshold: number;
}

export class PostProcess {
  readonly ok: boolean;
  private gl: WebGLRenderingContext | null = null;
  private quad: WebGLBuffer | null = null;
  private progBright: WebGLProgram | null = null;
  private progBlur: WebGLProgram | null = null;
  private progComposite: WebGLProgram | null = null;
  private sceneTex: WebGLTexture | null = null;
  /** [brightA, blurA, brightB, blurB] — two bloom octaves, ping-ponged */
  private targets: Target[] = [];
  private width = 0;
  private height = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    const gl =
      (canvas.getContext('webgl2', attrs) as WebGLRenderingContext | null) ??
      (canvas.getContext('webgl', attrs) as WebGLRenderingContext | null);
    if (!gl) {
      this.ok = false;
      return;
    }
    this.gl = gl;
    try {
      this.progBright = this.program(VERT, FRAG_BRIGHT);
      this.progBlur = this.program(VERT, FRAG_BLUR);
      this.progComposite = this.program(VERT, FRAG_COMPOSITE);
      this.quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      this.sceneTex = this.texture();
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      this.ok = true;
    } catch (err) {
      console.warn('[post] WebGL init failed, falling back to plain 2D output', err);
      this.ok = false;
    }
  }

  private program(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl!;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(`shader compile error: ${gl.getShaderInfoLog(sh) ?? ''}`);
      }
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`program link error: ${gl.getProgramInfoLog(prog) ?? ''}`);
    }
    return prog;
  }

  private texture(): WebGLTexture {
    const gl = this.gl!;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private makeTarget(w: number, h: number): Target {
    const gl = this.gl!;
    const tex = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w, h };
  }

  resize(width: number, height: number): void {
    if (!this.ok || !this.gl) return;
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.width = width;
    this.height = height;
    this.canvas.width = width;
    this.canvas.height = height;

    for (const t of this.targets) {
      gl.deleteFramebuffer(t.fb);
      gl.deleteTexture(t.tex);
    }
    const halfW = Math.max(2, width >> 1);
    const halfH = Math.max(2, height >> 1);
    const quarterW = Math.max(2, width >> 2);
    const quarterH = Math.max(2, height >> 2);
    this.targets = [
      this.makeTarget(halfW, halfH),
      this.makeTarget(halfW, halfH),
      this.makeTarget(quarterW, quarterH),
      this.makeTarget(quarterW, quarterH),
    ];
  }

  private bindQuad(prog: WebGLProgram): void {
    const gl = this.gl!;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  private pass(prog: WebGLProgram, target: Target | null): void {
    const gl = this.gl!;
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
      gl.viewport(0, 0, target.w, target.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
    }
    this.bindQuad(prog);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private setTex(prog: WebGLProgram, name: string, unit: number, tex: WebGLTexture): void {
    const gl = this.gl!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(prog, name), unit);
  }

  /** Upload the 2D scene and run the whole chain to the visible canvas. */
  render(scene: HTMLCanvasElement, p: PostParams): void {
    if (!this.ok || !this.gl) return;
    const gl = this.gl;
    const [brightA, blurA, brightB, blurB] = this.targets;
    if (!brightA) return;

    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex!);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, scene);

    // 1 — bright pass into half resolution
    this.bindQuad(this.progBright!);
    this.setTex(this.progBright!, 'uTex', 0, this.sceneTex!);
    gl.uniform1f(gl.getUniformLocation(this.progBright!, 'uThreshold'), p.threshold);
    gl.uniform1f(gl.getUniformLocation(this.progBright!, 'uKnee'), 0.28);
    this.pass(this.progBright!, brightA);

    // 2 — separable blur at half res
    const blur = this.progBlur!;
    const dirLoc = gl.getUniformLocation(blur, 'uDir');
    this.bindQuad(blur);
    this.setTex(blur, 'uTex', 0, brightA.tex);
    gl.uniform2f(dirLoc, 1 / brightA.w, 0);
    this.pass(blur, blurA);

    this.bindQuad(blur);
    this.setTex(blur, 'uTex', 0, blurA.tex);
    gl.uniform2f(dirLoc, 0, 1 / brightA.h);
    this.pass(blur, brightA); // brightA now holds the half-res bloom

    // 3 — second octave at quarter res for a much wider glow
    this.bindQuad(blur);
    this.setTex(blur, 'uTex', 0, brightA.tex);
    gl.uniform2f(dirLoc, 1.6 / brightB.w, 0);
    this.pass(blur, brightB);

    this.bindQuad(blur);
    this.setTex(blur, 'uTex', 0, brightB.tex);
    gl.uniform2f(dirLoc, 0, 1.6 / brightB.h);
    this.pass(blur, blurB);

    // 4 — composite to screen
    const comp = this.progComposite!;
    this.bindQuad(comp);
    this.setTex(comp, 'uScene', 0, this.sceneTex!);
    this.setTex(comp, 'uBloomA', 1, brightA.tex);
    this.setTex(comp, 'uBloomB', 2, blurB.tex);
    gl.uniform1f(gl.getUniformLocation(comp, 'uBloom'), p.bloom);
    gl.uniform1f(gl.getUniformLocation(comp, 'uChroma'), p.chroma);
    gl.uniform1f(gl.getUniformLocation(comp, 'uFlash'), p.flash);
    gl.uniform1f(gl.getUniformLocation(comp, 'uVignette'), p.vignette);
    gl.uniform1f(gl.getUniformLocation(comp, 'uGrain'), p.grain);
    gl.uniform1f(gl.getUniformLocation(comp, 'uTime'), p.time % 1000);
    this.pass(comp, null);
  }

  dispose(): void {
    const gl = this.gl;
    if (!gl) return;
    for (const t of this.targets) {
      gl.deleteFramebuffer(t.fb);
      gl.deleteTexture(t.tex);
    }
    this.targets = [];
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.quad) gl.deleteBuffer(this.quad);
    for (const prog of [this.progBright, this.progBlur, this.progComposite]) {
      if (prog) gl.deleteProgram(prog);
    }
    this.gl = null;
  }
}
