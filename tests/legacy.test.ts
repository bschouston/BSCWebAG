import { it } from "vitest";

// These files assert at import time.
const legacy: Record<string, () => Promise<unknown>> = {
  "public-registration": () => import("../apps/web/src/lib/public-registration.test"),
  "registration-fee": () => import("../apps/web/src/lib/registration-fee.test"),
  "registration-photo": () => import("../apps/web/src/lib/registration-photo.test"),
  "weekly-event-ledger": () => import("../apps/web/src/lib/weekly-event-ledger.test"),
};

it.each(Object.keys(legacy))("%s", async (name) => {
  await legacy[name]();
});
