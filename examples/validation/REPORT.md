# KoFEM validation results

Each case is built as a user builds it in the app — a STEP file meshed by
Netgen, supports and loads on whole CAD faces, solved by the app's own code
and its Rust solver module — and compared against its closed-form or published
reference. The same numbers are published at <https://kofem.org/examples/>,
with one page per example (derivation, model, mesh convergence, discussion,
how to reproduce). Regenerate them with:

```bash
cd web && bun run validate:report
```

| Case | Quantity | FE result | Reference | Error | Tol | Status |
| --- | --- | ---: | ---: | ---: | ---: | :---: |
| Axial bar in tension | tip extension δ | 0.47380 mm | δ = P·L / (E·A) | -0.50% | 2% | ✅ |
| Bar under end pressure | tip displacement u | -4.7380e-3 mm | u = −p·L / E | -0.50% | 2% | ✅ |
| Cantilever beam under tip load | tip deflection δ | -1.9040 mm | −P·L³ / (3·E·I) | -0.04% | 1% | ✅ |
| Bimetallic strip under a temperature change | tip deflection δ | -2.9380 mm | −κ·L² / 2 | +0.81% | 2% | ✅ |
| Square beam under torsion | angle of twist θ | 8.8561e-4 rad | θ = T·L / (G·K) | +0.74% | 5% | ✅ |
| Plate with a hole | stress-concentration factor Kt | 3.2029 | Howland's Kt for 2a/W = 0.2 | +2.00% | 3% | ✅ |
| Plate with a hole (shells) | stress-concentration factor Kt | 3.1330 | Howland's Kt for 2a/W = 0.2 | -0.22% | 8% | ✅ |
| Hollow shaft under torsion | angle of twist θ | 1.4774e-3 rad | θ = T·L / (G·J) | +1.97% | 5% | ✅ |
| Cook's membrane | loaded-edge deflection | 23.936 mm | converged plane-stress value | -0.10% | 1% | ✅ |
| Cook's membrane, nearly incompressible | top-corner deflection | 8.0474 mm | converged plane-strain value | -0.34% | 1% | ✅ |
| Cook's membrane, nearly incompressible, P1 (expected failure) | top-corner deflection | 4.5789 mm | converged plane-strain value | -43.30% | -43.30 ± 2% | ⚠️ as recorded |
| Tie patch test | largest von Mises stress | 100.00 MPa | σ (uniform) | +0.00% | 0.01% | ✅ |
| Tied thick-walled cylinder | bore radial displacement u(a) | 0.045621 mm | u(a), Lamé rings tied at r = c | -0.65% | 1% | ✅ |
| Tied cantilever beam | tip deflection δ | -1.9131 mm | −P/(3·E·I)·((L+g)³ − (L/2+g)³ + (L/2)³) | -0.01% | 1% | ✅ |
| Cantilever, half solid and half shell | tip deflection δ | -0.73650 mm | −P·L³ / (3·E·I) | -3.33% | 5% | ✅ |
| Cantilever beam, rectangular section | beam end deflection δ | -0.20625 mm | −[P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(κ·G·A)] | +0.01% | 0.05% | ✅ |
| Cantilever beam, rectangular section | δ with the section's shear area Aₛ | -0.20625 mm | −[P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(G·Aₛ)] | -5.7e-10% | 0.00001% | ✅ |
| Cantilever beam, rectangular section | Clamp moment M | 2.1000e+4 N·mm | P·(L + c) | -6.7e-10% | 0.00001% | ✅ |
| Cantilever beam, rectangular section | Extreme-fibre stress σzz at the clamp | 31.500 MPa | M·e / I | -6.5e-10% | 0.00001% | ✅ |
| Cantilever beam, rectangular section | Shear area Aₛ | 166.59 mm² | κ·A, κ = 10(1 + ν)/(12 + 11ν) (Cowper) | -1.97% | 3% | ✅ |
| Cantilever beam, I-section | beam end deflection δ | -0.84261 mm | −[P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(κ·G·A)] | -0.03% | 0.05% | ✅ |
| Cantilever beam, I-section | δ with the section's shear area Aₛ | -0.84261 mm | −[P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(G·Aₛ)] | +1.3e-10% | 0.00001% | ✅ |
| Cantilever beam, I-section | Clamp moment M | 1.0200e+6 N·mm | P·(L + c) | +1.3e-10% | 0.00001% | ✅ |
| Cantilever beam, I-section | Extreme-fibre stress σzz at the clamp | 25.584 MPa | M·e / I | +3.3e-10% | 0.00001% | ✅ |
| Cantilever beam, I-section | Shear area Aₛ | 551.35 mm² | κ·A, I-section formula (Cowper) | +1.22% | 3% | ✅ |
| NAFEMS LE1: elliptic membrane | tangential stress σyy at D | 94.226 MPa | NAFEMS LE1 target | +1.65% | 3% | ✅ |
| NAFEMS LE2: cylindrical shell patch | tangential stress at E, outer surface | 60.850 MPa | NAFEMS LE2 target, 6·m / t² | +1.42% | 3% | ✅ |
| NAFEMS LE3: hemisphere with point loads | radial displacement at A | 186.72 mm | NAFEMS LE3 target | +0.93% | 2% | ✅ |
| NAFEMS LE4: hyperbolic shell | meridional stress at K, mid-surface | -50.395 MPa | NAFEMS LE4 target | +0.79% | 3% | ✅ |
| NAFEMS LE5: Z-section cantilever | axial stress at A, mid-surface | -109.49 MPa | NAFEMS LE5 target | +1.38% | 3% | ✅ |
| NAFEMS LE6: skew plate | max principal stress at E, lower surface | 0.80631 MPa | NAFEMS LE6 target | +0.54% | 2% | ✅ |
| NAFEMS LE7: cylinder with hemispherical cap | axial stress at D, outer surface | 25.825 MPa | NAFEMS LE7 target | -0.29% | 3% | ✅ |
| NAFEMS LE8: axisymmetric shell under pressure | hoop stress at D, outer surface | 86.292 MPa | axisymmetric thin-shell solution | -1.82% | 3% | ✅ |
| NAFEMS LE10: thick plate under pressure | direct stress σyy at D | -5.3684 MPa | NAFEMS LE10 target | -0.22% | 2% | ✅ |
| NAFEMS LE11: solid cylinder/taper/sphere, temperature loading | direct stress σzz at A | -103.77 MPa | NAFEMS LE11 target | -1.17% | 3% | ✅ |
| Scordelis–Lo roof | vertical displacement at the middle of the free edge | -299.25 mm | MacNeal and Harder (1985) | -1.04% | 2% | ✅ |
| Pinched cylinder with end diaphragms | displacement under the load | -1.8309e-5 mm | Belytschko et al. (1985) | +0.34% | 2% | ✅ |
| Plate with a hole in 2D | stress-concentration factor Kt | 3.1361 | Howland's Kt for 2a/W = 0.2 | -0.12% | 1% | ✅ |
| Thick-walled cylinder in 2D | hoop stress σθ at the bore | 16.656 MPa | Lamé: p·(a² + b²)/(b² − a²) | -0.06% | 0.5% | ✅ |
| NAFEMS LE1 in 2D: elliptic membrane | tangential stress σyy at D | 92.492 MPa | NAFEMS LE1 target | -0.22% | 0.5% | ✅ |
