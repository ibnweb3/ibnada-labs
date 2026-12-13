import { defineConfig } from "vitest/config";

// Integration tests share one Yaci devnet faucet, so test files run one at a
// time (unit tests are fast; the cost is negligible).
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
