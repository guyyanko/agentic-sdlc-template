import { configDefaults, defineProject } from "vitest/config";

export default defineProject({
  test: {
    // Integration tests run with `pnpm test:integration` (tests/repo/test-placement.test.ts).
    exclude: [...configDefaults.exclude, "**/*.integration.test.ts"],
  },
});
