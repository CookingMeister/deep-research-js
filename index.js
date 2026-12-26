import "dotenv/config";

import { main } from "./src/main.js";

await main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\nError: ${message}`);
  process.exit(1);
});
