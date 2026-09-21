import cors from "cors";
import express from "express";
import { config } from "./config.js";
import { databaseReady, seedDatabase } from "./db/seed.js";
import { syncPolicyIndex } from "./rag/indexPolicies.js";
import { router } from "./routes.js";
import type { SessionUser } from "./types.js";

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

async function main() {
  if (!databaseReady()) {
    console.log("Empty database. Seeding synthetic claims and policy embeddings...");
    await seedDatabase({ embed: true });
  } else {
    await syncPolicyIndex();
  }

  const app = express();
  app.set("etag", false);
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use("/api", router);
  app.listen(config.port, () => {
    console.log(`Claims API listening on http://localhost:${config.port}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
