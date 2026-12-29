"""Bake the 3D fields used by static/reionization/cinematic.html.

A small particle-mesh N-body run (192^3 particles, 64 Mpc/h, EdS growth) gives four density
snapshots; an excursion-set calculation on the last one gives the order in which each cell is
ionized (inside-out, from the sources). Schematic: the last snapshot is evolved further than
z~6 so that the cosmic web is easy to see.

    python make_volume.py OUTDIR        # needs numpy, scipy; one to two minutes
"""
import gzip, json, sys, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from scipy import fft, ndimage

out = sys.argv[1]
N, L = 192, 64.0
rng = np.random.default_rng(11)
t0 = time.time()
W = 4
k1 = 2 * np.pi * np.fft.fftfreq(N, 1 / N)
kz = 2 * np.pi * np.fft.rfftfreq(N, 1 / N)
KX, KY, KZ = np.meshgrid(k1, k1, kz, indexing="ij")          # box = 1
K2 = KX**2 + KY**2 + KZ**2
K2[0, 0, 0] = 1
rf = lambda a: fft.rfftn(a, workers=W)
irf = lambda a: fft.irfftn(a, s=(N,) * 3, workers=W)


def power(k):  # BBKS, h/Mpc, unnormalised
    q = k / 0.21
    T = np.log(1 + 2.34 * q) / (2.34 * q) * (1 + 3.89 * q + (16.1 * q) ** 2 + (5.46 * q) ** 3 + (6.71 * q) ** 4) ** -0.25
    return k**0.96 * T**2


def sigma8_norm():
    k = np.logspace(-4, 2, 4000)
    x = 8 * k
    w = 3 * (np.sin(x) - x * np.cos(x)) / x**3
    return 0.81**2 / np.trapezoid(power(k) * (w * k) ** 2 / (2 * np.pi**2), k)


kh = np.sqrt(K2) / L
dk = rf(rng.standard_normal((N,) * 3)) * np.sqrt(sigma8_norm() * power(kh) * N**3 / L**3)
dk[0, 0, 0] = 0
dk *= 1.28                                                    # EdS growth D=a -> approx LCDM normalisation offset
psi = [irf(1j * k * dk / K2).astype(np.float32) for k in (KX, KY, KZ)]
q = np.stack(np.meshgrid(*[(np.arange(N) + 0.5) / N] * 3, indexing="ij")).astype(np.float32)


def deposit(x, n=N):
    p = (x.reshape(3, -1) * n - 0.5)
    i = np.floor(p).astype(np.int32)
    f = p - i
    rho = np.zeros(n**3)
    for c in range(8):
        o = [(c >> b) & 1 for b in range(3)]
        w = 1.0
        for a in range(3):
            w = w * (f[a] if o[a] else 1 - f[a])
        ii = [(i[a] + o[a]) % n for a in range(3)]
        rho += np.bincount((ii[0] * n + ii[1]) * n + ii[2], w, n**3)
    return (rho * n**3 / p.shape[1]).reshape((n,) * 3)


def accel(x):
    d = rf(deposit(x)) / K2
    d[0, 0, 0] = 0
    p = x.reshape(3, -1) * N - 0.5
    g = list(ThreadPoolExecutor(3).map(lambda k: ndimage.map_coordinates(
        irf(1.5j * k * d).astype(np.float32), p, order=1, mode="grid-wrap"), (KX, KY, KZ)))
    return np.stack(g).reshape(x.shape)


snaps_a = [0.055, 0.14, 0.24, 0.40]
a = 0.05
disp = a * np.stack(psi)
mom = a**1.5 * np.stack(psi)
dens = []


def smooth_density(disp):
    """Interpolate the displacement field between particles: 8x more tracers, no lattice noise."""
    def sub(c):
        d = disp
        for ax in range(3):
            if (c >> ax) & 1:
                d = 0.5 * (d + np.roll(d, -1, ax + 1))
        off = np.array([((c >> ax) & 1) * 0.5 / N for ax in range(3)], np.float32)[:, None, None, None]
        return deposit(q + off + d)
    return sum(ThreadPoolExecutor(4).map(sub, range(8))) / 8


edges = [0.05]
for s, n in zip(snaps_a, (1, 7, 7, 9)):
    edges += list(np.geomspace(edges[-1], s, n + 1)[1:])
