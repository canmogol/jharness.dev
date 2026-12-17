# Third-party notices

The works below are in JHarness's release binaries (`jharness` and `jharness-model-helper`) or its built-in color
themes. The license texts and the license files the libraries carry are in [third-party-licenses/](third-party-licenses/),
which the release archives carry next to this file.

<!-- BEGIN libraries: written by scripts/third-party-notices.py; edit the script, not this part -->
## Libraries in the release binaries

Each library Maven puts on the class path of a native image (runtime scope), for `jharness` on every release
target and for `jharness-model-helper`. CI fails when this list is out of date or a license isn't in
`config/license-allowlist.json`. To refresh it: `python3 -I scripts/third-party-notices.py update`.

| Library | Version | In | License | Copyright |
| --- | --- | --- | --- | --- |
| `com.fasterxml.jackson.core:jackson-annotations` | 2.23 | jharness, jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi) |
| `com.fasterxml.jackson.core:jackson-core` | 2.23.0 | jharness, jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi); Copyright © 2023 Werner Randelshofer, Switzerland. MIT License.; Copyright 2018-2020 Raffaello Giulietti |
| `com.fasterxml.jackson.core:jackson-databind` | 2.23.0 | jharness, jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Copyright 2007-, Tatu Saloranta (tatu.saloranta@iki.fi) |
| `com.integrallis:backend-java` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:backend-native` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Copyright (c) 2019-2026, Arm Limited.; Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.; Copyright (c) Microsoft Corporation. Licensed under the MIT License.; more in its files below |
| `com.integrallis:models` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:models-api` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:models-backend-onnx` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Copyright 2025-2026 Integrallis Software, LLC. Licensed under the Apache License, Version 2.0.; Copyright (c) Microsoft Corporation. Licensed under the MIT License. |
| `com.integrallis:models-decisions` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:models-runtime` | 0.5.24 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Integrallis Software (named in the POM) |
| `com.integrallis:vectors-core` | 0.1.46 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.; Copyright (c) 2019-2026, Arm Limited.; Copyright Naoki Shibata and contributors 2010-2021. Boost Software License1.0.; more in its files below |
| `info.picocli:picocli` | 4.7.7 | jharness | [Apache-2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) | Remko Popma (named in the POM) |
| `io.github.java-diff-utils:java-diff-utils` | 4.18 | jharness | [Apache-2.0](http://www.apache.org/licenses/LICENSE-2.0.txt) | java-diff-utils (named in the POM) |
| `org.graalvm.js:js-isolate-darwin-aarch64` | 25.0.5.1 | jharness (macos-aarch64) | [GFTC](https://www.oracle.com/downloads/licenses/graal-free-license.html), [MIT](http://opensource.org/licenses/MIT), [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.js:js-isolate-linux-aarch64` | 25.0.5.1 | jharness (linux-aarch64) | [GFTC](https://www.oracle.com/downloads/licenses/graal-free-license.html), [MIT](http://opensource.org/licenses/MIT), [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.js:js-isolate-linux-amd64` | 25.0.5.1 | jharness (linux-amd64) | [GFTC](https://www.oracle.com/downloads/licenses/graal-free-license.html), [MIT](http://opensource.org/licenses/MIT), [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.polyglot:polyglot` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.sdk:collections` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.sdk:jniutils` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.sdk:nativebridge` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.sdk:nativeimage` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.sdk:word` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.truffle:truffle-api` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.truffle:truffle-compiler` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.graalvm.truffle:truffle-enterprise` | 25.0.5.1 | jharness | [GFTC](https://www.oracle.com/downloads/licenses/graal-free-license.html) | Oracle Corporation (named in the POM) |
| `org.graalvm.truffle:truffle-runtime` | 25.0.5.1 | jharness | [UPL-1.0](http://opensource.org/licenses/UPL) | Oracle Corporation (named in the POM) |
| `org.jline:jline-native` | 4.7.1 | jharness | [BSD-3-Clause](https://opensource.org/licenses/BSD-3-Clause) | Guillaume Nodet (named in the POM) |
| `org.jline:jline-reader` | 4.7.1 | jharness | [BSD-3-Clause](https://opensource.org/licenses/BSD-3-Clause) | Guillaume Nodet (named in the POM) |
| `org.jline:jline-terminal` | 4.7.1 | jharness | [BSD-3-Clause](https://opensource.org/licenses/BSD-3-Clause) | Guillaume Nodet (named in the POM) |
| `org.jline:jline-terminal-ffm` | 4.7.1 | jharness | [BSD-3-Clause](https://opensource.org/licenses/BSD-3-Clause) | Guillaume Nodet (named in the POM) |
| `org.jsoup:jsoup` | 1.24.1 | jharness | [MIT](https://jsoup.org/license) | Copyright (c) 2009-2026 Jonathan Hedley <https://jsoup.org/> |
| `org.modeljars:modeljars` | 0.1.82 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | ModelJars (named in the POM) |
| `org.modeljars:modeljars-core` | 0.1.82 | jharness-model-helper | [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0.txt) | ModelJars (named in the POM) |
| `org.slf4j:slf4j-api` | 2.0.20 | jharness-model-helper | [MIT](https://opensource.org/license/mit) | Copyright (c) 2004-2023 QOS.ch |
| Oracle GraalVM Native Image: the runtime and the JDK class library compiled into each binary | the release build's GraalVM 25.0.x | jharness, jharness-model-helper | GFTC | Copyright (c) Oracle and/or its affiliates |

A copyright marked "named in the POM" is the organization or developer the library's POM names, as its
jar has no copyright line.

### License texts

| License | Name | Text |
| --- | --- | --- |
| Apache-2.0 | Apache License 2.0 | [third-party-licenses/Apache-2.0.txt](third-party-licenses/Apache-2.0.txt) |
| BSD-3-Clause | BSD 3-Clause License | [third-party-licenses/BSD-3-Clause.txt](third-party-licenses/BSD-3-Clause.txt) |
| GFTC | GraalVM Free Terms and Conditions | [third-party-licenses/GFTC.txt](third-party-licenses/GFTC.txt) |
| MIT | MIT License | [third-party-licenses/MIT.txt](third-party-licenses/MIT.txt) |
| UPL-1.0 | Universal Permissive License 1.0 | [third-party-licenses/UPL-1.0.txt](third-party-licenses/UPL-1.0.txt) |

### Other license files in the libraries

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
| `org.jsoup:jsoup` | `META-INF/jsoup/LICENSE` | [third-party-licenses/org.jsoup/jsoup/jsoup_LICENSE](third-party-licenses/org.jsoup/jsoup/jsoup_LICENSE) |
| `org.slf4j:slf4j-api` | `META-INF/LICENSE.txt` | [third-party-licenses/org.slf4j/slf4j-api/LICENSE.txt](third-party-licenses/org.slf4j/slf4j-api/LICENSE.txt) |

## NOTICE files of the libraries

Each library's NOTICE file, unchanged.

### `com.fasterxml.jackson.core:jackson-annotations` 2.23: `META-INF/NOTICE`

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

### `com.fasterxml.jackson.core:jackson-core` 2.23.0: `META-INF/NOTICE`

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

### `com.fasterxml.jackson.core:jackson-databind` 2.23.0: `META-INF/NOTICE`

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

### `com.integrallis:backend-java` 0.5.24: `META-INF/NOTICE`

~~~~text

Vision decoder SwiGLU exponential arithmetic (GgmlSwiGlu.java) is adapted from ggml
2cbca389f515df455412dafa07e2b1359cc72a6d, ggml/src/ggml-cpu/vec.h.
Upstream MIT copyright and license text: META-INF/licenses/ggml-vision.txt.
The Java Vector API port retains float32 polynomial, scaling and division order.
~~~~

### `com.integrallis:backend-native` 0.5.24: `META-INF/NOTICE`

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

### `com.integrallis:models-backend-onnx` 0.5.24: `META-INF/NOTICE`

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

### `com.integrallis:vectors-core` 0.1.46: `META-INF/NOTICE`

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

<!-- END libraries -->

## Color themes

JHarness's built-in color themes (`jharness-config/src/main/resources/dev/jharness/config/themes/`) and the browser view's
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
