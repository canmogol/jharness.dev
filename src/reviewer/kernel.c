// The heavy loops of the local reviewer's model (forward.ts calls them), as a WebAssembly module: scripts/kernel-check.sh builds kernel.wasm from this file.
//
// No library, no allocation, no state: the caller gives every address, and each thread has a stack of its own. Only WebAssembly's plain SIMD is used, whose
// results are defined to the bit; the relaxed instructions may differ from one processor to the next. The order of the additions and each rounding are those
// of the ModelJars library, which JHarness ran the model with before and whose scores the reviewer's thresholds were chosen from: another order gives other
// scores. THIRD-PARTY-NOTICES.md names what this follows.
#include <stdint.h>
#include <wasm_simd128.h>

#define EXPORT(name) __attribute__((export_name(#name)))

// Q8_0, the format of the weights: blocks of 32 numbers, each block a scale in half precision and 32 signed bytes.
enum { BLOCK = 32, BLOCK_BYTES = 34 };

static inline v128_t load(const void *p) { return wasm_v128_load(p); }
static inline v128_t low_doubles(v128_t v) { return wasm_f64x2_promote_low_f32x4(v); }
static inline v128_t high_half(v128_t v) { return wasm_i64x2_shuffle(v, v, 1, 1); }

typedef union { float f; uint32_t bits; } single;

static float from_half(uint16_t h) {
  uint32_t exponent = (h >> 10) & 31, fraction = h & 1023, sign = (uint32_t)(h >> 15) << 31;
  single x;
  if (exponent == 0) {
    x.f = (float)fraction * 0x1p-24f;
    x.bits |= sign;
  } else if (exponent == 31) {
    x.bits = sign | 0x7f800000u | fraction << 13;
  } else {
    x.bits = sign | (exponent + 112) << 23 | fraction << 13;
  }
  return x.f;
}

// For numbers that aren't negative. A tie goes to the even neighbour.
static uint16_t to_half(float f) {
  single x = { f };
  uint32_t exponent = x.bits >> 23 & 255;
  if (exponent > 142) return 0x7c00;
  if (exponent < 103) return 0;
  if (exponent < 113) return (uint16_t)__builtin_nearbyintf(f * 0x1p24f);
  uint32_t fraction = x.bits & 0x7fffff, half = (exponent - 112) << 10 | fraction >> 13, rest = fraction & 0x1fff;
  return (uint16_t)(rest > 0x1000 || (rest == 0x1000 && (half & 1)) ? half + 1 : half);
}

// Rounds `count` numbers (a multiple of 32) to 8-bit steps, kept in 16 bits for the products, with one scale for each 32 of them. As ggml does, the scale is
// kept in half precision while the steps are taken with the exact one, and a half goes to the even step.
EXPORT(quantize) void quantize(const float *x, int16_t *steps, float *scales, int count) {
  for (int b = 0; b < count / BLOCK; b++, x += BLOCK, steps += BLOCK) {
    v128_t m = wasm_f32x4_splat(0);
    // `max` and not the faster `pmax`, which passes over what is no number: that would go on as zeros, and the model's answer would look like one.
    for (int i = 0; i < BLOCK; i += 4) m = wasm_f32x4_max(m, wasm_f32x4_abs(load(x + i)));
    m = wasm_f32x4_max(m, wasm_i32x4_shuffle(m, m, 2, 3, 0, 1));
    m = wasm_f32x4_max(m, wasm_i32x4_shuffle(m, m, 1, 0, 3, 2));
    float largest = wasm_f32x4_extract_lane(m, 0);
    scales[b] = from_half(to_half(largest / 127.0f));
    v128_t inverse = wasm_f32x4_splat(largest != 0 ? 127.0f / largest : 0);
    for (int i = 0; i < BLOCK; i += 8) {
      v128_t low = wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(wasm_f32x4_mul(load(x + i), inverse)));
      v128_t high = wasm_i32x4_trunc_sat_f32x4(wasm_f32x4_nearest(wasm_f32x4_mul(load(x + i + 4), inverse)));
      wasm_v128_store(steps + i, wasm_i16x8_narrow_i32x4(low, high));
    }
  }
}

// The sums of four neighbouring products each, for 32 weights and 32 steps.
static inline v128_t dot(const int16_t *a, const int16_t *b) {
  return wasm_i32x4_add(wasm_i32x4_add(wasm_i32x4_dot_i16x8(load(a), load(b)), wasm_i32x4_dot_i16x8(load(a + 8), load(b + 8))),
    wasm_i32x4_add(wasm_i32x4_dot_i16x8(load(a + 16), load(b + 16)), wasm_i32x4_dot_i16x8(load(a + 24), load(b + 24))));
}

