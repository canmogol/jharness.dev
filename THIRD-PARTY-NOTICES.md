# Third-party notices

The works below are in the release programs (`jharness`, `jharness-engine` and `jharness-model-helper`) or in the built-in color themes. The license texts are in [third-party-licenses/](third-party-licenses/), which the release archives carry next to this file.

## Bun, in jharness and jharness-engine

Both programs are JHarness's own source, compiled into Bun by `bun build --compile`. There is no package from npm in them but those that Bun itself holds. `sbom.cdx.json` in each archive says the same for programs to read.

| Work | Version | License |
| --- | --- | --- |
| Bun, github.com/oven-sh/bun | 1.5.0 | "Bun itself is MIT-licensed", says its [LICENSE.md](third-party-licenses/bun/LICENSE.md). It publishes no copyright line of its own; the text of the MIT License is [below](#mit-license) |
| JavaScriptCore, WTF and bmalloc from WebKit, github.com/oven-sh/WebKit | Bun 1.5.0's | [LGPL version 2](third-party-licenses/bun/LGPL-2.0.txt) or later, BSD and others: [the notices of its files](third-party-licenses/bun/webkit.txt) |
| TinyCC, github.com/oven-sh/tinycc | Bun 1.5.0's | [LGPL version 2.1](third-party-licenses/bun/LGPL-2.1.txt) |
| The libraries, ports, polyfills, type declarations and Rust crates in Bun | Bun 1.5.0's | [Each work's own text](third-party-licenses/bun/works.txt) |
| Files of others in Bun's own source | 1.5.0 | [The notices of the files](third-party-licenses/bun/source-files.txt) |

- **The LGPL libraries.** JHarness uses JavaScriptCore and TinyCC, which are covered by the GNU Lesser General Public License. [RELINK.md](third-party-licenses/bun/RELINK.md) says where their source is, and how to build JHarness with a changed copy.
- **Files under the Mozilla Public License 2.0.** Bun's CSS code, which derives from Lightning CSS and Servo; the parser of values that Bun took from `postcss-values-parser`; the Rust crates `cssparser`, `dtoa-short` and `selectors`; a few files of WebKit's; and the list of root certificates from Mozilla. The source of the parts in Bun and WebKit is in their repositories above, that of the crates at crates.io.
- **Independent JPEG Group.** Bun's JPEG code is based in part on the work of the Independent JPEG Group.

[VERSION](third-party-licenses/bun/VERSION) names the commits. `scripts/bun-licenses.py` in JHarness's source collected these texts.

## Works that JHarness's own code follows

The TypeScript in `jharness` was written anew, but these files take over tables, an algorithm or messages of the Java libraries that 0.0.6 used. The works were changed: only the parts that JHarness needs are there, in another language.

| Work | What is taken over, and where | Copyright | License |
| --- | --- | --- | --- |
| JLine 4.7.1, github.com/jline/jline3 | The widths of characters, from Unicode 16's data, in `src/cli/width.ts`; what the keys do, in `src/cli/linereader.ts` and `src/cli/editbuffer.ts` | Copyright (c) 2002-2023, the original author or authors | [BSD-3-Clause](third-party-licenses/org.jline/LICENSE.txt) |
| java-diff-utils 4.18, github.com/java-diff-utils/java-diff-utils | The search for the changes between two texts, in `src/host/diffs.ts` | Copyright 2009-2017 java-diff-utils | [Apache-2.0](third-party-licenses/Apache-2.0.txt) |
| jsoup 1.24.1, jsoup.org | How a page is read, in `src/net/html.ts`, `src/net/htmltokens.ts` and `src/net/pagetext.ts`, and the names of characters in `assets/entities.json` | Copyright (c) 2009-2026 Jonathan Hedley | [MIT](third-party-licenses/org.jsoup/jsoup/jsoup_LICENSE) |
| picocli 4.7.7, github.com/remkop/picocli | What is said about a wrong option, in `src/cli/options.ts` | Copyright 2017 Remko Popma | [Apache-2.0](third-party-licenses/Apache-2.0.txt) |

## The model helper

`jharness-model-helper`, which the release archives have, is JHarness 0.0.6's own program, unchanged: Java, compiled by GraalVM Native Image. These are the notices of that release for it.

