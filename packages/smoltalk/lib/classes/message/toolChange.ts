import { z } from "zod";

/** Hidden tools that switch on or off after the message that carries this.
 *  Only a user message or a tool result carries one. A client that cannot
 *  switch tools ignores it. */
export type ToolChange = {
  added: string[];
  removed: string[];
};

export const ToolChangeSchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
});
