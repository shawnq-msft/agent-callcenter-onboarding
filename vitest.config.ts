import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@cc-onboarding/shared": path.resolve(__dirname, "packages/shared/src/index.ts"),
      "@cc-onboarding/azure-clients": path.resolve(__dirname, "packages/azure-clients/src/index.ts"),
      "@cc-onboarding/ingestion": path.resolve(__dirname, "packages/ingestion/src/index.ts"),
      "@cc-onboarding/blueprint-generator": path.resolve(__dirname, "packages/blueprint-generator/src/index.ts"),
      "@cc-onboarding/pr-manager": path.resolve(__dirname, "packages/pr-manager/src/index.ts"),
      "@cc-onboarding/runtime": path.resolve(__dirname, "packages/runtime/src/index.ts"),
      "@cc-onboarding/eval": path.resolve(__dirname, "packages/eval/src/index.ts"),
      "@cc-onboarding/improver": path.resolve(__dirname, "packages/improver/src/index.ts")
    }
  },
  test: {
    environment: "node",
    include: [
      "packages/*/tests/**/*.test.ts",
      "apps/server/tests/**/*.test.ts"
    ],
    testTimeout: 30000
  }
});