| Library | Version | License | Copyright |
| --- | --- | --- | --- |
| `com.fasterxml.jackson.core:jackson-annotations` | 2.23 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi) |
| `com.fasterxml.jackson.core:jackson-core` | 2.23.1 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi); Copyright © 2023 Werner Randelshofer, Switzerland. MIT License.; Copyright 2018-2020 Raffaello Giulietti |
| `com.fasterxml.jackson.core:jackson-databind` | 2.23.1 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi) |
| `com.integrallis:backend-java` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:backend-native` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Copyright (c) 2019-2026, Arm Limited.; Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.; Copyright (c) Microsoft Corporation. Licensed under the MIT License.; more in its files below |
| `com.integrallis:models` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:models-api` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:models-backend-onnx` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Copyright 2025-2026 Integrallis Software, LLC. Licensed under the Apache License, Version 2.0.; Copyright (c) Microsoft Corporation. Licensed under the MIT License. |
| `com.integrallis:models-decisions` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:models-runtime` | 0.5.24 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:vectors-core` | 0.1.46 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.; Copyright (c) 2019-2026, Arm Limited.; Copyright Naoki Shibata and contributors 2010-2021. Boost Software License1.0.; more in its files below |
| `org.modeljars:modeljars` | 0.1.82 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | ModelJars (named in the POM) |
| `org.modeljars:modeljars-core` | 0.1.82 | [Apache-2.0](third-party-licenses/Apache-2.0.txt) | ModelJars (named in the POM) |
| `org.slf4j:slf4j-api` | 2.0.20 | [MIT](third-party-licenses/org.slf4j/slf4j-api/LICENSE.txt) | Copyright (c) 2004-2023 QOS.ch |
| Oracle GraalVM Native Image: the runtime and the JDK class library compiled into each binary | the release build's GraalVM 25.0.x | [GFTC](third-party-licenses/GFTC.txt) | Copyright (c) Oracle and/or its affiliates |

A copyright marked "named in the POM" is the organization or developer the library's POM names, as its
jar has no copyright line.

### License files of its libraries

License files the jars carry, for their own code and for works bundled inside them, copied unchanged.

| Library | File in the jar | Copy |
| --- | --- | --- |
| `com.fasterxml.jackson.core:jackson-annotations` | `META-INF/LICENSE` | [third-party-licenses/com.fasterxml.jackson.core/jackson-annotations/LICENSE](third-party-licenses/com.fasterxml.jackson.core/jackson-annotations/LICENSE) |
| `com.fasterxml.jackson.core:jackson-core` | `META-INF/FastDoubleParser-LICENSE` | [third-party-licenses/com.fasterxml.jackson.core/jackson-core/FastDoubleParser-LICENSE](third-party-licenses/com.fasterxml.jackson.core/jackson-core/FastDoubleParser-LICENSE) |
| `com.fasterxml.jackson.core:jackson-core` | `META-INF/FastDoubleParser-ThirdParty-LICENSE` | [third-party-licenses/com.fasterxml.jackson.core/jackson-core/FastDoubleParser-ThirdParty-LICENSE](third-party-licenses/com.fasterxml.jackson.core/jackson-core/FastDoubleParser-ThirdParty-LICENSE) |
| `com.fasterxml.jackson.core:jackson-core` | `META-INF/LICENSE` | [third-party-licenses/com.fasterxml.jackson.core/jackson-core/LICENSE](third-party-licenses/com.fasterxml.jackson.core/jackson-core/LICENSE) |
| `com.fasterxml.jackson.core:jackson-core` | `META-INF/Schubfach-LICENSE` | [third-party-licenses/com.fasterxml.jackson.core/jackson-core/Schubfach-LICENSE](third-party-licenses/com.fasterxml.jackson.core/jackson-core/Schubfach-LICENSE) |
| `com.fasterxml.jackson.core:jackson-databind` | `META-INF/LICENSE` | [third-party-licenses/com.fasterxml.jackson.core/jackson-databind/LICENSE](third-party-licenses/com.fasterxml.jackson.core/jackson-databind/LICENSE) |
| `com.integrallis:backend-java` | `META-INF/LICENSE-PYTORCH.txt` | [third-party-licenses/com.integrallis/backend-java/LICENSE-PYTORCH.txt](third-party-licenses/com.integrallis/backend-java/LICENSE-PYTORCH.txt) |
| `com.integrallis:backend-java` | `META-INF/licenses/ggml-vision.txt` | [third-party-licenses/com.integrallis/backend-java/licenses_ggml-vision.txt](third-party-licenses/com.integrallis/backend-java/licenses_ggml-vision.txt) |
| `com.integrallis:backend-native` | `META-INF/LICENSE-BOOST-SLEEF.txt` | [third-party-licenses/com.integrallis/backend-native/LICENSE-BOOST-SLEEF.txt](third-party-licenses/com.integrallis/backend-native/LICENSE-BOOST-SLEEF.txt) |
| `com.integrallis:backend-native` | `META-INF/licenses/arm-optimized-routines.txt` | [third-party-licenses/com.integrallis/backend-native/licenses_arm-optimized-routines.txt](third-party-licenses/com.integrallis/backend-native/licenses_arm-optimized-routines.txt) |
| `com.integrallis:backend-native` | `META-INF/licenses/ggml-vision.txt` | [third-party-licenses/com.integrallis/backend-native/licenses_ggml-vision.txt](third-party-licenses/com.integrallis/backend-native/licenses_ggml-vision.txt) |
| `com.integrallis:backend-native` | `META-INF/licenses/onnxruntime.txt` | [third-party-licenses/com.integrallis/backend-native/licenses_onnxruntime.txt](third-party-licenses/com.integrallis/backend-native/licenses_onnxruntime.txt) |
| `com.integrallis:backend-native` | `META-INF/licenses/rust-dependencies.txt` | [third-party-licenses/com.integrallis/backend-native/licenses_rust-dependencies.txt](third-party-licenses/com.integrallis/backend-native/licenses_rust-dependencies.txt) |
| `com.integrallis:models-backend-onnx` | `META-INF/licenses/onnxruntime.txt` | [third-party-licenses/com.integrallis/models-backend-onnx/licenses_onnxruntime.txt](third-party-licenses/com.integrallis/models-backend-onnx/licenses_onnxruntime.txt) |
| `com.integrallis:vectors-core` | `META-INF/licenses/arm-optimized-routines.txt` | [third-party-licenses/com.integrallis/vectors-core/licenses_arm-optimized-routines.txt](third-party-licenses/com.integrallis/vectors-core/licenses_arm-optimized-routines.txt) |
| `com.integrallis:vectors-core` | `META-INF/licenses/faiss.txt` | [third-party-licenses/com.integrallis/vectors-core/licenses_faiss.txt](third-party-licenses/com.integrallis/vectors-core/licenses_faiss.txt) |
| `com.integrallis:vectors-core` | `META-INF/licenses/sleef-boost.txt` | [third-party-licenses/com.integrallis/vectors-core/licenses_sleef-boost.txt](third-party-licenses/com.integrallis/vectors-core/licenses_sleef-boost.txt) |
| `org.slf4j:slf4j-api` | `META-INF/LICENSE.txt` | [third-party-licenses/org.slf4j/slf4j-api/LICENSE.txt](third-party-licenses/org.slf4j/slf4j-api/LICENSE.txt) |

### NOTICE files of its libraries

Each library's NOTICE file, unchanged.

#### `com.fasterxml.jackson.core:jackson-annotations` 2.23: `META-INF/NOTICE`

~~~~text
# Jackson JSON processor

Jackson is a high-performance, Free/Open Source JSON processing library.
It was originally written by Tatu Saloranta (tatu.saloranta@iki.fi), and has
been in development since 2007.
It is currently developed by a community of developers.

## Copyright

Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi)

## Licensing

Jackson 2.x core and extension components are licensed under Apache License 2.0
To find the details that apply to this artifact see the accompanying LICENSE file.

## Credits

A list of contributors may be found from CREDITS(-2.x) file, which is included
in some artifacts (usually source distributions); but is always available
from the source code management (SCM) system project uses.
~~~~

#### `com.fasterxml.jackson.core:jackson-core` 2.23.1: `META-INF/NOTICE`

~~~~text
# Jackson JSON processor

Jackson is a high-performance, Free/Open Source JSON processing library.
It was originally written by Tatu Saloranta (tatu.saloranta@iki.fi), and has
been in development since 2007.
It is currently developed by a community of developers.

## Copyright

Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi)

## Licensing

Jackson 2.x core and extension components are licensed under Apache License 2.0
To find the details that apply to this artifact see the accompanying LICENSE file.

## Credits

A list of contributors may be found from CREDITS(-2.x) file, which is included
in some artifacts (usually source distributions); but is always available
from the source code management (SCM) system project uses.

## FastDoubleParser

jackson-core bundles a shaded copy of FastDoubleParser <https://github.com/wrandelshofer/FastDoubleParser>.
That code is available under an MIT license <https://github.com/wrandelshofer/FastDoubleParser/blob/main/LICENSE>
under the following copyright.

Copyright © 2023 Werner Randelshofer, Switzerland. MIT License.

See FastDoubleParser-LICENSE and also FastDoubleParser-ThirdParty-LICENSE for details of other source code
included in FastDoubleParser and the licenses and copyrights that apply to that code.

## Schubfach

jackson-core bundles a copy of the Schubfach number writing code <https://github.com/c4f7fcce9cb06515/Schubfach>.
That code is available under an MIT license <https://github.com/c4f7fcce9cb06515/Schubfach/blob/master/todec/LICENSE>
under the following copyright.

Copyright 2018-2020 Raffaello Giulietti

See Schubfach-LICENSE.
~~~~

#### `com.fasterxml.jackson.core:jackson-databind` 2.23.1: `META-INF/NOTICE`

~~~~text
# Jackson JSON processor

Jackson is a high-performance, Free/Open Source JSON processing library.
It was originally written by Tatu Saloranta (tatu.saloranta@iki.fi), and has
been in development since 2007.
It is currently developed by a community of developers.

## Copyright

Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi)

## Licensing

Jackson 2.x core and extension components are licensed under Apache License 2.0
To find the details that apply to this artifact see the accompanying LICENSE file.

## Credits

A list of contributors may be found from CREDITS(-2.x) file, which is included
in some artifacts (usually source distributions); but is always available
from the source code management (SCM) system project uses.
~~~~

#### `com.integrallis:backend-java` 0.5.24: `META-INF/NOTICE`

~~~~text

Vision decoder SwiGLU exponential arithmetic (GgmlSwiGlu.java) is adapted from ggml
2cbca389f515df455412dafa07e2b1359cc72a6d, ggml/src/ggml-cpu/vec.h.
Upstream MIT copyright and license text: META-INF/licenses/ggml-vision.txt.
The Java Vector API port retains float32 polynomial, scaling and division order.
~~~~

#### `com.integrallis:backend-native` 0.5.24: `META-INF/NOTICE`

~~~~text
The native float SwiGLU exponential polynomial is adapted from Arm optimized-routines.
Copyright (c) 2019-2026, Arm Limited.
SPDX-License-Identifier: MIT OR Apache-2.0 WITH LLVM-exception

Upstream: https://github.com/ARM-software/optimized-routines
Revision: 69d38dd8e3ee8bdde2f674ecc2d99af10fd27996
File: math/aarch64/advsimd/expf.c
License text: META-INF/licenses/arm-optimized-routines.txt

Modifications: Rust AVX2 port of the polynomial and fixed coefficients;
nearest-even range reduction; checked input-domain and alias validation;
fused SiLU and up multiplication. Unsupported inputs remain on the Java path.

ARM SLEEF activation kernels
Algorithms derived from SLEEF 3.6.1, Copyright (c) 2010-2021 Naoki Shibata and contributors.
Licensed under Boost Software License 1.0; see LICENSE-BOOST-SLEEF.txt.
Pinned source: sleefinline_advsimd.h in OpenJDK 25.0.3+9, revision cda0a1776184.
EXP u10 and LOG u10 operation and explicit FMA order are preserved.

Hugging Face Tokenizers
The GLiNER raw-piece tokenizer uses tokenizers 0.22.2, licensed under Apache-2.0,
and its pinned Rust dependencies, including the Oniguruma regular-expression engine.
Repository: https://github.com/huggingface/tokenizers
Dependency license and copyright texts: META-INF/licenses/rust-dependencies.txt
The full dependency versions and registry checksums are pinned in model-kernels/Cargo.lock.

ONNX executor kernels (onnx_kernels.rs)
The single-precision sine uses the argument-reduction constants and kernel polynomial
coefficients of FreeBSD msun / fdlibm (k_sin.c, k_cos.c, e_rem_pio2.c):
  Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
  Developed at SunPro, a Sun Microsystems, Inc. business.
  Permission to use, copy, modify, and distribute this software is freely granted, provided that
  this notice is preserved.
The exp, tanh, logistic and erf are translations of onnxruntime's MLAS approximations:
  Copyright (c) Microsoft Corporation. Licensed under the MIT License.
  Upstream: https://github.com/microsoft/onnxruntime, tag v1.23.2 (commit a83fc4d)
  Files: onnxruntime/core/mlas/lib/compute.cpp (MlasComputeExpVector), tanh.cpp
  (MlasTanhKernel), logistic.cpp (MlasLogisticKernel), erf.cpp (MlasErfKernel)
  License text: META-INF/licenses/onnxruntime.txt
  Modifications: Rust scalar formulation with the constants unchanged, vectorized by the
  compiler under AVX2/FMA; clamps by comparison so NaN propagates.
The matrix product is matrixmultiply 0.3.11 (MIT OR Apache-2.0).


Vision attention arithmetic (vision_attention.rs)
Derived from ggml CPU operations at 2cbca389f515df455412dafa07e2b1359cc72a6d:
ops.cpp, vec.cpp, vec.h, simd-mappings.h and simd-gemm.h.
MIT copyright and license text: META-INF/licenses/ggml-vision.txt.
Rust port retains F16 casts, explicit FMA/reduction order, tiled online softmax,
and split-KV accumulation. Java owns the graph and retained state.

CLIP exponential and softmax (clip_math.rs)
SLEEF EXP u10, pinned by PyTorch 2.9.0 at
5a1d179df9cf652951b59010a2d2075372d67f68, src/libm/sleefsimdsp.c.
Copyright (c) 2010-2021 Naoki Shibata and contributors.
Boost Software License 1.0; see META-INF/LICENSE-BOOST-SLEEF.txt.
Rust AVX2 and scalar ports preserve fused polynomial and exponent scaling order.

The vision projector GELU/EXP arithmetic is adapted from oneDNN 3.7.1
(8d263e693366ef8db40acc569cc7d8edf644556d),
src/cpu/x64/injectors/jit_uni_eltwise_injector.cpp.
Copyright 2019-2025 Intel Corporation, Apache License 2.0.
No oneDNN library or model graph is linked into the runtime.
~~~~

#### `com.integrallis:models-backend-onnx` 0.5.24: `META-INF/NOTICE`

~~~~text
Integrallis Models: in-process ONNX execution in Java
Copyright 2025-2026 Integrallis Software, LLC. Licensed under the Apache License, Version 2.0.

VectorMath.java translates onnxruntime's MLAS exp, tanh, logistic and erf approximations:
  Copyright (c) Microsoft Corporation. Licensed under the MIT License.
  Upstream: https://github.com/microsoft/onnxruntime, tag v1.23.2 (commit a83fc4d)
  Files: onnxruntime/core/mlas/lib/compute.cpp (MlasComputeExpVector), tanh.cpp
  (MlasTanhKernel), logistic.cpp (MlasLogisticKernel), erf.cpp (MlasErfKernel)
  License text: META-INF/licenses/onnxruntime.txt
  Modifications: Java Vector API formulation with the constants unchanged.
~~~~

#### `com.integrallis:vectors-core` 0.1.46: `META-INF/NOTICE`

~~~~text
ReproducibleActivationExp contains an adaptation of fdlibm e_exp.c:
https://netlib.org/fdlibm/e_exp.c

Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.

Permission to use, copy, modify, and distribute this
software is freely granted, provided that this notice
is preserved.


The float SwiGLU exponential polynomial is adapted from Arm optimized-routines.
Copyright (c) 2019-2026, Arm Limited.
SPDX-License-Identifier: MIT OR Apache-2.0 WITH LLVM-exception

Upstream: https://github.com/ARM-software/optimized-routines
Revision: 69d38dd8e3ee8bdde2f674ecc2d99af10fd27996
File: math/aarch64/advsimd/expf.c
License text: META-INF/licenses/arm-optimized-routines.txt

Modifications: Java Vector API port of the polynomial and fixed coefficients;
nearest-even range reduction; checked input-domain and alias validation;
fused SiLU and up multiplication. Unsupported inputs remain on the Java path.

ARM128 activations include source-order ports of SLEEF 3.6.1 expf/logf advsimd routines.
Copyright Naoki Shibata and contributors 2010-2021. Boost Software License1.0.
See licenses/sleef-boost.txt.


EMeans (com.integrallis.vectors.core.cluster.EMeans) is a Java port of the FAISS e-means CPU
reference implementation.
Copyright (c) Meta Platforms, Inc. and affiliates.
SPDX-License-Identifier: MIT

Upstream: https://github.com/facebookresearch/faiss
Revision: 2b648f0605f2ef3d14c4705350f8a0b214463878 (last change to contrib/e_means before the port
was committed on 2026-11-13)
Files: contrib/e_means/e_means.py, contrib/e_means/base.py
License text: META-INF/licenses/faiss.txt

Modifications: Java port of Algorithm 1 (recipe resolution, mini-batch EMA update with cosine
schedule, dead-cluster revival, closing-mean finalisation); batch assignment through
VectorUtil.batchSquaredL2 instead of the NumPy/FAISS assignment call.
~~~~

## Color themes

JHarness's built-in color themes (`assets/themes/`) and the browser view's
default syntax colors take their colors from the works below. Each is under the MIT License, whose text follows the list.
Each theme file's `source` names the work and the file its colors come from.

| Theme in JHarness | Work | Copyright notice |
| --- | --- | --- |
| `dracula` | Dracula, draculatheme.com and github.com/dracula/visual-studio-code | Copyright (c) 2023 Dracula Theme; Copyright (c) 2016 Dracula Theme |
| `night-owl` | Night Owl, github.com/sdras/night-owl-vscode-theme | Copyright (c) 2018 Sarah Drasner |
| `catppuccin-mocha`, `catppuccin-latte` | Catppuccin, github.com/catppuccin/palette | Copyright (c) 2021 Catppuccin |
| `ayu-light` | ayu, github.com/ayu-theme/ayu-colors and github.com/ayu-theme/vscode-ayu | Copyright (c) Konstantin Pschera; Copyright (c) 2016 Ike Kurghinyan |
| `solarized-light`, `solarized-dark` | Solarized, ethanschoonover.com/solarized | Copyright (c) 2011 Ethan Schoonover |
| `solarized-light` (syntax colors) | Visual Studio Code's Solarized Light, github.com/microsoft/vscode | Copyright (c) 2015 - present Microsoft Corporation |
| `solarized-dark` | Solarized Dark+, github.com/ryanolsonx/vscode-solarized-theme | Copyright (c) 2018 Ryan Olson |
| `synthwave-84` | SynthWave '84, github.com/robb0wen/synthwave-vscode | Copyright (c) 2019 Robb Owen |
| `vue-high-contrast` | Vue Theme, github.com/mariorodeghiero/vue-theme-vscode | Copyright (c) 2018 Mário Antônio do Amaral Rodeghiero |
| `slack-dark-mode` | Slack Theme, github.com/felipemendes/slack-theme | Copyright (c) 2017 Felipe Mendes |
| `darcula-darker` | Best Themes Redefined, VS Code Marketplace `lakshits11.best-themes-redefined` | Copyright (c) 2024 Lakshit Somani |
| `poimandres` | Poimandres, github.com/drcmda/poimandres-theme | Copyright (c) 2023 drcmda |
| `powershell-ise` | PowerShell for Visual Studio Code, github.com/PowerShell/vscode-powershell | Copyright (c) Microsoft Corporation |
| `github-light`, the browser view's default syntax colors | GitHub's VS Code theme, github.com/primer/github-vscode-theme | Copyright (c) 2020 Primer |
| `gruvbox-material-light` | Gruvbox Material, github.com/sainnhe/gruvbox-material-vscode | Copyright (c) 2020 sainnhe |
| `firefox-light` | Firefox Theme, github.com/eronh/firefox-theme-vscode | Copyright (c) 2018 Firefox Theme |

Themes by third parties named after a product (Slack Theme, Firefox Theme, Darcula Darker) are not made by or affiliated
with Slack, Mozilla or JetBrains.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
