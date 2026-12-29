// Real-time volumetric renderer for the reionization explainer (plain WebGL2, no libraries).
//
// Two volumes are ray-marched:
//   web    - periodic box from tools/reionization/make_volume.py: four density snapshots, the order in
//            which each cell is ionized, and the light field of the galaxies
//   nebula - procedural gas cloud(s) for the zoom-in on a forming galaxy and for the mergers, lit and
//            ionized by a central source whose light is attenuated by the gas in between
// Passes: volume (low-res, jittered) -> temporal resolve -> + galaxies and photon streaks (HDR) -> bloom -> film tone curve.

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D;
`;
const CAM = `
uniform vec3 uRo, uF, uR, uUp; uniform vec2 uTan, uShift; uniform float uDistN;
vec3 rayDir(vec2 ndc) { vec2 q = (ndc - uShift) * uTan; return normalize(uF + q.x * uR + q.y * uUp); }
// clip-space position of a point given relative to the camera
vec4 proj(vec3 rel) { float z = dot(rel, uF);
  return vec4(dot(rel, uR) / uTan.x + uShift.x * z, dot(rel, uUp) / uTan.y + uShift.y * z, 0.0, z); }
`;
// ---- gas cloud of a forming / merging galaxy, in units where the cloud radius is ~1
const NEB = `
uniform sampler3D uNoise;
uniform vec4 uBlob[4];            // xyz centre, w mass
uniform float uColl, uIonN, uTimeN;
float cloudD(vec3 p, bool fine) {
  float s = 0.0, e = 0.0;
  float R = mix(1.30, 0.80, uColl);
  for (int i = 0; i < 4; i++) { if (uBlob[i].w <= 0.0) continue;
    vec3 d = p - uBlob[i].xyz; d.y *= 1.0 + 0.45 * uColl;
    float r2 = dot(d, d) / (R * R * pow(uBlob[i].w, 0.66));
    float g = exp(-2.1 * r2); e += g; s += sqrt(uBlob[i].w) * g; }
  if (e < 0.012) return 0.0;
  float a = uTimeN * 0.035 / (0.5 + dot(p, p));       // modest net rotation only
  float ca = cos(a), sa = sin(a); p.xz = mat2(ca, -sa, sa, ca) * p.xz;
  vec4 n0 = texture(uNoise, p * 0.31 + vec3(0.13, 0.41, 0.0));
  vec3 q = p + (n0.gba - 0.5) * 0.55;                 // turbulent folding
  vec4 n1 = texture(uNoise, q * 0.62 + vec3(0.0, uTimeN * 0.003, 0.2));
  float n2 = texture(uNoise, q * 2.3 - vec3(uTimeN * 0.006, 0.0, 0.0)).r;
  float ridge = 1.0 - abs(2.0 * n1.g - 1.0);
  float f = 0.52 * n1.r + 0.33 * ridge * ridge + 0.26 * (n2 - 0.5) + 0.16 * n0.r;
  if (fine) { vec4 n3 = texture(uNoise, q * 6.7 + n1.gba * 0.35); f += 0.17 * (0.5 - abs(2.0 * n3.g - 1.0)) + 0.07 * (n3.r - 0.5); }
  float edge = mix(0.30, 0.44, uColl);
  float d = smoothstep(edge, edge + 0.42, f * (0.42 + 0.85 * sqrt(min(e, 1.0))));
  return d * d * s * mix(1.6, 9.0, uColl);
}
float cloud(vec3 p) { return cloudD(p, false); }
// ionized out to where the sources can keep up: the front lags behind dense gas
float ionizedN(float r, float tau) { return smoothstep(0.10, -0.10, r + 0.17 * tau - uIonN); }
`;

const FS_VOL = HEAD + CAM + NEB + `
uniform sampler3D uDens, uIon;
uniform vec2 uRes, uJit; uniform float uFrame, uGrowth, uQ, uStars, uGas, uFogD, uFog, uHot, uExpand, uNeb, uTime, uFlash;
uniform vec4 uClus[7]; uniform float uSrc; uniform int uSteps;
out vec4 o;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec4 snapW(float g) { float x = clamp(g, 0.0, 1.0) * 3.0;
  return max(1.0 - abs(vec4(0.0, 1.0, 2.0, 3.0) - x), 0.0); }
vec3 bb(float t) {                 // colour of hot plasma, t: 0 = ~3000 K, 1 = white-blue hot
  return mix(mix(vec3(1.0, 0.20, 0.035), vec3(1.0, 0.50, 0.17), smoothstep(0.0, 0.35, t)), vec3(0.86, 0.90, 1.0), smoothstep(0.35, 1.0, t)); }