g = accel(q + disp)
for a0, a1 in zip(edges[:-1], edges[1:]):
    am = np.sqrt(a0 * a1)
    mom = mom + g * 2 * (am**0.5 - a0**0.5)
    disp = disp + mom * 2 * (a0**-0.5 - a1**-0.5)
    g = accel(q + disp)
    mom = mom + g * 2 * (a1**0.5 - am**0.5)
    if any(abs(a1 - s) < 1e-9 for s in snaps_a):
        dens.append(smooth_density(disp))
        print(f"a={a1:.3f} rms={dens[-1].std():.2f} max={dens[-1].max():.0f} t={time.time()-t0:.0f}s", flush=True)

rho = dens[-1]
# ---- sources: collapsed gas
src = np.clip(ndimage.gaussian_filter(rho, 1.2, mode="wrap") - 7, 0, None)
sk, rk = rf(src), rf(rho)
kk = np.sqrt(K2)
need = np.full((N,) * 3, np.inf)                              # smallest efficiency that ionizes each cell
for R in np.geomspace(1.0 / N, 0.22, 16):
    x = kk * R
    w = np.where(x < 1e-4, 1, 3 * (np.sin(x) - x * np.cos(x)) / np.maximum(x, 1e-4) ** 3)
    w[0, 0, 0] = 1
    E, M = irf(sk * w), irf(rk * w)
    M = np.maximum(M, 0.02)                                   # top-hat ringing can go slightly negative
    need = np.minimum(need, np.where(E > 1e-3 * src.mean(), M / np.maximum(E, 1e-9), np.inf))
need = ndimage.gaussian_filter(np.log(np.minimum(need, np.nanmax(need[np.isfinite(need)]))), 1.0, mode="wrap")
tion = np.empty(N**3)
tion[np.argsort(need.ravel())] = (np.arange(N**3) + 0.5) / N**3   # = ionized volume fraction at which it is ionized
tion = tion.reshape((N,) * 3)
assert np.isfinite(need).all()

# ---- light field of the sources (softened inverse square, with some absorption)
xx = np.minimum(np.arange(N), N - np.arange(N)) / N
r2 = xx[:, None, None] ** 2 + xx[None, :, None] ** 2 + xx[None, None, :] ** 2
light = np.maximum(irf(sk * rf(np.exp(-np.sqrt(r2) / 0.12) / (r2 + (1.0 / N) ** 2))), 0)
light /= np.percentile(light, 99.9)

# ---- galaxies
sm = ndimage.gaussian_filter(rho, 1.3, mode="wrap")
pk = np.argwhere((sm == ndimage.maximum_filter(sm, 7, mode="wrap")) & (sm > 5))
m = sm[tuple(pk.T)]
o = np.argsort(-m)[:700]
gal = [[*(round(float((c + 0.5) / N), 4) for c in pk[i]), round(float(m[i] / m.max()), 4),
        round(float(tion[tuple(pk[i])]), 4)] for i in o]

STEP = 3                                                      # coarser grey levels compress far better; invisible once blended


def half(v):
    return v.reshape(N // 2, 2, N // 2, 2, N // 2, 2).mean((1, 3, 5))


def enc(r):
    v = np.clip((np.log10(np.maximum(r, 1e-4)) + 1.3) / 3.5 * 255, 0, 255)
    return (np.round(v / STEP) * STEP).astype(np.uint8)


def save(name, chans):                                        # x fastest; planar; differences along x; gzip
    raw = np.concatenate([np.diff(c.transpose(2, 1, 0).ravel(), prepend=np.uint8(0)) for c in chans]).tobytes()
    with open(f"{out}/{name}.bin", "wb") as f:
        f.write(gzip.compress(raw, 9, mtime=0))


A = np.stack([enc(d) for d in dens], -1)
B = [(half(tion) * 255).astype(np.uint8), (np.clip(half(light), 0, 1) ** 0.3 * 255).astype(np.uint8)]
save("density", [enc(d) for d in dens])
save("density_small", [enc(half(d)) for d in dens])           # phones
save("ion", B)
json.dump({"n": N, "box_mpch": L, "galaxies": gal}, open(f"{out}/galaxies.json", "w"), separators=(",", ":"))
np.savez(sys.argv[2], A=A, B=np.stack(B, -1)) if len(sys.argv) > 2 else None
print(f"{len(gal)} galaxies, done in {time.time()-t0:.0f}s")
