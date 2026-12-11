export async function register(): Promise<void> {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    try {
      const { ensureDatabasesBootstrapped } = await import("@cc/database");
      await ensureDatabasesBootstrapped();
    } catch (err) {
      console.warn("[instrumentation] Non-fatal startup DB bootstrap warning:", err);
    }
  }
}
