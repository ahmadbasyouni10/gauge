export default {
  "hardware": "RTX 3060 · 12 GiB VRAM · 32 GB RAM",
  "environment": "Windows + WSL2",
  "engine": "llama.cpp 1.1.1-dev (build 13171, commit 88405c1af)",
  "arguments": [
    "-fa",
    "on",
    "-ctk",
    "q8_0",
    "-ctv",
    "q8_0",
    "-c",
    "16384",
    "-np",
    "1",
    "--cache-ram",
    "0",
    "--offline",
    "--reasoning",
    "off",
    "--no-agent"
  ],
  "models": [
    {
      "id": "gauge-9b",
      "title": "Qwen3.5-9B",
      "variant": "Q4_K_M",
      "sha256": [
        "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8"
      ],
      "extra": [
        "-ngl",
        "99"
      ]
    },
    {
      "id": "gauge-q4",
      "title": "Qwen4-35B-A3B",
      "variant": "IQ3_XXS",
      "sha256": [
        "6c9edd5ee7913f23bb57160408b0f9c7acf9d92354b84dcaba7bdbc0a0e5b033",
        "537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba0e"
      ],
      "extra": [
        "-ngl",
        "99",
        "--n-cpu-moe",
        "29"
      ]
    }
  ],
  "clients": [
    {
      "id": "opencode",
      "title": "OpenCode",
      "version": "1.19.6",
      "mode": "Build agent · file tools"
    },
    {
      "id": "aider",
      "title": "Aider",
      "version": "0.86.2",
      "mode": "Whole-file edits"
    }
  ],
  "tasks": [
    {
      "id": "transfer",
      "title": "Reject impossible cache hits in Gauge",
      "kind": "Project transfer",
      "description": "Reconstruct a real replay validation defect from the first Qwen4 experiment.",
      "tags": [
        "JavaScript",
        "Gauge",
        "Measurement validity"
      ],
      "prompt": "Fix replay-data.mjs. Gauge reported 5,232 reused tokens after a 4,150-token seed. Preserve the trialStatus and comparablePair APIs and existing checks. Missing or invalid counters and timings stay 'unverified'. A valid seedTokens count must be positive. A replay is 'contaminated' if cacheTokens exceeds seedTokens. When system === 'changed', only the fixed header can match, at most 32 tokens. Stable prompts can reuse the entire seed. Imported status labels may be stale. comparablePair(on, off) must require stored and recomputed 'measured' statuses for both rows, equal seed lengths and equal total inputs. Public tests are in public.mjs.",
      "editable": [
        "replay-data.mjs"
      ],
      "before": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens)) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  return (\n    [on, off].every((r) => r.status === 'measured') &&\n    on.cacheTokens + on.promptTokens === off.promptTokens\n  )\n}\n"
      },
      "tests": {
        "public": [
          "a stable prompt can reuse the entire seed",
          "the original overlong hit cannot come from this seed",
          "a changed first word invalidates an imported hit, even with matching totals"
        ],
        "hidden": [
          "changed prompt accepts 32 shared header tokens but rejects 33",
          "a short seed also bounds reuse of the header",
          "stable reuse can exceed both 32 and the new prompt length",
          "legacy and malformed seed lengths are unverified before contamination checks",
          "different seed lengths invalidate even equal replay input totals",
          "an imported measured status cannot override a contaminated control or bad timing",
          "a valid row must still be labeled measured and match the input total",
          "a changed prompt may produce a valid comparison with zero hits"
        ]
      },
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f"
    }
  ],
  "rounds": 2,
  "schema": "gauge.coding.v1",
  "policy": {
    "tokens": 2048,
    "calls": 8,
    "seconds": 180,
    "temperature": 0,
    "seed": 42
  },
  "attempts": [
    {
      "model": "gauge-9b",
      "client": "opencode",
      "taskId": "transfer",
      "round": 1,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:47:23.906Z",
      "wallMs": 16365,
      "calls": [
        {
          "input": 4076,
          "output": 30,
          "cached": 0,
          "readMs": 2419.98,
          "writeMs": 555.718,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2997
        },
        {
          "input": 4406,
          "output": 290,
          "cached": 4105,
          "readMs": 226.87,
          "writeMs": 5470.787,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 5706
        },
        {
          "input": 4717,
          "output": 176,
          "cached": 4695,
          "readMs": 63.118,
          "writeMs": 3291.039,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 3363
        },
        {
          "input": 4914,
          "output": 117,
          "cached": 4892,
          "readMs": 65.328,
          "writeMs": 2178.074,
          "tools": [],
          "finish": "stop",
          "ms": 2253
        }
      ],
      "status": "complete",
      "edits": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens)) return 'contaminated'\n  if (r.seedCache <= 0) return 'unverified'\n  if (r.cacheTokens > r.seedCache) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  return (\n    [on, off].every((r) => r.status === 'measured') &&\n    on.cacheTokens + on.promptTokens === off.promptTokens &&\n    on.seedCache === off.seedCache &&\n    on.totalInput === off.totalInput\n  )\n}\n"
      },
      "public": [
        false,
        false,
        false
      ],
      "hidden": [
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        true
      ]
    },
    {
      "model": "gauge-9b",
      "client": "aider",
      "taskId": "transfer",
      "round": 1,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:47:43.204Z",
      "wallMs": 43010,
      "calls": [
        {
          "input": 1409,
          "output": 2048,
          "cached": 0,
          "readMs": 1050.348,
          "writeMs": 38101.109,
          "tools": [],
          "finish": "length",
          "ms": 39157
        }
      ],
      "status": "complete",
      "edits": {},
      "public": [
        true,
        false,
        false
      ],
      "hidden": [
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "opencode",
      "taskId": "transfer",
      "round": 1,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:48:50.480Z",
      "wallMs": 27239,
      "calls": [
        {
          "input": 3975,
          "output": 57,
          "cached": 0,
          "readMs": 6608.213,
          "writeMs": 1535.294,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 8149
        },
        {
          "input": 4772,
          "output": 57,
          "cached": 4031,
          "readMs": 1430.008,
          "writeMs": 1512.961,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2950
        },
        {
          "input": 5569,
          "output": 304,
          "cached": 4828,
          "readMs": 1443.512,
          "writeMs": 8055.864,
          "tools": [
            "write"
          ],
          "finish": "tool_calls",
          "ms": 9507
        },
        {
          "input": 5890,
          "output": 171,
          "cached": 5872,
          "readMs": 265.955,
          "writeMs": 4594.114,
          "tools": [],
          "finish": "stop",
          "ms": 4868
        }
      ],
      "status": "complete",
      "edits": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens ||\n    !count(r.seedTokens) ||\n    r.seedTokens <= 0\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens) || r.cacheTokens > r.seedTokens) return 'contaminated'\n  if (r.system === 'changed' && r.cacheTokens > 32) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  return (\n    [on, off].every((r) => r.status === 'measured' && trialStatus(r) === 'measured') &&\n    on.seedTokens === off.seedTokens &&\n    on.cacheTokens + on.promptTokens === off.promptTokens\n  )\n}"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "transfer",
      "round": 1,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:48:32.788Z",
      "wallMs": 17257,
      "calls": [
        {
          "input": 1432,
          "output": 320,
          "cached": 0,
          "readMs": 5740.372,
          "writeMs": 8505.617,
          "tools": [],
          "finish": "stop",
          "ms": 14250
        }
      ],
      "status": "complete",
      "edits": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens ||\n    !count(r.seedTokens) || r.seedTokens <= 0\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens)) return 'contaminated'\n  if (r.cacheTokens > r.seedTokens) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  const measured = (r) => r.status === 'measured' && trialStatus(r) === 'measured'\n  if (!measured(on) || !measured(off)) return false\n  if (on.seedTokens !== off.seedTokens) return false\n  if (on.cacheTokens + on.promptTokens !== off.cacheTokens + off.promptTokens) return false\n  if (on.system === 'changed' || off.system === 'changed') {\n    if (on.cacheTokens > 32 || off.cacheTokens > 32) return false\n  }\n  return true\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        false,
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-9b",
      "client": "opencode",
      "taskId": "transfer",
      "round": 2,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:50:56.009Z",
      "wallMs": 16025,
      "calls": [
        {
          "input": 4076,
          "output": 30,
          "cached": 0,
          "readMs": 2394.576,
          "writeMs": 545.018,
          "tools": [
            "read"
          ],
          "finish": "tool_calls",
          "ms": 2947
        },
        {
          "input": 4406,
          "output": 290,
          "cached": 4105,
          "readMs": 225.763,
          "writeMs": 5462.775,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 5697
        },
        {
          "input": 4717,
          "output": 176,
          "cached": 4695,
          "readMs": 67.123,
          "writeMs": 3309.718,
          "tools": [
            "edit"
          ],
          "finish": "tool_calls",
          "ms": 3385
        },
        {
          "input": 4914,
          "output": 117,
          "cached": 4892,
          "readMs": 73.09,
          "writeMs": 2205.182,
          "tools": [],
          "finish": "stop",
          "ms": 2287
        }
      ],
      "status": "complete",
      "edits": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens)) return 'contaminated'\n  if (r.seedCache <= 0) return 'unverified'\n  if (r.cacheTokens > r.seedCache) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  return (\n    [on, off].every((r) => r.status === 'measured') &&\n    on.cacheTokens + on.promptTokens === off.promptTokens &&\n    on.seedCache === off.seedCache &&\n    on.totalInput === off.totalInput\n  )\n}\n"
      },
      "public": [
        false,
        false,
        false
      ],
      "hidden": [
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        true
      ]
    },
    {
      "model": "gauge-9b",
      "client": "aider",
      "taskId": "transfer",
      "round": 2,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:50:13.650Z",
      "wallMs": 41915,
      "calls": [
        {
          "input": 1409,
          "output": 2048,
          "cached": 0,
          "readMs": 897.41,
          "writeMs": 38066.143,
          "tools": [],
          "finish": "length",
          "ms": 38968
        }
      ],
      "status": "complete",
      "edits": {},
      "public": [
        true,
        false,
        false
      ],
      "hidden": [
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "opencode",
      "taskId": "transfer",
      "round": 2,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:49:23.771Z",
      "wallMs": 29243,
      "calls": [
        {
          "input": 3975,
          "output": 57,
          "cached": 0,
          "readMs": 8539.23,
          "writeMs": 1523.634,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 10069
        },
        {
          "input": 4772,
          "output": 57,
          "cached": 4031,
          "readMs": 1516.03,
          "writeMs": 1528.392,
          "tools": [
            "read",
            "read"
          ],
          "finish": "tool_calls",
          "ms": 3051
        },
        {
          "input": 5569,
          "output": 304,
          "cached": 4828,
          "readMs": 1444.839,
          "writeMs": 8166.519,
          "tools": [
            "write"
          ],
          "finish": "tool_calls",
          "ms": 9619
        },
        {
          "input": 5890,
          "output": 171,
          "cached": 5872,
          "readMs": 246.791,
          "writeMs": 4559.423,
          "tools": [],
          "finish": "stop",
          "ms": 4814
        }
      ],
      "status": "complete",
      "edits": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens ||\n    !count(r.seedTokens) ||\n    r.seedTokens <= 0\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens) || r.cacheTokens > r.seedTokens) return 'contaminated'\n  if (r.system === 'changed' && r.cacheTokens > 32) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  return (\n    [on, off].every((r) => r.status === 'measured' && trialStatus(r) === 'measured') &&\n    on.seedTokens === off.seedTokens &&\n    on.cacheTokens + on.promptTokens === off.promptTokens\n  )\n}"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ]
    },
    {
      "model": "gauge-q4",
      "client": "aider",
      "taskId": "transfer",
      "round": 2,
      "fingerprint": "b41e095c94abd7c89cc86934262affbe7b764de982ac0bb571a765b6097be71f",
      "started": "2026-12-13T19:49:53.468Z",
      "wallMs": 14745,
      "calls": [
        {
          "input": 1432,
          "output": 320,
          "cached": 0,
          "readMs": 3358.862,
          "writeMs": 8388.234,
          "tools": [],
          "finish": "stop",
          "ms": 11751
        }
      ],
      "status": "complete",
      "edits": {
        "replay-data.mjs": "const count = (n) => Number.isSafeInteger(n) && n >= 0\nconst ms = (n) => Number.isFinite(n) && n >= 0\n\nexport function trialStatus(r) {\n  if (\n    ![r.seedCache, r.promptTokens, r.cacheTokens, r.decodeTokens].every(count) ||\n    ![r.prefillMs, r.decodeMs, r.wallMs].every(ms) ||\n    !r.promptTokens ||\n    !count(r.seedTokens) || r.seedTokens <= 0\n  )\n    return 'unverified'\n  if (r.seedCache || (!r.cache && r.cacheTokens)) return 'contaminated'\n  if (r.cacheTokens > r.seedTokens) return 'contaminated'\n  return 'measured'\n}\n\nexport function comparablePair(on, off) {\n  const measured = (r) => r.status === 'measured' && trialStatus(r) === 'measured'\n  if (!measured(on) || !measured(off)) return false\n  if (on.seedTokens !== off.seedTokens) return false\n  if (on.cacheTokens + on.promptTokens !== off.cacheTokens + off.promptTokens) return false\n  if (on.system === 'changed' || off.system === 'changed') {\n    if (on.cacheTokens > 32 || off.cacheTokens > 32) return false\n  }\n  return true\n}\n"
      },
      "public": [
        true,
        true,
        true
      ],
      "hidden": [
        false,
        true,
        true,
        true,
        true,
        true,
        true,
        true
      ]
    }
  ]
}