// out[t * stride + r] = row r of the weights times the activations of token t, for `rows` rows (a multiple of 4) of `blocks` blocks each. `room` holds four
// rows of 16-bit weights, and after them their scales.
EXPORT(multiply) void multiply(float *restrict out, int stride, const uint8_t *weights, int rows, int blocks, const int16_t *restrict steps,
    const float *restrict scales, int tokens, int16_t *restrict room) {
  const int width = blocks * BLOCK;
  float *restrict row_scales = (float *)(room + 4 * width);
  for (int r = 0; r < rows; r += 4) {
    // Four rows side by side, block by block, so that one pass over a token's activations serves all four.
    for (int k = 0; k < 4; k++) {
      const uint8_t *p = weights + (r + k) * blocks * BLOCK_BYTES;
      for (int b = 0; b < blocks; b++, p += BLOCK_BYTES) {
        row_scales[b * 4 + k] = from_half((uint16_t)(p[0] | p[1] << 8));
        int16_t *to = room + (b * 4 + k) * BLOCK;
        for (int i = 0; i < BLOCK; i += 16) {
          v128_t bytes = load(p + 2 + i);
          wasm_v128_store(to + i, wasm_i16x8_extend_low_i8x16(bytes));
          wasm_v128_store(to + i + 8, wasm_i16x8_extend_high_i8x16(bytes));
        }
      }
    }
    for (int t = 0; t < tokens; t++) {
      const int16_t *a = steps + t * width, *w = room;
      const float *scale = scales + t * blocks;
      v128_t sum = wasm_f32x4_splat(0);
      for (int b = 0; b < blocks; b++, a += BLOCK, w += 4 * BLOCK) {
        v128_t s0 = dot(a, w), s1 = dot(a, w + BLOCK), s2 = dot(a, w + 2 * BLOCK), s3 = dot(a, w + 3 * BLOCK);
        // Each row's four sums become one lane.
        v128_t s01 = wasm_i32x4_add(wasm_i32x4_shuffle(s0, s1, 0, 4, 2, 6), wasm_i32x4_shuffle(s0, s1, 1, 5, 3, 7));
        v128_t s23 = wasm_i32x4_add(wasm_i32x4_shuffle(s2, s3, 0, 4, 2, 6), wasm_i32x4_shuffle(s2, s3, 1, 5, 3, 7));
        v128_t products = wasm_i32x4_add(wasm_i64x2_shuffle(s01, s23, 0, 2), wasm_i64x2_shuffle(s01, s23, 1, 3));
        // sum += both scales * products, rounded once, as a fused multiply-add does: in doubles the product is exact.
        v128_t both = wasm_f32x4_mul(load(row_scales + b * 4), wasm_v128_load32_splat(scale + b));
        v128_t low = wasm_f64x2_add(wasm_f64x2_mul(low_doubles(both), wasm_f64x2_convert_low_i32x4(products)), low_doubles(sum));
        v128_t high = wasm_f64x2_add(wasm_f64x2_mul(low_doubles(high_half(both)), wasm_f64x2_convert_low_i32x4(high_half(products))),
          low_doubles(high_half(sum)));
        sum = wasm_i64x2_shuffle(wasm_f32x4_demote_f64x2_zero(low), wasm_f32x4_demote_f64x2_zero(high), 0, 2);
      }
      wasm_v128_store(out + t * stride + r, sum);
    }
  }
}

// Layer normalization with a scale and, unless it is null, a bias. Mean and variance are summed one by one, in single precision.
EXPORT(normalize) void normalize(float *out, const float *x, const float *scale, const float *bias, int count, float epsilon) {
  float sum = 0, squares = 0;
  for (int i = 0; i < count; i++) sum += x[i];
  const float mean = sum / count;
  for (int i = 0; i < count; i++) {
    float d = x[i] - mean;
    squares += d * d;
  }
  // Squares past the largest number would make the factor zero, and with it every number of the token: no number is what that is.
  const float variance = squares <= 3.40282347e38f ? squares / count : __builtin_nanf("");
  const v128_t mean4 = wasm_f32x4_splat(mean), factor = wasm_f32x4_splat(1.0f / __builtin_sqrtf(variance + epsilon));
  for (int i = 0; i < count; i += 4) {
    v128_t y = wasm_f32x4_mul(wasm_f32x4_mul(wasm_f32x4_sub(load(x + i), mean4), factor), load(scale + i));
    wasm_v128_store(out + i, bias ? wasm_f32x4_add(y, load(bias + i)) : y);
  }
}

EXPORT(add) void add(float *out, const float *x, int count) {
  for (int i = 0; i < count; i += 4) wasm_v128_store(out + i, wasm_f32x4_add(load(out + i), load(x + i)));
}