vec3 marchWeb(vec3 ro, vec3 rd, float jit, float bright, inout float depth, inout float dw) {
  vec3 col = vec3(0.0); float T = 1.0, t = 0.012;
  vec4 w = snapW(uGrowth);
  for (int i = 0; i < uSteps; i++) {
    float ds = 0.0075 + 0.024 * float(i) / float(uSteps); ds *= 72.0 / float(uSteps);
    float tt = t + ds * jit; t += ds;
    vec3 p = ro + rd * tt;
    vec3 em = vec3(0.0); float sig = 0.0;
    float fade = exp(-1.1 * tt) * smoothstep(1.45, 0.9, tt) * smoothstep(0.03, 0.17, tt);
    if (fade > 0.003) {
      vec4 nz = texture(uNoise, p * 5.0);
      vec3 pp = p + (nz.gba - 0.5) * 0.010;           // sub-grid wisps
      float v = dot(texture(uDens, pp), w);
      if (v > 0.33) v += (texture(uNoise, p * 17.0).r - 0.5) * 0.16 * smoothstep(0.33, 0.6, v);
      float rho = exp2((v * 3.5 - 1.3) * 3.321928);
      float rc = rho / (1.0 + rho / 38.0);
      vec2 b = texture(uIon, pp).rg;
      float L = pow(b.g, 3.3333) * uStars;
      float wi = 0.014;
      float ion = uQ <= 0.0 ? 0.0 : smoothstep(wi, -wi, b.r - uQ);
      float fr = (uQ <= 0.0 || uQ >= 0.995) ? 0.0 : exp(-pow((b.r - uQ) / wi, 2.0));
      float r1 = pow(rc, 1.35);
      vec3 dm = mix(vec3(0.10, 0.07, 0.30), vec3(0.62, 0.50, 1.0), smoothstep(1.0, 25.0, rc)) * (0.070 * r1 + 0.02 * rc);
      // neutral hydrogen: a dim, absorbing haze, lit where galaxies are close
      vec3 amber = mix(vec3(0.52, 0.17, 0.05), vec3(1.0, 0.55, 0.22), smoothstep(0.8, 20.0, rc));
      vec3 neu = amber * (0.035 + 0.10 * rc + 0.055 * r1 + L * rc * 1.1);
      // ionized hydrogen: transparent, glowing only where it is dense
      vec3 hii = mix(vec3(0.05, 0.22, 0.70), vec3(0.62, 0.82, 1.0), smoothstep(1.0, 40.0, rc)) * (0.050 * rc + 0.055 * r1 + L * rc * 0.22);
      vec3 front = mix(vec3(0.16, 0.56, 1.0), vec3(1.0, 0.80, 0.52), smoothstep(0.7, 5.0, rc)) * (0.42 + 1.0 * pow(rc, 0.6));
      vec3 gas = mix(neu, hii, ion) + front * fr * 1.15;
      em = mix(dm, gas, uGas) * fade * 2.2;
      sig = mix(0.10 * rc, mix(1.7 + 1.5 * rc, 0.10 * rc, ion), uGas) * smoothstep(0.02, 0.2, tt);
    }
    if (uFog > 0.0) {                                 // opaque primordial plasma; clears outwards from the observer
      float f = uFog * smoothstep(uFogD - 0.10, uFogD + 0.12, tt);
      if (f > 0.001) {
        vec3 q = (ro * 0.5 + rd * tt) * uExpand;
        vec4 a = texture(uNoise, q * 0.7 + vec3(0.0, uTime * 0.005, 0.0));
        vec3 q2 = q + (a.gba - 0.5) * 0.45;
        float b2 = texture(uNoise, q2 * 1.9 + vec3(uTime * 0.010, 0.0, 0.0)).r;
        float b3 = texture(uNoise, q2 * 5.7 - vec3(0.0, 0.0, uTime * 0.016)).g;
        float n = 0.40 * a.r + 0.36 * b2 + 0.24 * (1.0 - abs(2.0 * b3 - 1.0)); n = smoothstep(0.34, 0.72, n);
        float s2 = f * (1.0 + 60.0 * n * n * n);
        em += bb(uHot * n * n * 1.05) * s2 * (0.03 + mix(0.62, 1.5, uHot) * n * n) * 0.85;
        sig += s2;
      }
    }
    float a = 1.0 - exp(-sig * ds);
    vec3 c = em * (sig > 1e-4 ? a / sig : ds);
    c *= T; col += c; float lum = dot(c, vec3(0.3, 0.6, 0.1)); depth += lum * tt; dw += lum;
    T *= 1.0 - a; if (T < 0.015) break;
  }
  return col * bright;
}

