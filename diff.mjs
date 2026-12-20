const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_TOKEN_RE = /^(?:0x)?[0-9a-f]{24,64}$/i;

const DEFAULT_ID_KEYS = new Set([
  "request_id",
  "requestid",
  "req_id",
  "trace_id",
  "traceid",
  "correlation_id",
  "span_id",
]);

const DEFAULT_EPOCH_KEYS = new Set([
  "timestamp",
  "ts",
  "created_at",
  "updated_at",
  "generated_at",
  "server_time",
]);

function normalizeKeySet(keys = []) {
  return new Set([...keys].map((k) => String(k).toLowerCase()));
}

export function maskNoise(value, options = {}, key = "") {
  const opts = {
    idKeys: options.idKeys ?? DEFAULT_ID_KEYS,
    epochKeys: options.epochKeys ?? DEFAULT_EPOCH_KEYS,
    ignoreKeys:
      options.ignoreKeys instanceof Set
        ? options.ignoreKeys
        : normalizeKeySet(options.ignoreKeys),
  };

  if (value === null || value === undefined) return value;
  const lowerKey = key.toLowerCase();

  if (lowerKey && opts.ignoreKeys.has(lowerKey)) {
    return "<IGNORED>";
  }

  if (typeof value === "string") {
    if (lowerKey && opts.epochKeys.has(lowerKey)) return "<TIMESTAMP>";
    if (lowerKey && opts.idKeys.has(lowerKey)) return "<DYNAMIC_ID>";
    if (ISO_TS_RE.test(value)) return "<ISO_TIMESTAMP>";
    if (UUID_RE.test(value)) return "<UUID>";
    if (HEX_TOKEN_RE.test(value)) return "<HEX_TOKEN>";
    return value;
  }

  if (typeof value === "number") {
    if (lowerKey && opts.epochKeys.has(lowerKey)) return "<TIMESTAMP>";
    if (lowerKey && opts.idKeys.has(lowerKey)) return "<DYNAMIC_ID>";
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => maskNoise(item, opts, ""));
  }

  if (typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      out[k] = maskNoise(value[k], opts, k);
    }
    return out;
  }

  return value;
}

function collectDiffs(a, b, path, floatEpsilon, diffs) {
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    if (typeof a === "number" && typeof b === "number") {
      if (Number.isNaN(a) && Number.isNaN(b)) return;
      const absDelta = Math.abs(b - a);
      if (absDelta > floatEpsilon) {
        diffs.push({
          path,
          kind: "value_changed",
          v1: a,
          v2: b,
          delta: Number((b - a).toFixed(6)),
        });
      }
      return;
    }

    if (!Object.is(a, b)) {
      const sameType = a !== null && b !== null && typeof a === typeof b;
      diffs.push({
        path,
        kind: sameType ? "value_changed" : "type_changed",
        v1: a,
        v2: b,
      });
    }
    return;
  }

  const aIsArr = Array.isArray(a);
  const bIsArr = Array.isArray(b);
  if (aIsArr !== bIsArr) {
    diffs.push({ path, kind: "type_changed", v1: a, v2: b });
    return;
  }

  if (aIsArr) {
    if (a.length !== b.length) {
      diffs.push({
        path,
        kind: "length_mismatch",
        v1: a.length,
        v2: b.length,
      });
    }
    const minLen = Math.min(a.length, b.length);
    for (let i = 0; i < minLen; i += 1) {
      collectDiffs(a[i], b[i], `${path}[${i}]`, floatEpsilon, diffs);
    }
    return;
  }

  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  for (const k of keys) {
    const nextPath = `${path}.${k}`;
    const hasA = Object.prototype.hasOwnProperty.call(a, k);
    const hasB = Object.prototype.hasOwnProperty.call(b, k);
    if (hasA && !hasB) {
      diffs.push({ path: nextPath, kind: "missing_in_v2", v1: a[k], v2: undefined });
    } else if (!hasA && hasB) {
      diffs.push({ path: nextPath, kind: "added_in_v2", v1: undefined, v2: b[k] });
    } else {
      collectDiffs(a[k], b[k], nextPath, floatEpsilon, diffs);
    }
  }
}

export function diffJson(rawV1, rawV2, options = {}) {
  const floatEpsilon = options.floatEpsilon ?? 1e-6;
  const maskedV1 = maskNoise(rawV1, options);
  const maskedV2 = maskNoise(rawV2, options);
  const diffs = [];
  collectDiffs(maskedV1, maskedV2, "$", floatEpsilon, diffs);
  return diffs;
}