// e^x for x up to 0, right to about a double's last bit: x is n * ln 2 + r, with ln 2 in two parts, its first 32 bits and the rest, and e^r is its series.
static inline double exponential(double x) {
  if (x < -700) return 0;
  double n = __builtin_rint(x * 1.4426950408889634), r = (x - n * 6.93147180369123816490e-01) - n * 1.90821492927058770002e-10;
  double y = 1.0 / 479001600;
  y = y * r + 1.0 / 39916800;
  y = y * r + 1.0 / 3628800;
  y = y * r + 1.0 / 362880;
  y = y * r + 1.0 / 40320;
  y = y * r + 1.0 / 5040;
  y = y * r + 1.0 / 720;
  y = y * r + 1.0 / 120;
  y = y * r + 1.0 / 24;
  y = y * r + 1.0 / 6;
  y = y * r + 0.5;
  y = y * r + 1.0;
  y = y * r + 1.0;
  union { int64_t bits; double d; } power = { ((int64_t)n + 1023) << 52 };
  return y * power.d;
}

// GELU by the error function, for which this is formula 7.1.26 of Abramowitz and Stegun.
static inline float gelu_of(float v) {
  double x = __builtin_fabs(v / 1.4142135623730951), t = 1.0 / (1.0 + 0.3275911 * x);
  double erf = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exponential(-x * x);
  if (v < 0) erf = -erf;
  if (v == 0) erf = 0;
  return (float)(0.5 * (double)v * (1.0 + erf));
}
EXPORT(gelu) void gelu(float *x, int count) {
  for (int i = 0; i < count; i++) x[i] = gelu_of(x[i]);
}
// `x` holds twice `count` numbers: the first half goes through GELU and is multiplied by the second.
EXPORT(gated_gelu) void gated_gelu(float *out, const float *x, int count) {
  for (int i = 0; i < count; i++) out[i] = gelu_of(x[i]) * x[count + i];
}
EXPORT(relu) void relu(float *x, int count) {
  for (int i = 0; i < count; i += 4) wasm_v128_store(x + i, wasm_f32x4_max(load(x + i), wasm_f32x4_splat(0)));
}

// Turns a token's queries and keys (`heads` of each, `width` numbers a head) by its position: the first half of a head's numbers with the second half.
EXPORT(rotate) void rotate(float *x, int heads, int width, const float *cosines, const float *sines) {
  const int half = width / 2;
  for (int h = 0; h < 2 * heads; h++, x += width) {
    for (int i = 0; i < half; i += 4) {
      v128_t a = load(x + i), b = load(x + half + i), c = load(cosines + i), s = load(sines + i);
      wasm_v128_store(x + i, wasm_f32x4_sub(wasm_f32x4_mul(a, c), wasm_f32x4_mul(b, s)));
      wasm_v128_store(x + half + i, wasm_f32x4_add(wasm_f32x4_mul(a, s), wasm_f32x4_mul(b, c)));
    }
  }
}

// What token t reads from the `tokens` tokens. Each has `3 * dim` numbers in `qkv`: its queries, keys and values, `heads` of each. seen[j] says whether t may
// read token j; at least one it may. `weights` has room for one number a token.
EXPORT(attend) void attend(float *out, const float *qkv, int t, int tokens, int dim, int heads, const uint8_t *seen, float *weights) {
  const int width = dim / heads, row = 3 * dim;
  const float scale = 1.0f / __builtin_sqrtf((float)width);
  for (int h = 0; h < heads; h++) {
    const float *query = qkv + t * row + h * width, *key = qkv + dim + h * width, *values = qkv + 2 * dim + h * width;
    float largest = -__builtin_inff(), sum = 0;
    for (int j = 0; j < tokens; j++, key += row) {
      if (!seen[j]) continue;
      float score = 0;
      for (int i = 0; i < width; i++) score += query[i] * key[i];
      weights[j] = score *= scale;
      if (score > largest) largest = score;
    }
    for (int j = 0; j < tokens; j++) {
      weights[j] = seen[j] ? (float)exponential((double)(weights[j] - largest)) : 0;
      sum += weights[j];
    }
    const float inverse = 1.0f / sum;
    for (int j = 0; j < tokens; j++) weights[j] *= inverse;
    for (int i = 0; i < width; i += 16) {
      v128_t a = wasm_f32x4_splat(0), b = a, c = a, d = a;
      const float *v = values + i;
      for (int j = 0; j < tokens; j++, v += row) {
        v128_t w = wasm_v128_load32_splat(weights + j);
        a = wasm_f32x4_add(a, wasm_f32x4_mul(w, load(v)));
        b = wasm_f32x4_add(b, wasm_f32x4_mul(w, load(v + 4)));
        c = wasm_f32x4_add(c, wasm_f32x4_mul(w, load(v + 8)));
        d = wasm_f32x4_add(d, wasm_f32x4_mul(w, load(v + 12)));
      }
      float *to = out + h * width + i;
      wasm_v128_store(to, a);
      wasm_v128_store(to + 4, b);
      wasm_v128_store(to + 8, c);
      wasm_v128_store(to + 12, d);
    }
  }
}
