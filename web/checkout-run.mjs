export default {
  "schema": "gauge.checkout.v1",
  "model": "local-qwen4",
  "maxOutputTokens": 192,
  "deadlineMs": 120000,
  "results": [
    {
      "mode": "solo",
      "calls": [
        {
          "role": "Implement the fix",
          "output": "{\"minimum\":5000,\"inclusive\":true,\"basis\":\"net\",\"fee\":495,\"expressFree\":false}",
          "input": 196,
          "generated": 28
        }
      ],
      "wallMs": 1749,
      "passed": 8,
      "total": 9,
      "pass": false
    },
    {
      "mode": "reviewed",
      "calls": [
        {
          "role": "Implement the fix",
          "output": "{\"minimum\":5000,\"inclusive\":true,\"basis\":\"net\",\"fee\":495,\"expressFree\":false}",
          "input": 196,
          "generated": 28
        },
        {
          "role": "Review and correct the proposed fix",
          "output": "{\"minimum\":4999,\"inclusive\":true,\"basis\":\"net\",\"fee\":495,\"expressFree\":false}",
          "input": 232,
          "generated": 28
        }
      ],
      "wallMs": 3373,
      "passed": 7,
      "total": 9,
      "pass": false
    },
    {
      "mode": "reviewed",
      "calls": [
        {
          "role": "Implement the fix",
          "output": "{\"minimum\":5000,\"inclusive\":true,\"basis\":\"net\",\"fee\":495,\"expressFree\":false}",
          "input": 196,
          "generated": 28
        },
        {
          "role": "Review and correct the proposed fix",
          "output": "{\"minimum\":4999,\"inclusive\":true,\"basis\":\"net\",\"fee\":495,\"expressFree\":false}",
          "input": 232,
          "generated": 28
        }
      ],
      "wallMs": 3339,
      "passed": 7,
      "total": 9,
      "pass": false
    },
    {
      "mode": "solo",
      "calls": [
        {
          "role": "Implement the fix",
          "output": "{\"minimum\":5000,\"inclusive\":true,\"basis\":\"net\",\"fee\":495,\"expressFree\":false}",
          "input": 196,
          "generated": 28
        }
      ],
      "wallMs": 1688,
      "passed": 8,
      "total": 9,
      "pass": false
    }
  ]
}
