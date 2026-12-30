// npm run db:setup — prepares the Supabase project named in .env. Safe to run again.
import { runnerImport } from "vite";

try {
  process.loadEnvFile(".env");
} catch {
  // the settings may already be in the environment
}
const { module } = await runnerImport("./scripts/setup.ts");
try {
  await module.setup(process.env);
} catch (error) {
  console.error(`실패: ${error.message}`);
  process.exitCode = 1;
}
