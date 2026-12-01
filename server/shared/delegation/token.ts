import { randomBytes } from "node:crypto";

// Only agents running inside this backend can authenticate a peer call.
export const delegationToken = randomBytes(32).toString("hex");
