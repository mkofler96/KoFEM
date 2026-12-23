// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Literature cited on the example pages.

export const REF = {
  nafems:
    "NAFEMS, <cite>The Standard NAFEMS Benchmarks</cite>, publication TNSB, Rev. 3, National Agency for Finite Element Methods and Standards, 1990: linear elastic tests LE1–LE11.",
  gere: "J. M. Gere and B. J. Goodno, <cite>Mechanics of Materials</cite>, Cengage Learning: axially loaded members, torsion, deflections of beams.",
  timoshenkoGoodier:
    "S. P. Timoshenko and J. N. Goodier, <cite>Theory of Elasticity</cite>, 3rd ed., McGraw-Hill, 1970.",
  timoshenkoShear:
    "S. P. Timoshenko, “On the correction for shear of the differential equation for transverse vibrations of prismatic bars”, <cite>Philosophical Magazine</cite> 41 (1921) 744–746.",
  timoshenko1925:
    'S. Timoshenko, “Analysis of bi-metal thermostats”, <cite>Journal of the Optical Society of America</cite> 11 (1925) 233–255, <a href="https://doi.org/10.1364/JOSA.11.000233">doi:10.1364/JOSA.11.000233</a> (subscription only).',
  doitpomsBimetal:
    'DoITPoMS, University of Cambridge, “Thermal expansion and the bi-material strip”, Teaching and Learning Package, eqs. (3)–(6), <a href="https://www.doitpoms.ac.uk/tlplib/thermal-expansion/printall.php">doitpoms.ac.uk/tlplib/thermal-expansion</a>: Timoshenko’s curvature in open form.',
  cdaC26000:
    'Copper Development Association, “C26000 Cartridge Brass, 70%”, physical and mechanical properties, <a href="https://alloys.copper.org/alloy/C26000">alloys.copper.org/alloy/C26000</a>: E, G, α and density of the brass layer.',
  sciSteel:
    'Steel Construction Institute, “Steel material properties”, <a href="https://www.steelconstruction.info/Steel_material_properties">steelconstruction.info</a>, restating the EN 1993-1-1 §3.2.6 design values E, ν and α of structural steel (EN 1993-1-1 itself is not openly available).',
  lame: "G. Lamé, <cite>Leçons sur la théorie mathématique de l’élasticité des corps solides</cite>, Bachelier, Paris, 1852.",
  roark:
    "W. C. Young and R. G. Budynas, <cite>Roark’s Formulas for Stress and Strain</cite>, 7th ed., McGraw-Hill, 2002.",
  kirsch:
    "G. Kirsch, “Die Theorie der Elastizität und die Bedürfnisse der Festigkeitslehre”, <cite>Zeitschrift des Vereines deutscher Ingenieure</cite> 42 (1898) 797–807.",
  howland:
    "R. C. J. Howland, “On the stresses in the neighbourhood of a circular hole in a strip under tension”, <cite>Philosophical Transactions of the Royal Society of London A</cite> 229 (1930) 49–86.",
  peterson:
    "W. D. Pilkey and D. F. Pilkey, <cite>Peterson’s Stress Concentration Factors</cite>, 3rd ed., Wiley, 2008.",
  cook1974:
    "R. D. Cook, “Improved two-dimensional finite element”, <cite>Journal of the Structural Division (ASCE)</cite> 100 (1974) 1851–1863.",
  belytschko:
    "T. Belytschko, W. K. Liu, B. Moran and K. I. Elkhodary, <cite>Nonlinear Finite Elements for Continua and Structures</cite>, 2nd ed., Wiley, 2014, §8.4.",
  casquero2024:
    'H. Casquero and M. Golestanian, “Vanquishing volumetric locking in quadratic NURBS-based discretizations of nearly-incompressible linear elasticity: CAS elements”, <cite>Computational Mechanics</cite> (2024), §5.1, <a href="https://doi.org/10.1007/s00466-023-02409-5">doi:10.1007/s00466-023-02409-5</a>; <a href="https://arxiv.org/abs/2311.02259">arXiv:2311.02259</a>.',
  hughes2000:
    "T. J. R. Hughes, <cite>The Finite Element Method: Linear Static and Dynamic Finite Element Analysis</cite>, Dover, 2000, Ch. 4 (mixed and penalty methods, reduced and selective integration, the B-bar method).",
  cmpw: "R. D. Cook, D. S. Malkus, M. E. Plesha and R. J. Witt, <cite>Concepts and Applications of Finite Element Analysis</cite>, 4th ed., Wiley, 2002.",
  batoz:
    "J.-L. Batoz, K.-J. Bathe and L.-W. Ho, “A study of three-node triangular plate bending elements”, <cite>International Journal for Numerical Methods in Engineering</cite> 15 (1980) 1771–1812.",
  felippaIfem:
    'C. A. Felippa, <cite>Introduction to Finite Element Methods</cite>, course notes, University of Colorado Boulder, ch. 13 “Advanced one-dimensional elements”: the Timoshenko plane beam with interdependent interpolation, <a href="https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/">colorado.edu/…/IFEM.d</a>.',
  sectionproperties:
    'R. van Leeuwen, <cite>sectionproperties</cite> (MIT licence), theory documentation: warping function, torsion constant, shear functions and shear areas, <a href="https://sectionproperties.readthedocs.io/en/stable/user_guide/theory.html">sectionproperties.readthedocs.io</a>; following W. D. Pilkey, <cite>Analysis and Design of Elastic Beams</cite>, Wiley, 2002 (a closed book).',
  cowper:
    'G. R. Cowper, “The shear coefficient in Timoshenko’s beam theory”, <cite>Journal of Applied Mechanics</cite> 33 (1966) 335–340, <a href="https://doi.org/10.1115/1.3625046">doi:10.1115/1.3625046</a> (subscription only): the shear coefficients of the rectangle and the I-section.',
  felippa2003:
    "C. A. Felippa, “A study of optimal membrane triangles with drilling freedoms”, <cite>Computer Methods in Applied Mechanics and Engineering</cite> 192 (2003) 2125–2168.",
  schoeberl:
    "J. Schöberl, “NETGEN: An advancing front 2D/3D-mesh generator based on abstract rules”, <cite>Computing and Visualization in Science</cite> 1 (1997) 41–52.",
  bendsoe:
    "M. P. Bendsøe and O. Sigmund, <cite>Topology Optimization: Theory, Methods and Applications</cite>, Springer, 2003.",
  sigmund99:
    "O. Sigmund, “A 99 line topology optimization code written in Matlab”, <cite>Structural and Multidisciplinary Optimization</cite> 21 (2001) 120–127.",
  andreassen:
    "E. Andreassen, A. Clausen, M. Schevenels, B. S. Lazarov and O. Sigmund, “Efficient topology optimization in MATLAB using 88 lines of code”, <cite>Structural and Multidisciplinary Optimization</cite> 43 (2011) 1–16.",
  svanberg:
    "K. Svanberg, “The method of moving asymptotes: a new method for structural optimization”, <cite>International Journal for Numerical Methods in Engineering</cite> 24 (1987) 359–373.",
  hughes:
    "T. J. R. Hughes, <cite>The Finite Element Method: Linear Static and Dynamic Finite Element Analysis</cite>, Dover, 2000.",
  irons:
    "B. M. Irons and A. Razzaque, “Experience with the patch test for convergence of finite elements”, in A. K. Aziz (ed.), <cite>The Mathematical Foundations of the Finite Element Method with Applications to Partial Differential Equations</cite>, Academic Press, 1972, 557–587.",
  luRelaxedMpc:
    "Lu, Zhang and Yang, “A Relaxed MPC Method for Non-rigid Shell to Solid Coupling”, <cite>Journal of Physics: Conference Series</cite> 2528 (2023) 012064.",
  puso2004:
    "M. A. Puso, “A 3D mortar method for solid mechanics”, <cite>International Journal for Numerical Methods in Engineering</cite> 59 (2004) 315–336.",
  pusoLaursen:
    "M. A. Puso and T. A. Laursen, “A mortar segment-to-segment contact method for large deformation solid mechanics”, <cite>Computer Methods in Applied Mechanics and Engineering</cite> 193 (2004) 601–629.",
  wohlmuth:
    "B. I. Wohlmuth, “A mortar finite element method using dual spaces for the Lagrange multiplier”, <cite>SIAM Journal on Numerical Analysis</cite> 38 (2000) 989–1012.",
  macnealHarder:
    "R. H. MacNeal and R. L. Harder, “A proposed standard set of problems to test finite element accuracy”, <cite>Finite Elements in Analysis and Design</cite> 1 (1985) 3–20.",
  belytschko1985:
    "T. Belytschko, H. Stolarski, W. K. Liu, N. Carpenter and J. S.-J. Ong, “Stress projection for membrane and shear locking in shell finite elements”, <cite>Computer Methods in Applied Mechanics and Engineering</cite> 51 (1985) 221–258.",
  scordelisLo:
    "A. C. Scordelis and K. S. Lo, “Computer analysis of cylindrical shells”, <cite>Journal of the American Concrete Institute</cite> 61 (1964) 539–561.",
};
