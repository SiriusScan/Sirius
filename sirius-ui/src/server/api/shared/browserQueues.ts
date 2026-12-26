import { z } from "zod";

// Agent and scan operations must go through the routers that check access
// and own the scan state and reply route.
export const QueueNameSchema = z.enum([
  "terminal",
  "terminal_response",
  "engine.commands",
  "admin_commands",
]);