vec4 marchNeb(vec3 ro, vec3 rd, float jit, inout float depth, inout float dw) {
  float b = dot(ro, rd), c = dot(ro, ro) - 2.6 * 2.6, h = b * b - c;
  if (h < 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  h = sqrt(h); float t0 = max(-b - h, 0.0), t1 = -b + h;
  int N = uSteps; float ds = (t1 - t0) / float(N);
  vec3 col = vec3(0.0); float T = 1.0;
  float ph = 0.0;
  for (int i = 0; i < N; i++) {
    float t = t0 + (float(i) + jit) * ds;
    vec3 p = ro + rd * t;
    float d = cloudD(p, true);
    if (d < 0.002) continue;
    vec3 toL = uBlob[0].xyz - p; float r = length(toL); toL /= r;
    float tau = 0.0;                                  // gas column towards the central source
    float k = r / 4.0;
    if (uSrc > 0.0) for (int j = 0; j < 4; j++) tau += cloud(p + toL * k * (float(j) + 0.35 + 0.3 * jit)) * k;
    float ion = uIonN > 0.0 ? ionizedN(r, tau) : 0.0;
    float rim = ion * (1.0 - ion) * 4.0;
    float mu = dot(rd, toL); float hg = 0.35 + 0.65 * pow(max(mu, 0.0), 3.0) * 1.8;   // forward scattering
    float key = exp(-1.7 * cloud(p + vec3(0.13, 0.24, 0.10)));   // faint outside light gives the cloud form
    float att = exp(-tau * 1.5) / (0.09 + r * r) * uSrc * 0.55;
    vec3 amber = mix(vec3(0.62, 0.15, 0.035), vec3(1.0, 0.46, 0.15), smoothstep(0.0, 3.0, d));
    vec3 em = amber * d * (0.008 + 0.15 * key * key + 0.62 * att * hg);
    for (int j = 0; j < 7; j++) { if (uClus[j].w <= 0.0) continue; vec3 e = uClus[j].xyz - p; float e2 = dot(e, e);
      em += mix(amber, vec3(0.75, 0.82, 1.0), 0.18) * d * uClus[j].w * 0.020 / (0.006 + e2) * exp(-d * 0.35 * sqrt(e2) * 3.0); }
    vec3 hii = mix(vec3(0.06, 0.28, 0.85), vec3(0.50, 0.80, 1.0), smoothstep(0.3, 5.0, d)) * d * (0.11 + 0.17 * att);
    em = mix(em, hii, ion) + vec3(1.0, 0.52, 0.20) * rim * d * 0.40;
    float sig = d * mix(3.6, 0.55, ion);
    float a = 1.0 - exp(-sig * ds);
    vec3 cc = T * em * (sig > 1e-4 ? a / sig : ds) * 2.0;
    col += cc; float lum = dot(cc, vec3(0.3, 0.6, 0.1)); depth += lum * t; dw += lum;
    T *= 1.0 - a; if (T < 0.012) break;
  }
  return vec4(col, T);
}

void main() {
  vec2 ndc = (gl_FragCoord.xy + uJit) / uRes * 2.0 - 1.0;
  vec3 rd = rayDir(ndc);
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  float depth = 0.0, dw = 0.0, dn = 0.0, dnw = 0.0;
  vec4 n = vec4(0.0, 0.0, 0.0, 1.0);
  if (uNeb > 0.004) n = marchNeb(-uF * uDistN, rd, jit, dn, dnw);
  vec3 col = vec3(0.0);
  float wb = 1.0 - uNeb;
  if (wb > 0.002) col = marchWeb(uRo, rd, jit, wb, depth, dw);
  col = col * mix(1.0, n.a, uNeb) + n.rgb * uNeb;
  float dep = uNeb > 0.5 ? (dnw > 1e-4 ? dn / dnw : uDistN) : (dw > 1e-5 ? depth / dw : 0.6);
  col += bb(1.0) * uFlash;
  o = vec4(min(col, 60.0), dep);
}`;

const VS_TRI = HEAD + `void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

const FS_TAA = HEAD + CAM + `
uniform sampler2D uCur, uHist; uniform vec2 uRes, uJit; uniform float uNeb, uReset;
uniform vec3 pRo, pF, pR, pUp; uniform vec2 pShift; uniform float pDistN;
out vec4 o;
void main() {
  vec2 cs = vec2(textureSize(uCur, 0)), at = gl_FragCoord.xy / uRes * cs - uJit;   // position in marched pixels
  ivec2 c = ivec2(floor(at)), lim = ivec2(cs) - 1;
  vec3 m = vec3(0.0), m2 = vec3(0.0), cur = vec3(0.0); float dep = 0.0, ws = 0.0, near = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 i = c + ivec2(x, y);
    vec4 q = texelFetch(uCur, clamp(i, ivec2(0), lim), 0); vec3 s = q.rgb / (1.0 + q.rgb); m += s; m2 += s * s; dep += q.a;
    vec2 d = vec2(i) + 0.5 - at; float d2 = dot(d, d), w = exp(-2.6 * d2); cur += s * w; ws += w; near = min(near, d2); }
  m /= 9.0; m2 = sqrt(max(m2 / 9.0 - m * m, 0.0)); dep /= 9.0; cur /= ws;
  vec3 rd = rayDir(gl_FragCoord.xy / uRes * 2.0 - 1.0);
  bool nb = uNeb > 0.5;
  vec3 rel = (nb ? -uF * uDistN + pF * pDistN : uRo - pRo) + rd * dep;
  float z = dot(rel, pF);
  vec2 uv = vec2(dot(rel, pR) / (uTan.x * z), dot(rel, pUp) / (uTan.y * z)) + pShift; uv = uv * 0.5 + 0.5;
  float k = 0.13 * exp(-1.6 * near) + 0.012;
  if (uReset > 0.5 || z <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { k = 1.0; }
  vec3 h = texture(uHist, uv).rgb; h = h / (1.0 + h);
  h = clamp(h, m - 1.9 * m2 - 0.004, m + 1.9 * m2 + 0.004);
  vec3 r = mix(h, cur, k); if (k > 0.9) r = cur;
  o = vec4(r / max(1.0 - r, 1e-3), 1.0);
}`;

const FS_COPY = HEAD + `uniform sampler2D uTex; uniform vec2 uRes; out vec4 o;
void main(){                                            // bicubic-ish upsample (4 bilinear taps)
  vec2 ts = vec2(textureSize(uTex, 0)), uv = gl_FragCoord.xy / uRes * ts - 0.5, f = fract(uv), i = floor(uv);
  vec2 a = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0,
       b = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, d = f * f * f / 6.0, c = 1.0 - a - b - d;
  vec2 s0 = a + b, s1 = c + d, p0 = (i - 0.5 + b / s0) / ts, p1 = (i + 1.5 + d / s1) / ts;
  o = vec4((texture(uTex, p0).rgb * s0.x + texture(uTex, vec2(p1.x, p0.y)).rgb * s1.x) * s0.y
         + (texture(uTex, vec2(p0.x, p1.y)).rgb * s0.x + texture(uTex, p1).rgb * s1.x) * s1.y, 1.0); }`;

// ---- galaxies of the web, and the star clusters of the zoom-in
const VS_GAL = HEAD + CAM + NEB + `
layout(location = 0) in vec4 aPos;     // xyz, mass        (nebula: xyz offset, birth time)
layout(location = 1) in vec4 aAux;     // rank, spikes, seed, blob index (-1 = web galaxy)
uniform vec2 uRes; uniform float uStars, uStarN, uNeb, uTime, uQ, uCore;
out vec2 vP; out vec3 vC; flat out float vS, vA; flat out vec3 vE;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; vP = c; vS = aAux.y;
  float px = 0.0, I = 0.0; vec3 rel; vC = vec3(1.0);
  if ((aAux.w >= 0.0) ? (uNeb < 0.004 || uBlob[int(max(aAux.w, 0.0))].w <= 0.0) : (aAux.w > -1.5 && uNeb > 0.996)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float sd = fract(aAux.z * 91.7), an = sd * 6.2831853; vE = vec3(cos(an), sin(an), 0.0);   // orientation, axis ratio
  if (aAux.w < -1.5) {                                   // deep field: very distant galaxies, seen through clear space only
    rel = aPos.xyz * 4.0; vE.z = 0.22 + 0.75 * fract(aAux.z * 37.3);
    I = uStars * mix(0.55 * smoothstep(0.5, 1.0, uQ), 1.0, uNeb);
    px = uRes.y * (0.0032 + 0.0240 * pow(aPos.w, 9.0));
    vC = mix(mix(vec3(0.62, 0.78, 1.0), vec3(1.0, 0.93, 0.82), smoothstep(0.0, 0.5, aAux.z)), vec3(1.0, 0.50, 0.26), smoothstep(0.55, 1.0, aAux.z)) * (0.35 + 1.5 * aAux.x * aAux.x) * (0.8 + 1.4 * pow(aPos.w, 9.0));
  } else if (aAux.w < 0.0) {
    rel = fract(aPos.xyz - uRo + 0.5) - 0.5; float d = length(rel);
    float on = smoothstep(aAux.x * 0.8, aAux.x * 0.8 + 0.2, uStars) * mix(1.0, 0.0, uNeb);
    float m = pow(aPos.w, 0.42);
    I = on * exp(-1.5 * d) * smoothstep(0.5, 0.40, d) * smoothstep(mix(0.03, 0.12, uNeb), mix(0.10, 0.20, uNeb), d);
    px = uRes.y * (0.0022 + 0.0062 * m) * (0.35 / (d + 0.10)) * (aAux.y > 0.0 ? 8.0 : 2.4);
    if (aAux.y <= 0.0) { vE.z = 0.30 + 0.6 * fract(aAux.z * 37.3); px *= 1.7; }
    vC = mix(vec3(1.0, 0.80, 0.60), vec3(0.72, 0.84, 1.0), aAux.z) * (1.5 + 24.0 * m * m);
    if (aAux.x < 0.012) vC *= vec3(1.0, 0.86, 1.12);
  } else {
    int b = int(aAux.w); vec3 q = uBlob[b].xyz + aPos.xyz * pow(max(uBlob[b].w, 0.001), 0.4);
    rel = q + uF * uDistN;
    float L = length(rel), tau = 0.0; vec3 v = rel / L;       // dust in front of the star
    for (int i = 0; i < 6; i++) tau += cloud(q - v * (float(i) + 0.5) * 0.24) * 0.24;
    bool core = aAux.y > 0.0;
    I = uNeb * (core ? uCore * step(0.001, uBlob[b].w) : smoothstep(aPos.w, aPos.w + 0.05, uStarN) * step(0.001, uBlob[b].w))
        * exp(-tau * (core ? 0.75 : 1.7));
    px = uRes.y * (core ? 0.13 : 0.0020 + 0.0042 * pow(aAux.z, 6.0)) * (2.2 / L);
    vC = core ? vec3(1.0, 0.90, 0.98) * 5.0 : mix(vec3(1.0, 0.78, 0.56), vec3(0.66, 0.80, 1.0), step(0.25, aAux.z)) * (0.5 + 7.0 * pow(aAux.z, 7.0));
  }
  px = max(px, 2.0); vA = I;
  vec4 h = proj(rel); gl_Position = h;
  if (h.w <= 0.001 || I < 0.002) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_Position.xy += c * px / uRes * h.w;
}`;
const FS_GAL = HEAD + `in vec2 vP; in vec3 vC; flat in float vS, vA; flat in vec3 vE; out vec4 o;
void main() {
  float r2 = dot(vP, vP); if (r2 > 1.0) discard;
  float r = sqrt(r2), a;
  if (vS > 0.0) {                                        // bright sources: hexagonal-mirror diffraction spikes
    a = 1.3 * exp(-r2 * 420.0) + 0.05 * exp(-r2 * 40.0);
    for (int k = 0; k < 4; k++) { float th = k < 3 ? 0.5236 + 1.0472 * float(k) : 0.0; vec2 u = vec2(cos(th), sin(th));
      float al = abs(dot(vP, u)), ac = abs(dot(vP, vec2(-u.y, u.x)));
      a += (k < 3 ? 0.34 : 0.10) * vS * exp(-ac * 60.0) * exp(-al * 5.0) * (1.0 - r); }
  } else if (vE.z > 0.0) {                               // inclined disc with a bright bulge
    vec2 q = vec2(dot(vP, vE.xy), dot(vP, vec2(-vE.y, vE.x)) / vE.z); float e = length(q);
    if (e > 1.0) discard; a = (0.75 * exp(-e * 4.2) + 1.6 * exp(-dot(vP, vP) * 90.0)) * (1.0 - e);
  } else a = exp(-r2 * 9.0) * (1.0 - r2);
  o = vec4(vC * a * vA, 1.0);
}`;

// ---- ionizing photons: only drawn while they are inside ionized gas, absorbed at the front
const VS_PH = HEAD + CAM + NEB + `
layout(location = 0) in vec4 aPos;     // origin xyz, phase
layout(location = 1) in vec4 aDir;     // direction xyz, kind (0 web, 1 nebula)
uniform sampler3D uIon; uniform vec2 uRes; uniform float uTime, uQ, uNeb, uPhot, uSrc;
out float vT, vX, vA;
void main() {
  float e = float(gl_VertexID & 1), side = float(gl_VertexID >> 1) * 2.0 - 1.0; vT = e; vX = side; vA = 0.0;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  bool nb = aDir.w > 0.5; vec3 org; float smax = 0.0, S, len;
  if (nb) {
    if (uNeb < 0.5 || uPhot <= 0.0 || uIonN <= 0.0) return;
    org = uBlob[0].xyz; float tau = 0.0, ds = 0.055; S = 2.2; len = 0.30;
    for (int i = 0; i < 40; i++) { float s = (float(i) + 0.5) * ds; tau += cloud(org + aDir.xyz * s) * ds;
      if (ionizedN(s, tau) < 0.55) break; smax = s; }
  } else {
    if (uNeb > 0.5 || uQ <= 0.0 || uQ >= 0.995) return;
    org = fract(aPos.xyz - uRo + 0.5) - 0.5; S = 0.13; len = 0.035;
    for (int i = 0; i < 28; i++) { float s = (float(i) + 0.5) * S / 28.0;
      if (texture(uIon, uRo + org + aDir.xyz * s).r > uQ - 0.016) break; smax = s; }
  }
  if (smax < 0.02) return;
  float head = fract(uTime * (nb ? 0.42 : 0.38) + aPos.w) * S;
  float h2 = min(head, smax), t2 = clamp(head - len, 0.0, smax);
  if (h2 - t2 < 1e-4) return;
  vec3 off = nb ? uF * uDistN : vec3(0.0);
  vec4 A = proj(org + off + aDir.xyz * t2), B = proj(org + off + aDir.xyz * h2);
  if (A.w < 0.01 || B.w < 0.01) return;
  vec2 a = A.xy / A.w * uRes, b = B.xy / B.w * uRes, d = b - a; float L = length(d); if (L < 0.5) return;
  d /= L; vec4 P = e > 0.5 ? B : A; float wpx = uRes.y * (nb ? 0.0022 : 0.0019);
  gl_Position = vec4(P.xy + vec2(-d.y, d.x) * side * wpx / uRes * P.w, 0.0, P.w);
  float dist = P.w;
  vA = smoothstep(0.0, 0.08 * S, head) * (nb ? uPhot * uNeb : exp(-2.2 * dist) * smoothstep(0.03, 0.10, dist) * (1.0 - uNeb) * smoothstep(0.55, 0.4, dist));
  vA *= 1.0 - 0.7 * smoothstep(0.55, 1.0, head / S);
}`;
const FS_PH = HEAD + `in float vT, vX, vA; out vec4 o;
void main(){ float a = exp(-vX * vX * 7.0) * vT * vT * vA; o = vec4(vec3(1.0, 0.88, 0.62) * a * 1.3, 1.0); }`;

const FS_DOWN = HEAD + `uniform sampler2D uTex; uniform vec2 uRes; uniform float uFirst; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy / uRes, t = 1.0 / vec2(textureSize(uTex, 0)); vec3 s = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
    vec3 c = texture(uTex, uv + vec2(x, y) * t * 1.5).rgb; if (uFirst > 0.5) c = min(c, 24.0) ; s += c * w; }
  o = vec4(s / 16.0, 1.0); }`;
const FS_UP = HEAD + `uniform sampler2D uTex; uniform vec2 uRes; uniform float uGain; out vec4 o;
void main(){ vec2 uv = gl_FragCoord.xy / uRes, t = 1.0 / vec2(textureSize(uTex, 0)); vec3 s = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
    s += texture(uTex, uv + vec2(x, y) * t).rgb * w; }
  o = vec4(s / 16.0 * uGain, 1.0); }`;
const FS_FINAL = HEAD + `uniform sampler2D uTex, uBloom; uniform vec2 uRes; uniform float uFrame, uExp; out vec4 o;
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 film(vec3 x){                                      // ACES fit (Hill), keeps hot cores from clipping to flat colour
  const mat3 A = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 B = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  x = A * x; x = (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081); return clamp(B * x, 0.0, 1.0); }
void main(){ vec2 uv = gl_FragCoord.xy / uRes, c = uv - 0.5;
  vec2 px = 1.0 / uRes; vec3 x = texture(uTex, uv).rgb;
  vec3 a = texture(uTex, uv + vec2(px.x, 0.0)).rgb, b = texture(uTex, uv - vec2(px.x, 0.0)).rgb, d = texture(uTex, uv + vec2(0.0, px.y)).rgb, e = texture(uTex, uv - vec2(0.0, px.y)).rgb;
  vec3 lo = min(min(a, b), min(d, e)), hi = max(max(a, b), max(d, e));
  x = clamp(x + (x - 0.25 * (a + b + d + e)) * 0.9, min(lo, x) * 0.9, max(hi, x) * 1.1);   // local-contrast sharpening
  x += texture(uBloom, uv).rgb * 0.15;
  x = max(x - 0.006, 0.0); x *= uExp * (1.0 - 0.95 * dot(c, c));
  x = pow(film(x), vec3(1.0 / 2.2));
  x += (hash(gl_FragCoord.xy + fract(uFrame * 0.137) * 977.0) - 0.5) * 0.022;
  o = vec4(x, 1.0); }`;

// ------------------------------------------------------------------ helpers
async function gunzip(url, onBytes) {
  const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status);
  const count = new TransformStream({ transform(c, k) { onBytes(c.byteLength); k.enqueue(c); } });
  return new Uint8Array(await new Response(r.body.pipeThrough(count).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
// planar, differenced along x -> interleaved
function interleave(a, ch) { const n = a.length / ch, o = new Uint8Array(a.length);
  for (let c = 0; c < ch; c++) { let v = 0; for (let i = 0, j = c, b = c * n; i < n; i++, j += ch) o[j] = v = (v + a[b + i]) & 255; } return o; }

// tileable gradient-noise fBm; four decorrelated channels
function makeNoise(n, seed) {
  let s = seed; const rnd = () => ((s = Math.imul(s ^ s >>> 15, 2246822519) + 0x9E3779B9 | 0) >>> 0) / 4294967296;
  const out = new Uint8Array(n ** 3 * 4);
  for (let c = 0; c < 4; c++) {
    const v = new Float32Array(n ** 3); let amp = 1;
    for (let P = 4; P <= 32; P *= 2, amp *= 0.52) {
      const g = new Float32Array(P ** 3 * 3); for (let i = 0; i < P ** 3; i++) { const z = 2 * rnd() - 1, a = 6.2831853 * rnd(), q = Math.sqrt(1 - z * z);
        g[3 * i] = q * Math.cos(a); g[3 * i + 1] = q * Math.sin(a); g[3 * i + 2] = z; }
      const ix = new Int32Array(n), fx = new Float32Array(n), ux = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i + 0.5) / n * P; ix[i] = x | 0; const f = fx[i] = x - ix[i]; ux[i] = f * f * f * (f * (f * 6 - 15) + 10); }
      const G = (x, y, z, a, b, d) => { const i = 3 * (((z % P) * P + (y % P)) * P + (x % P)); return g[i] * a + g[i + 1] * b + g[i + 2] * d; };
      for (let z = 0, o = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, o++) {
        const X = ix[x], Y = ix[y], Z = ix[z], a = fx[x], b = fx[y], d = fx[z], u = ux[x], w = ux[y], t = ux[z];
        const x0 = G(X, Y, Z, a, b, d), x1 = G(X + 1, Y, Z, a - 1, b, d), x2 = G(X, Y + 1, Z, a, b - 1, d), x3 = G(X + 1, Y + 1, Z, a - 1, b - 1, d);
        const y0 = G(X, Y, Z + 1, a, b, d - 1), y1 = G(X + 1, Y, Z + 1, a - 1, b, d - 1), y2 = G(X, Y + 1, Z + 1, a, b - 1, d - 1), y3 = G(X + 1, Y + 1, Z + 1, a - 1, b - 1, d - 1);
        const p = x0 + (x1 - x0) * u, q = x2 + (x3 - x2) * u, r = y0 + (y1 - y0) * u, e = y2 + (y3 - y2) * u;
        const f = p + (q - p) * w, h = r + (e - r) * w; v[o] += amp * (f + (h - f) * t); }
    }
    for (let i = 0; i < v.length; i++) out[4 * i + c] = Math.max(0, Math.min(255, 127.5 + v[i] * 150));
  }
  return out;
}

export async function createRenderer(canvas, base, { onProgress = () => {}, scale = 0 } = {}) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('WebGL2 with float targets is not available');
  const mobile = innerWidth < 700, TOTAL = mobile ? 2902775 : 15891785; let got = 0; const tick = n => { got += n; onProgress(Math.min(1, got / TOTAL)); };
  const [dens, ion, meta] = await Promise.all([gunzip(base + (mobile ? 'density_small.bin' : 'density.bin'), tick), gunzip(base + 'ion.bin', tick), fetch(base + 'galaxies.json').then(r => r.json())]);
  const cube = (a, ch) => Math.round(Math.cbrt(a.length / ch)), GAL = meta.galaxies;

  // programs
  const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const program = (vs, fs) => { const p = gl.createProgram(), a = compile(gl.VERTEX_SHADER, vs), b = compile(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error([gl.getShaderInfoLog(a), gl.getShaderInfoLog(b), gl.getProgramInfoLog(p)].join('\n'));
    const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const nm = gl.getActiveUniform(p, i).name; u[nm.replace('[0]', '')] = gl.getUniformLocation(p, nm); }
    return { p, u }; };
  const P = { vol: program(VS_TRI, FS_VOL), taa: program(VS_TRI, FS_TAA), copy: program(VS_TRI, FS_COPY), gal: program(VS_GAL, FS_GAL), ph: program(VS_PH, FS_PH),
              down: program(VS_TRI, FS_DOWN), up: program(VS_TRI, FS_UP), fin: program(VS_TRI, FS_FINAL) };

  // 3D textures
  const tex3 = (unit, ifmt, fmt, size, data) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_3D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage3D(gl.TEXTURE_3D, 0, ifmt, size, size, size, 0, fmt, gl.UNSIGNED_BYTE, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.REPEAT); };
  const dN = cube(dens, 4), iN = cube(ion, 2), D = interleave(dens, 4), B = interleave(ion, 2);
  tex3(0, gl.RGBA8, gl.RGBA, dN, D); tex3(1, gl.RG8, gl.RG, iN, B);
  const wrap = (v, m) => ((Math.floor(v * m) % m) + m) % m;
  const at = (a, m, ch, k, x) => a[((wrap(x[2], m) * m + wrap(x[1], m)) * m + wrap(x[0], m)) * ch + k] / 255;
  const ionizedAt = x => at(B, iN, 2, 0, x), densityAt = x => at(D, dN, 4, 3, x); tex3(2, gl.RGBA8, gl.RGBA, 64, makeNoise(64, 90210));

  // instances
  let sd = 77; const rnd = () => { sd = sd + 0x6D2B79F5 | 0; let t = Math.imul(sd ^ sd >>> 15, 1 | sd); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const gs = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.2831853 * rnd());
  const dir = () => { const z = 2 * rnd() - 1, a = 6.2831853 * rnd(), q = Math.sqrt(1 - z * z); return [q * Math.cos(a), q * Math.sin(a), z]; };
  const g0 = [], g1 = [];
  GAL.forEach((g, i) => { g0.push(g[0], g[1], g[2], g[3]); g1.push(i / GAL.length, i < 12 ? 1 : 0, rnd(), -1); });
  for (let i = 0; i < (mobile ? 1400 : 4200); i++) { const d = dir(); g0.push(...d, rnd()); g1.push(rnd(), 0, rnd(), -2); }
  const clus = Array.from({ length: 7 }, () => { const d = dir(), r = 0.16 + 0.36 * rnd(); return { p: [d[0] * r, d[1] * r * 0.6, d[2] * r], b: 0.05 + 0.75 * rnd(), s: 0.035 + 0.05 * rnd() }; });
  for (let b = 0; b < 4; b++) for (let i = 0; i < (b ? 900 : 2400); i++) {
    const c = rnd() < 0.72 ? clus[rnd() * 7 | 0] : null, r = 0.42 * Math.sqrt(-Math.log(1 - rnd() * 0.95));
    const p = c ? c.p.map(v => v + gs() * c.s) : dir().map((v, k) => v * r * (k === 1 ? 0.6 : 1));
    g0.push(...p, Math.min(0.94, c ? c.b + 0.1 * rnd() : 0.15 + 0.75 * rnd())); g1.push(1, 0, rnd(), b); }
  for (let b = 0; b < 4; b++) { g0.push(0, 0, 0, 0); g1.push(0, b ? 0.35 : 0.8, 1, b); }
  const q0 = [], q1 = [];
  for (let i = 0; i < 60 * 44; i++) { const g = GAL[i % 60]; q0.push(g[0], g[1], g[2], rnd()); q1.push(...dir(), 0); }
  for (let i = 0; i < 260; i++) { q0.push(0, 0, 0, rnd()); q1.push(...dir(), 1); }
  const vao = (a, b) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); [a, b].forEach((d, i) => { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(d), gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(i, 1); });
    gl.bindVertexArray(null); return { v, n: a.length / 4 }; };
  const galV = vao(g0, g1), phV = vao(q0, q1), empty = gl.createVertexArray();

  // render targets
  const target = (w, h) => { const t = gl.createTexture(), f = gl.createFramebuffer(); gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return { t, f, w, h }; };
  const free = r => r && (gl.deleteTexture(r.t), gl.deleteFramebuffer(r.f));
  let W = 0, H = 0, vs = scale || (innerWidth < 700 ? 0.38 : 0.45), rt = {}, reset = true, frame = 0, prev = null;
  const steps = mobile ? 44 : 60;
  function allocVol() { ['cur', 'a', 'b'].forEach(k => { free(rt[k]); const q = k === 'cur' ? vs : Math.min(1, vs * 2); rt[k] = target(Math.max(8, Math.round(W * q)), Math.max(8, Math.round(H * q))); }); reset = true; }
  function resize(w, h, dpr) { const r = Math.min(dpr, 1.5, Math.sqrt(1.7e6 / (w * h))); w = Math.max(16, Math.round(w * r)); h = Math.max(16, Math.round(h * r)); if (w === W && h === H) return;
    W = canvas.width = w; H = canvas.height = h; free(rt.hdr); rt.hdr = target(W, H); (rt.bl || []).forEach(free); rt.bl = [];
    for (let i = 0, a = W >> 1, b = H >> 1; i < 6 && a > 7 && b > 7; i++, a >>= 1, b >>= 1) rt.bl.push(target(a, b)); allocVol(); }

  const bind = (o, dst) => { gl.useProgram(o.p); gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.f : null); gl.viewport(0, 0, dst ? dst.w : W, dst ? dst.h : H);
    gl.uniform2f(o.u.uRes, dst ? dst.w : W, dst ? dst.h : H); return o.u; };
  const tex2 = (loc, unit, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc, unit); };
  const tri = () => { gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  const f1 = (u, o) => { for (const k in o) if (u[k] !== undefined) gl.uniform1f(u[k], o[k]); };

  // cam: {ro, f, r, u, tan:[x,y], shift:[x,y], distN}   s: scalars, blobs: Float32Array(16), clusW: number
  const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
  function render(cam, s) {
    const jx = halton(frame % 16 + 1, 2) - 0.5, jy = halton(frame % 16 + 1, 3) - 0.5;
    const setCam = u => { gl.uniform3fv(u.uRo, cam.ro); gl.uniform3fv(u.uF, cam.f); gl.uniform3fv(u.uR, cam.r); gl.uniform3fv(u.uUp, cam.u);
      gl.uniform2fv(u.uTan, cam.tan); gl.uniform2fv(u.uShift, cam.shift); gl.uniform1f(u.uDistN, cam.distN); };
    const setCommon = u => { setCam(u); if (u.uDens) gl.uniform1i(u.uDens, 0); if (u.uIon) gl.uniform1i(u.uIon, 1); if (u.uNoise) gl.uniform1i(u.uNoise, 2);
      if (u.uBlob) gl.uniform4fv(u.uBlob, s.blobs); f1(u, s.f); };
    frame++;
    gl.disable(gl.BLEND);
    let u = bind(P.vol, rt.cur); setCommon(u); gl.uniform2f(u.uJit, jx, jy); gl.uniform1f(u.uFrame, frame % 1024); gl.uniform1i(u.uSteps, steps);
    gl.uniform4fv(u.uClus, clus.flatMap(c => [...c.p, Math.max(0, Math.min(1, (s.f.uStarN - c.b) / 0.12)) * s.clus])); tri();
    // temporal resolve
    const jump = !prev || s.cut; const pc = prev || cam;
    u = bind(P.taa, rt.b); setCam(u); gl.uniform2f(u.uJit, jx, jy); tex2(u.uCur, 3, rt.cur.t); tex2(u.uHist, 4, rt.a.t);
    gl.uniform3fv(u.pRo, pc.ro); gl.uniform3fv(u.pF, pc.f); gl.uniform3fv(u.pR, pc.r); gl.uniform3fv(u.pUp, pc.u); gl.uniform2fv(u.pShift, pc.shift);
    f1(u, { pDistN: pc.distN, uNeb: s.f.uNeb, uReset: reset || jump ? 1 : 0 }); tri(); reset = false;
    [rt.a, rt.b] = [rt.b, rt.a]; prev = { ro: [...cam.ro], f: [...cam.f], r: [...cam.r], u: [...cam.u], shift: [...cam.shift], distN: cam.distN };
    // full-resolution HDR frame
    u = bind(P.copy, rt.hdr); tex2(u.uTex, 3, rt.a.t); tri();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    for (const [pr, v] of [[P.gal, galV], [P.ph, phV]]) { u = bind(pr, rt.hdr); setCommon(u); gl.bindVertexArray(v.v); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, v.n); }
    gl.disable(gl.BLEND);
    // bloom
    rt.bl.forEach((d, i) => { u = bind(P.down, d); tex2(u.uTex, 3, i ? rt.bl[i - 1].t : rt.hdr.t); gl.uniform1f(u.uFirst, i ? 0 : 1); tri(); });
    gl.enable(gl.BLEND); for (let i = rt.bl.length - 1; i > 0; i--) { u = bind(P.up, rt.bl[i - 1]); tex2(u.uTex, 3, rt.bl[i].t); gl.uniform1f(u.uGain, 0.85); tri(); } gl.disable(gl.BLEND);
    u = bind(P.fin, null); tex2(u.uTex, 3, rt.hdr.t); tex2(u.uBloom, 4, rt.bl[0].t); f1(u, { uFrame: frame % 1024, uExp: s.exposure }); tri();
  }

  // keep the frame rate up by trading volume resolution
  let ema = 0, hold = 0, before = 0, wait = 0;
  function adapt(ms) {                                  // keeps 25+ fps; tries more detail and takes it back if that costs frames
    if (scale || ms > 200) return; ema = ema ? ema + (ms - ema) * 0.08 : ms; if (++hold < 60) return; hold = 0;
    let nv = vs;
    if (before && ema > before * 1.18) { nv = vs / 1.15; wait = 20; }
    else if (ema > 40) { nv = vs * 0.85; wait = 8; }
    before = 0;
    if (nv === vs && wait-- <= 0 && ema < 36) { nv = vs * 1.15; before = ema; }
    nv = Math.max(mobile ? 0.26 : 0.30, Math.min(mobile ? 0.55 : 1.0, nv));
    if (Math.abs(nv - vs) > 0.01) { vs = nv; allocVol(); } else before = 0; }
  return { gl, render, resize, adapt, galaxies: GAL, clusters: clus, ionizedAt, densityAt, info: () => ({ W, H, vs: +vs.toFixed(2), ms: +ema.toFixed(1) }) };
}
