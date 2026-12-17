import type { ResponsesOutputItem } from "../clients/logprobs.js";
import type { ResponsesText } from "./responsesText.js";

const score = (token: string) => ({ token, logprob: -0.1 });

/** A message as a Responses reply holds it, with one score for its text
 *  when `scored`. */
export function messageItem(
  text: string,
  options: { phase?: "commentary" | "final_answer"; scored?: boolean } = {},
): ResponsesOutputItem {
  const logprobs = options.scored ? [score(text)] : [];
  return {
    type: "message",
    phase: options.phase,
    content: [{ type: "output_text", text, logprobs }],
  };
}

const note = (text: string, scored = false) => messageItem(text, { phase: "commentary", scored });
const answer = (text: string, scored = false) =>
  messageItem(text, { phase: "final_answer", scored });

export type ResponsesTextCase = {
  name: string;
  messages: ResponsesOutputItem[];
  expected: ResponsesText;
};

/** What a reply's messages become. Run through the function itself and
 *  through every path of the client that uses it. */
export const RESPONSES_TEXT_CASES: ResponsesTextCase[] = [
  {
    name: "keeps two notes out of a JSON answer",
    messages: [note("One."), note("Two."), answer('{"response":"a\\n\\nb"}')],
    expected: {
      output: '{"response":"a\\n\\nb"}',
      commentary: ["One.", "Two."],
      phase: "final_answer",
    },
  },
  {
    name: "gives the notes as the output when there is no answer",
    messages: [note("One."), note("Two.")],
    expected: { output: "One.\n\nTwo.", phase: "commentary" },
  },
  {
    name: "joins messages with no phase with nothing between",
    messages: [messageItem("One."), messageItem("Two.")],
    expected: { output: "One.Two." },
  },
  {
    name: "gives the note when the answer is empty",
    messages: [note("One."), answer("")],
    expected: { output: "One.", phase: "commentary" },
  },
  { name: "has no output when there are no messages", messages: [], expected: { output: null } },
  {
    name: "gives the answer's scores only",
    messages: [note("One.", true), answer("Two.", true)],
    expected: {
      output: "Two.",
      commentary: ["One."],
      phase: "final_answer",
      logprobs: [score("Two.")],
    },
  },
  {
    name: "gives both notes' scores, and none for the blank line between them",
    messages: [note("One.", true), note("Two.", true)],
    expected: { output: "One.\n\nTwo.", phase: "commentary", logprobs: [score("One."), score("Two.")] },
  },
];
